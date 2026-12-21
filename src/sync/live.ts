import type { DatabaseSync } from 'node:sqlite';
import { Problem, requiredText } from '../shared/contracts.js';
import type { LiveMessage, SharedConversation, SyncPosition } from '../shared/live-sync.js';
import { liveBatchCount, messageBatch, readLiveMessage, sequence, threadId, verifyLiveContent } from './live-messages.js';

const maxThreads=100, maxMessages=20_000, maxBytes=64*1024*1024;
type Thread=SharedConversation & { bytes: number };

export function initializeLiveSync(db:DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS live_threads (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES users(id),
      core TEXT NOT NULL CHECK (core IN ('daily','work')),title TEXT NOT NULL,
      updated INTEGER NOT NULL,count INTEGER NOT NULL DEFAULT 0,bytes INTEGER NOT NULL DEFAULT 0,
      removed INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS live_threads_owner ON live_threads(owner,core,updated);
    CREATE TABLE IF NOT EXISTS live_messages (
      thread TEXT NOT NULL REFERENCES live_threads(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,origin TEXT NOT NULL,data TEXT NOT NULL,
      PRIMARY KEY(thread,seq),UNIQUE(thread,origin)
    );
  `);
}

function transaction<T>(db:DatabaseSync,fn:()=>T) {
  db.exec('BEGIN IMMEDIATE');
  try{const result=fn();db.exec('COMMIT');return result;}
  catch(error){db.exec('ROLLBACK');throw error;}
}

export function liveRequest(db:DatabaseSync,route:string,owner:string,body:Record<string,unknown>,record?: (message:LiveMessage)=>void) {
  const core=body.core;
  if(core!=='daily'&&core!=='work')throw new Problem(400,'core_mode');
  if(route==='list'){
    return {threads:db.prepare('SELECT id,title,updated,count FROM live_threads WHERE owner=? AND core=? AND removed=0 ORDER BY updated DESC,id').all(owner,core)};
  }
  const id=threadId(body.id);
  const lookup=()=>db.prepare('SELECT id,title,updated,count,bytes FROM live_threads WHERE id=? AND owner=? AND core=? AND removed=0').get(id,owner,core) as Thread|undefined;
  const requireThread=()=> {
    const thread=lookup();
    if(!thread)throw new Problem(404,'live_missing');
    return thread;
  };
  if(route==='info'){
    const {id,title,updated,count}=requireThread();
    return {thread:{id,title,updated,count}};
  }
  if(route==='create'){
    const title=requiredText(body.title,120);
    return transaction(db,()=>{
      const existing=lookup();
      if(existing)return {id};
      if(Number(db.prepare('SELECT count(*) AS n FROM live_threads WHERE owner=? AND removed=0').get(owner)?.n)>=maxThreads)
        throw new Problem(409,'live_quota');
      const changes=db.prepare(`INSERT INTO live_threads(id,owner,core,title,updated) VALUES(?,?,?,?,?)
        ON CONFLICT(id) DO NOTHING`).run(id,owner,core,title,Date.now()).changes;
      if(!changes)throw new Problem(404,'live_missing');
      return {id};
    });
  }
  if(route==='delete'){
    return transaction(db,()=>{
      const removed=db.prepare("UPDATE live_threads SET removed=1,title='',count=0,bytes=0 WHERE id=? AND owner=? AND core=? AND removed=0")
        .run(id,owner,core).changes;
      if(removed)db.prepare('DELETE FROM live_messages WHERE thread=?').run(id);
      return {ok:true};
    });
  }
  if(route!=='exchange')throw new Problem(404,'missing');

  const after=sequence(body.after);
  if(!Array.isArray(body.messages)||body.messages.length>liveBatchCount)throw new Problem(400,'invalid_input');
  const uploads=body.messages.map(readLiveMessage);
  if(messageBatch(uploads).more)throw new Problem(413,'live_message_large');
  return transaction(db,()=>{
    const thread=requireThread();
    if(after>thread.count)throw new Problem(409,'live_cursor');
    let count=thread.count, addedBytes=0;
    const acks:SyncPosition[]=[];
    const previous=db.prepare('SELECT seq,data FROM live_messages WHERE thread=? AND origin=?');
    const insert=db.prepare('INSERT INTO live_messages(thread,seq,origin,data) VALUES(?,?,?,?)');
    for(const message of uploads){
      const stored=previous.get(id,message.origin);
      if(stored){
        verifyLiveContent(JSON.parse(String(stored.data)),message);
        acks.push({origin:message.origin,seq:Number(stored.seq)});
        continue;
      }
      if(count>=maxMessages)throw new Problem(409,'live_quota');
      const data=JSON.stringify(message);
      addedBytes+=Buffer.byteLength(data);
      insert.run(id,++count,message.origin,data);
      record?.(message);
      acks.push({origin:message.origin,seq:count});
    }
    if(addedBytes){
      const bytes=Number(db.prepare('SELECT coalesce(sum(bytes),0) AS n FROM live_threads WHERE owner=?').get(owner)?.n);
      if(bytes+addedBytes>maxBytes)throw new Problem(409,'live_quota');
      db.prepare('UPDATE live_threads SET updated=?,count=?,bytes=bytes+? WHERE id=?').run(Date.now(),count,addedBytes,id);
    }
    const rows=db.prepare('SELECT seq,data FROM live_messages WHERE thread=? AND seq>? ORDER BY seq LIMIT ?')
      .iterate(id,after,liveBatchCount+1);
    function* incoming(){
      for(const row of rows)yield {seq:Number(row.seq),message:JSON.parse(String(row.data))};
    }
    const {batch:entries,more}=messageBatch(incoming());
    return {acks,entries,more};
  });
}
