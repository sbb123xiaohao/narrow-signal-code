import { Problem, type Mode } from '../shared/contracts.js';
import { commandToolSource } from '../shared/plugins.js';
import { excerpt } from './context-memory.js';
import type { Store } from './store.js';

export const outputLimit=24_576;
const half=512*1024;

// A bounded head and a circular tail per stream. A noisy stdout never
// consumes stderr's storage, even when the error is printed last.
class Stream {
  private head?:Buffer;
  private tail?:Buffer;
  bytes=0;
  push=(data:Buffer)=>{
    if (!data.length) return;
    const size=data.length;
    if (this.bytes<half) {
      this.head??=Buffer.allocUnsafe(half);
      const copied=data.copy(this.head,this.bytes);
      data=data.subarray(copied);
    }
    this.bytes+=size;
    if (!data.length) return;
    this.tail??=Buffer.allocUnsafe(half);
    if (data.length>half) data=data.subarray(-half);
    const offset=(this.bytes-data.length)%half;
    const n=data.copy(this.tail,offset);
    if (n<data.length) data.copy(this.tail,0,n);
  };
  omitted=0;
  value(){
    if (!this.head) return '';
    if (!this.tail) return this.head.toString('utf8',0,this.bytes);
    if (this.bytes<=2*half) return Buffer.concat([this.head,this.tail.subarray(0,this.bytes-half)]).toString('utf8');
    const offset=this.bytes%half;
    const end=Buffer.concat([this.tail.subarray(offset),this.tail.subarray(0,offset)]);
    // Trimming a byte stream can cut a Chinese character or emoji at
    // either edge. Trim only the partial code points at the two cuts.
    let last=half-1, first=0;
    while(last>0 && last>half-4 && (this.head[last]&192)===128) last--;
    const lead=this.head[last];
    const width=lead>=240?4:lead>=224?3:lead>=192?2:1;
    const keep=last+width>half?last:half;
    while (first<3 && (end[first]&192)===128) first++;
    this.omitted=this.bytes-keep-(half-first);
    return this.head.toString('utf8',0,keep)+'\n[… '+this.omitted+' bytes omitted …]\n'+end.toString('utf8',first);
  }
}

export type Transcript={stdout:string;stderr:string;stdoutBytes:number;stderrBytes:number;omittedBytes:number};
export function captureCommand(){
  const out=new Stream(),err=new Stream();
  return {stdout:out.push,stderr:err.push,finish(){
    const stdout=out.value(), stderr=err.value();
    const a=Buffer.byteLength(stdout), b=Buffer.byteLength(stderr);
    if (a+b<=outputLimit) return {stdout,stderr};
    const share=Math.max(outputLimit/2,outputLimit-b);
    const transcript:Transcript={stdout,stderr,stdoutBytes:out.bytes,stderrBytes:err.bytes,
      omittedBytes:out.omitted+err.omitted};
    return {stdout:excerpt(stdout,share),stderr:excerpt(stderr,outputLimit-Math.min(a,share)),transcript};
  }};
}

export function saveTranscript(store:Store,session:string,id:string,log:Transcript){
  // JSON protects embedded NULs in UTF-8 text from SQLite string truncation.
  store.db.prepare('INSERT INTO command_transcripts(request,body) VALUES(?,?)').run(id,JSON.stringify(log));
  store.db.prepare(`DELETE FROM command_transcripts WHERE request IN (
    SELECT t.request FROM command_transcripts t JOIN plugin_calls c ON c.id=t.request
    WHERE c.session=? ORDER BY t.rowid DESC LIMIT -1 OFFSET 12)`).run(session);
  const {stdoutBytes,stderrBytes,omittedBytes}=log;
  return {id,stdoutBytes,stderrBytes,omittedBytes};
}

export function commandJobs(store:Store,session:string){
  return store.db.prepare(`SELECT j.request AS id,c.status,c.error,j.started,j.finished FROM command_jobs j
    JOIN plugin_calls c ON c.id=j.request WHERE c.session=? ORDER BY j.rowid DESC LIMIT 32`).all(session) as unknown as
    {id:string;status:string;error:string|null;started:number;finished:number|null}[];
}

export function resultPage(store:Store,session:string,mode:Mode,id:string,stream:unknown,cursor:unknown){
  if ((stream!=='stdout' && stream!=='stderr') || typeof cursor!=='string' || !/^0:\d{1,9}$/.test(cursor))
    throw new Problem(400,'invalid_input');
  const row=store.db.prepare(`SELECT c.output,t.body FROM plugin_calls c LEFT JOIN command_transcripts t ON t.request=c.id
    WHERE c.id=? AND c.session=? AND c.mode=? AND c.plugin=? AND c.status IN ('done','failed')`).get(id,session,mode,commandToolSource);
  if (!row?.output) throw new Problem(404,'missing');
  const result=JSON.parse(String(row.output));
  const log=row.body ? JSON.parse(String(row.body)) : result;
  if (result?.log && !row.body) throw new Problem(410,'log_expired');
  if (!log || typeof log[stream]!=='string' || !result?.coverage) throw new Problem(404,'missing');
  const value:string=log[stream];
  const offset=Number(cursor.slice(2));
  if(offset>value.length || /[\uDC00-\uDFFF]/.test(value.charAt(offset))) throw new Problem(400,'invalid_input');
  let end=Math.min(value.length,offset+8000);
  while (Buffer.byteLength(JSON.stringify(value.slice(offset,end)))>12000) end=offset+Math.floor((end-offset)*0.8);
  if (/[\uDC00-\uDFFF]/.test(value.charAt(end))) end--;
  return {id,stream,text:value.slice(offset,end),next:end<value.length?'0:'+end:undefined,omittedBytes:log.omittedBytes??0};
}
