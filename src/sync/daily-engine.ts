import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Provider } from '../shared/contracts.js';
import type { LiveMessage } from '../shared/live-sync.js';
import { generate } from '../server/providers.js';
import type { Input } from '../server/providers.js';
import { endpoint } from '../server/store.js';
import { liveRequest } from './live.js';

export function liveText(origin:string,text:string):LiveMessage {
  return {origin,role:'user',text,created:Date.now(),input:null,output:null,cost:null,model:null,duration:null};
}

export function liveEntry(db:DatabaseSync,thread:string,origin:string) {
  const row=db.prepare('SELECT seq,data FROM live_messages WHERE thread=? AND origin=?').get(thread,origin);
  return row?{seq:Number(row.seq),message:JSON.parse(String(row.data)) as LiveMessage}:undefined;
}

const answerOrigin=(origin:string)=>origin.startsWith('phone:')?'daily-reply:'+origin.slice(6):
  'bot-reply:'+createHash('sha256').update(origin).digest('hex');

type Reply = {reply:'done';text:string} | {reply:'busy';at:number} | {reply:'off'} | {reply:'failed'};

export function dailyEngine(db:DatabaseSync, env:NodeJS.ProcessEnv) {
  const base=env.NUVORA_SYNC_DAILY_BASE, model=env.NUVORA_SYNC_DAILY_MODEL, kind=env.NUVORA_SYNC_DAILY_KIND??'compatible';
  const allowed=new Set(String(env.NUVORA_SYNC_DAILY_ACCOUNTS??'').split(',').map(value=>value.trim()).filter(Boolean));
  const provider:Provider|undefined=base&&model&&(kind==='compatible'||kind==='anthropic')
    ?{id:'remote-daily',name:'Narrow Signal Daily',kind,base:endpoint(base),model,env:'',context:16384,inputRate:0,outputRate:0}
    :undefined;
  const key=env.NUVORA_SYNC_DAILY_API_KEY??'';
  const pending=new Set<string>();
  const recent=new Map<string,number>();
  const enabled=(owner:string)=>Boolean(provider&&allowed.has(owner));

  async function reply(owner:string,id:string,origin:string,signal?:AbortSignal):Promise<Reply> {
    if(!provider||!enabled(owner))return {reply:'off'};
    const input={core:'daily',id};
    const info=()=>liveRequest(db,'info',owner,input) as {thread:{count:number}};
    info();
    const answer=answerOrigin(origin), existing=liveEntry(db,id,answer);
    if(existing?.message.role==='assistant')return {reply:'done',text:existing.message.text};
    const current=liveEntry(db,id,origin);
    if(!current||current.message.role!=='user')return {reply:'failed'};
    const now=Date.now(), at=(recent.get(owner)??0)+7000;
    if(pending.has(owner)||pending.size>=8||at>now)return {reply:'busy',at:Math.max(now+500,at)};

    const {text}=current.message;
    const prior=db.prepare('SELECT data FROM live_messages WHERE thread=? AND seq<? ORDER BY seq DESC LIMIT 10').all(id,current.seq);
    let remaining=18_000-text.length;
    const history:Input[]=[];
    for(const row of prior){
      const item=JSON.parse(String(row.data)) as LiveMessage;
      const paired=item.role==='user'&&/^(?:phone|wechat|qq|telegram):/.test(item.origin)?
        liveEntry(db,id,answerOrigin(item.origin)):undefined;
      const later=paired&&paired.seq>current.seq&&paired.message.role==='assistant'?paired.message:undefined;
      if(item.text.length+(later?.text.length??0)>remaining)break;
      remaining-=item.text.length+(later?.text.length??0);
      history.unshift({role:item.role,text:item.text,parts:[]},...(later?[{role:later.role,text:later.text,parts:[]}]:[]));
    }

    pending.add(owner);
    for(const [account,time] of recent){if(time+7000<=now)recent.delete(account);}
    recent.set(owner,now);
    try {
      const timeout=AbortSignal.timeout(25_000), requestSignal=signal?AbortSignal.any([signal,timeout]):timeout;
      const output=await generate(provider,key,'You are Narrow Signal Daily, a personal conversation assistant. Respond in the user’s language. No tools or workspace access.',
        [...history,{role:'user',text,parts:[]}],()=>{},requestSignal);
      if(signal?.aborted||!output.text.trim())return {reply:'failed'};
      liveRequest(db,'exchange',owner,{...input,after:info().thread.count,messages:[
        {...liveText(answer,output.text),role:'assistant',input:output.input,output:output.output,
          ...(output.cache?{cache:output.cache}:{}),model:provider.model,duration:Date.now()-now},
      ]});
      return {reply:'done',text:output.text};
    }catch{return {reply:'failed'};}
    finally{pending.delete(owner);}
  }

  return {enabled,reply};
}

export type DailyEngine=ReturnType<typeof dailyEngine>;
