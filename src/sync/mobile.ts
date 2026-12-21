import type { DatabaseSync } from 'node:sqlite';
import { Problem, requiredText } from '../shared/contracts.js';
import { liveRequest } from './live.js';
import { threadId } from './live-messages.js';
import { liveEntry, liveText } from './daily-engine.js';
import type { DailyEngine } from './daily-engine.js';

export function mobileMessaging(db:DatabaseSync, daily:DailyEngine) {
  return async (owner:string,body:Record<string,unknown>)=>{
    const core=body.core;
    if(core!=='daily'&&core!=='work')throw new Problem(400,'core_mode');
    const id=threadId(body.id), origin='phone:'+threadId(body.request).toLowerCase();
    const text=requiredText(body.text,12_000), input={core,id};
    const info=liveRequest(db,'info',owner,input) as {thread:{count:number}};
    const existing=liveEntry(db,id,origin);
    if(existing&&(existing.message.role!=='user'||existing.message.text!==text))throw new Problem(409,'changed');
    if(!existing)liveRequest(db,'exchange',owner,{...input,after:info.thread.count,messages:[liveText(origin,text)]});
    if(core!=='daily'||body.reply===false)return {stored:true,reply:'off'};
    return {stored:true,reply:(await daily.reply(owner,id,origin)).reply};
  };
}
