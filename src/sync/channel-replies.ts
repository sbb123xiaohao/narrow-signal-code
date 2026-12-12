import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { ChannelSender, ChatChannel } from './channel-delivery.js';
import type { DailyEngine } from './daily-engine.js';

export type ChannelScope={owner:string;thread:string;sender:string};

type Job={thread:string;origin:string;binding:string;channel:ChatChannel;reference:string;tries:number;deadline:number};
type Route={scope:ChannelScope;sender:ChannelSender;binding:string};

const replyWindow=10*60_000;
const maxQueued=64;
const maxAttempts=4;

export function channelReplies(db:DatabaseSync,daily:DailyEngine) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS channel_replies (
      thread TEXT NOT NULL, origin TEXT NOT NULL, binding TEXT NOT NULL, channel TEXT NOT NULL,
      reference TEXT NOT NULL, tries INTEGER NOT NULL DEFAULT 0, next INTEGER NOT NULL, deadline INTEGER NOT NULL,
      state TEXT NOT NULL DEFAULT 'queued', reason TEXT NOT NULL DEFAULT '',
      PRIMARY KEY(thread,origin), FOREIGN KEY(thread,origin) REFERENCES live_messages(thread,origin) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS channel_replies_pending ON channel_replies(state,next);
    UPDATE channel_replies SET state='uncertain',reason='restarted' WHERE state='sending';
  `);

  const routes=new Map<ChatChannel,Route>(), stop=new AbortController();
  const insert=db.prepare('INSERT INTO channel_replies(thread,origin,binding,channel,reference,next,deadline) VALUES(?,?,?,?,?,?,?)');
  const ready=db.prepare(`SELECT thread,origin,binding,channel,reference,tries,deadline FROM channel_replies
    WHERE state='queued' AND next<=? ORDER BY next,rowid LIMIT 1`);
  const set=db.prepare('UPDATE channel_replies SET state=?,reason=?,next=?,tries=? WHERE thread=? AND origin=?');
  const markSending=db.prepare(`UPDATE channel_replies SET state='sending',reason='' WHERE thread=? AND origin=?
    AND state='queued' AND deadline>? AND EXISTS(SELECT 1 FROM live_threads WHERE id=? AND owner=? AND core='daily' AND removed=0)`);
  const expire=db.prepare("UPDATE channel_replies SET state='failed',reason='expired' WHERE state='queued' AND deadline<=?");
  const interrupted=db.prepare("UPDATE channel_replies SET state='uncertain',reason='storage' WHERE thread=? AND origin=? AND state='sending'");
  let timer:ReturnType<typeof setInterval>|undefined, active:Promise<void>|undefined;
  let lastError=0;

  function register(channel:ChatChannel,scope:ChannelScope,sender:ChannelSender) {
    const binding=createHash('sha256').update(JSON.stringify([channel,scope.owner,scope.thread,scope.sender,sender.identity])).digest('hex');
    routes.set(channel,{scope,sender,binding});
  }

  // Called by the conversation write transaction. A rollback then removes both records.
  function enqueue(channel:ChatChannel,origin:string,reference:string,received:number) {
    const route=routes.get(channel), now=Date.now(), deadline=Math.min(now,received)+replyWindow;
    if(!route||!daily.enabled(route.scope.owner)||deadline<=now||
      Number(db.prepare("SELECT count(*) AS n FROM channel_replies WHERE state IN ('queued','sending')").get()?.n)>=maxQueued)return false;
    insert.run(route.scope.thread,origin,route.binding,channel,reference,now,deadline);
    return true;
  }

  function finish(job:Job,state:string,reason='',next=0,tries=job.tries) {
    set.run(state,reason,next,tries,job.thread,job.origin);
  }

  function retry(job:Job,reason:string,delay:number) {
    const at=Date.now()+delay, tries=job.tries+1;
    if(at>=job.deadline||tries>=maxAttempts)finish(job,'failed',reason,0,tries);
    else finish(job,'queued',reason,at,tries);
  }

  async function process(job:Job) {
    const route=routes.get(job.channel);
    if(!route||route.binding!==job.binding||!daily.enabled(route.scope.owner)){
      finish(job,'failed','binding');return;
    }
    const response=await daily.reply(route.scope.owner,job.thread,job.origin,stop.signal).catch(()=>null);
    if(stop.signal.aborted)return;
    if(!response){finish(job,'failed','conversation');return;}
    if(response.reply==='busy'){finish(job,'queued','',response.at);return;}
    if(response.reply==='off'){finish(job,'failed','model');return;}
    if(response.reply==='failed'){retry(job,'model',5000);return;}
    const result=await route.sender.send(response.text,job.reference,stop.signal,()=>
      !stop.signal.aborted&&Boolean(markSending.run(job.thread,job.origin,Date.now(),job.thread,route.scope.owner).changes));
    if(result.state==='sent'||result.state==='uncertain')finish(job,result.state);
    else if(result.state==='retry')retry(job,'delivery',result.delay);
    else if(result.state==='refused')finish(job,'failed','delivery');
    else if(!stop.signal.aborted)finish(job,'failed','expired');
  }

  function storageError() {
    if(lastError+60_000>Date.now())return;
    lastError=Date.now();
    console.error('Narrow Signal channel replies could not update the local delivery record.');
  }

  function tick() {
    if(active||stop.signal.aborted)return;
    try{
      expire.run(Date.now());
      const job=ready.get(Date.now()) as Job|undefined;
      if(job)active=process(job).catch(()=>{
        try{interrupted.run(job.thread,job.origin);}finally{storageError();}
      }).catch(storageError).finally(()=>{active=undefined;});
    }catch{storageError();}
  }

  function start() {
    if(!routes.size)return;
    timer=setInterval(tick,400);
    timer.unref();
    tick();
  }

  async function close() {
    stop.abort();
    clearInterval(timer);
    await active;
  }

  function stats() {
    const totals=db.prepare('SELECT channel,state,reason,count(*) AS count FROM channel_replies GROUP BY channel,state,reason ORDER BY channel,state,reason').all();
    return {enabled:[...routes.keys()],totals};
  }

  return {register,enqueue,start,close,stats};
}

export type ChannelReplies=ReturnType<typeof channelReplies>;
