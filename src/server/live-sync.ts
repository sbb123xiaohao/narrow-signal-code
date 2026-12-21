import {randomUUID} from 'node:crypto';
import {Problem,clipText,nonempty,requiredText} from '../shared/contracts.js';
import type {Core,Project} from '../shared/contracts.js';
import type {LiveMessage,LiveStatus,SharedConversation,SyncPage} from '../shared/live-sync.js';
import {liveBatchCount,messageBatch,readLiveMessage,sequence,threadId,verifyLiveContent} from '../sync/live-messages.js';
import type {Store} from './store.js';

export interface LiveConnection {
  base: string;
  account: string;
  post(route:string,body:Record<string,unknown>):Promise<Record<string,unknown>>;
}

type Link={
  session:string;thread:string;base:string;account:string;enabled:number;ready:number;cursor:number;
  generation:number;last_synced:number|null;error:string|null;has_more:number;
};

const interval=3_000;
const originExpression="coalesce(nullif(m.origin,''),m.id)";

function pageOf(data:Record<string,unknown>,sent:LiveMessage[],after:number):SyncPage {
  if(!Array.isArray(data.acks)||data.acks.length!==sent.length||!Array.isArray(data.entries)||
    data.entries.length>liveBatchCount||typeof data.more!=='boolean'||(data.more&&!data.entries.length))
    throw new Problem(502,'sync_protocol');
  const acks=data.acks.map((item,index)=>{
    if(!item||item.origin!==sent[index].origin||sequence(item.seq)===0)throw new Problem(502,'sync_protocol');
    return {origin:sent[index].origin,seq:Number(item.seq)};
  });
  const entries=data.entries.map((item,index)=>{
    if(!item||item.seq!==after+index+1)throw new Problem(502,'sync_protocol');
    return {seq:Number(item.seq),message:readLiveMessage(item.message)};
  });
  // Concurrent writers may push an acknowledged upload onto a later page.
  // A missing entry on the last page cannot represent a completed upload.
  const acknowledged=new Set<number>();
  for(const ack of acks){
    const entry=entries[ack.seq-after-1];
    if(ack.seq<=after||acknowledged.has(ack.seq)||(entry?entry.message.origin!==ack.origin:!data.more))
      throw new Problem(502,'sync_protocol');
    acknowledged.add(ack.seq);
  }
  return {acks,entries,more:data.more};
}

function summary(raw:unknown):SharedConversation {
  if(!raw||typeof raw!=='object')throw new Problem(502,'sync_protocol');
  const row=raw as Record<string,unknown>;
  const updated=sequence(row.updated);
  if(updated>8_640_000_000_000_000)throw new Problem(502,'sync_protocol');
  return {id:threadId(row.id),title:requiredText(row.title,120),updated,count:sequence(row.count)};
}

export class LiveSync {
  private readonly store:Store;
  private readonly core:Core;
  private readonly connection:()=>LiveConnection|undefined;
  private readonly running=new Map<string,Promise<void>>();
  private readonly checkedSessions=new Set<string>();
  private timer?:ReturnType<typeof setInterval>;
  private scan?:Promise<void>;
  private closed=false;
  get revision(){return this.store.kv('liveRevision',0);}
  private changed(){this.store.put('liveRevision',this.revision+1);}

  constructor(store:Store,core:Core,connection:()=>LiveConnection|undefined){
    this.store=store;this.core=core;this.connection=connection;
  }
  start(){
    this.timer=setInterval(()=>{void this.tick();},interval);
    this.timer.unref();
  }
  async close(){
    this.closed=true;
    clearInterval(this.timer);
    await Promise.allSettled([...this.running.values(),...(this.scan?[this.scan]:[])]);
  }

  private link(session:string) {
    return this.store.db.prepare('SELECT * FROM live_links WHERE session=?').get(session) as Link|undefined;
  }
  private uniqueOrigins(session:string) {
    // Imports always create a new session. Check its historical identities
    // once, including links opened by older builds, before syncing any rows.
    if(this.checkedSessions.has(session))return true;
    const duplicate=this.store.db.prepare(`SELECT 1 FROM messages m WHERE m.session=?
      GROUP BY ${originExpression} HAVING count(*)>1 LIMIT 1`).get(session);
    if(duplicate)return false;
    this.checkedSessions.add(session);
    return true;
  }
  private owns(link:Link,connection?:LiveConnection){
    return Boolean(connection&&connection.base===link.base&&connection.account===link.account);
  }
  private current(link:Link,connection:LiveConnection) {
    if(this.closed||this.connection()!==connection)return false;
    const now=this.link(link.session);
    return Boolean(now?.enabled&&now.thread===link.thread&&now.generation===link.generation&&now.cursor===link.cursor);
  }
  private signed(){
    const connection=this.connection();
    if(!connection||this.closed)throw new Problem(401,'sync_auth');
    return connection;
  }
  private call(connection:LiveConnection,route:string,body:Record<string,unknown>={}) {
    return connection.post('live/'+route,{...body,core:this.core});
  }
  state(session:string):LiveStatus {
    const link=this.link(session);
    if(!link)return {state:'local',enabled:false};
    const common={thread:link.thread,enabled:Boolean(link.enabled),lastSynced:link.last_synced};
    if(!link.enabled)return {...common,state:'paused'};
    if(!this.owns(link,this.connection()))return {...common,state:'signin'};
    if(this.running.has(session))return {...common,state:'syncing'};
    if(link.error)return {...common,state:link.error==='sync_unreachable'?'offline':'error',error:link.error};
    if(!this.uniqueOrigins(session))return {...common,state:'error',error:'live_duplicate'};
    const pending=this.store.db.prepare(`SELECT 1 FROM messages m
      LEFT JOIN live_positions p ON p.session=m.session AND p.origin=${originExpression}
      WHERE m.session=? AND (p.thread IS NULL OR p.thread<>?) LIMIT 1`).get(session,link.thread);
    return {...common,state:link.last_synced&&!link.has_more&&!pending?'synced':'pending'};
  }

  detach(session:string,clearPositions=false) {
    this.checkedSessions.delete(session);
    this.store.db.prepare('DELETE FROM live_links WHERE session=?').run(session);
    if(clearPositions)this.store.db.prepare('DELETE FROM live_positions WHERE session=?').run(session);
  }

  async action(action:string,body:Record<string,unknown>,project:Project|null) {
    if(action==='list'){
      const connection=this.signed();
      const data=await this.call(connection,'list');
      if(this.connection()!==connection||this.closed)throw new Problem(401,'sync_auth');
      if(!Array.isArray(data.threads)||data.threads.length>100)throw new Problem(502,'sync_protocol');
      return {threads:data.threads.map(summary)};
    }
    if(action==='delete'){
      const connection=this.signed(),id=threadId(body.id);
      await this.call(connection,'delete',{id});
      if(this.connection()===connection&&!this.closed){
        this.store.db.prepare('DELETE FROM live_links WHERE base=? AND account=? AND thread=?').run(connection.base,connection.account,id);
      }
      return {ok:true};
    }
    if(!project)throw new Problem(409,'project_required');
    if(action==='open')return this.open(project,threadId(body.id));
    const session=this.store.getSession(project.id,nonempty(body.session,80));
    const link=this.link(session.id);
    if(action==='state')return this.state(session.id);
    if(action==='start'){
      const connection=this.signed();
      if(link&&!this.owns(link,connection))throw new Problem(409,'live_account');
      if(!link){
        if(!this.uniqueOrigins(session.id))throw new Problem(409,'live_duplicate');
        this.store.db.prepare('INSERT INTO live_links(session,thread,base,account,ready) VALUES(?,?,?,?,0)')
          .run(session.id,randomUUID(),connection.base,connection.account);
      }
      this.kick(session.id);
      return this.state(session.id);
    }
    if(!link)throw new Problem(404,'live_missing');
    if(action==='detach'){
      this.store.tx(()=>{this.detach(session.id);this.changed();});
      return this.state(session.id);
    }
    if(action==='enable'){
      if(typeof body.enabled!=='boolean')throw new Problem(400,'invalid_input');
      if(body.enabled&&!this.owns(link,this.signed()))throw new Problem(409,'live_account');
      this.store.db.prepare('UPDATE live_links SET enabled=?,generation=generation+1,error=NULL WHERE session=? AND enabled<>?')
        .run(Number(body.enabled),session.id,Number(body.enabled));
      if(body.enabled)this.kick(session.id);
      return this.state(session.id);
    }
    if(action==='now'){
      if(!this.owns(link,this.signed()))throw new Problem(409,'live_account');
      await this.run(session.id);
      return this.state(session.id);
    }
    throw new Problem(404,'missing');
  }

  private async open(project:Project,id:string) {
    const connection=this.signed();
    const {thread}=await this.call(connection,'info',{id});
    const room=summary(thread);
    if(room.id!==id)throw new Problem(502,'sync_protocol');
    if(this.connection()!==connection||this.closed)throw new Problem(401,'sync_auth');
    const selected=this.store.tx(()=>{
      const found=this.store.db.prepare(`SELECT s.id AS session,s.project FROM live_links l JOIN sessions s ON s.id=l.session
        WHERE l.thread=? AND l.base=? AND l.account=?`).get(id,connection.base,connection.account) as {session:string;project:string}|undefined;
      if(found)return found;
      const session=this.store.session(project.id,room.title);
      this.store.db.prepare('INSERT INTO live_links(session,thread,base,account,ready) VALUES(?,?,?,?,1)').run(session,id,connection.base,connection.account);
      this.changed();
      return {session,project:project.id};
    });
    this.kick(selected.session);
    return selected;
  }

  private kick(session:string){void this.run(session).catch(()=>{});}
  tick() {
    if(this.closed||!this.connection())return Promise.resolve();
    if(!this.scan)this.scan=this.scanLinks().catch(()=>{}).finally(()=>{this.scan=undefined;});
    return this.scan;
  }
  private async scanLinks() {
    const connection=this.signed();
    const links=this.store.db.prepare(`SELECT session FROM live_links WHERE enabled=1 AND base=? AND account=?
      AND coalesce(error,'') NOT IN ('live_missing','live_cursor','live_conflict','live_duplicate') ORDER BY coalesce(last_attempt,0),session`).all(connection.base,connection.account);
    for(const row of links){
      if(this.closed||this.connection()!==connection)break;
      try{await this.run(String(row.session));}
      catch(e){if(e instanceof Problem&&['sync_unreachable','sync_auth'].includes(e.code))break;}
    }
  }
  private run(session:string) {
    const previous=this.running.get(session);
    if(previous)return previous;
    const link=this.link(session),connection=this.connection();
    if(this.closed||!link?.enabled||!connection||!this.owns(link,connection))return Promise.resolve();
    const promise=this.exchange(link,connection).catch(error=>{
      if(this.current(link,connection)){
        const code=error instanceof Problem?error.code:'sync_protocol';
        this.store.db.prepare('UPDATE live_links SET error=? WHERE session=?').run(code,link.session);
      }
      throw error;
    }).finally(()=>this.running.delete(session));
    this.running.set(session,promise);
    return promise;
  }

  private pending(link:Link) {
    const rows=this.store.db.prepare(`SELECT ${originExpression} AS origin,m.role,m.text,m.created,m.input,m.output,m.cost,m.model,m.duration,m.cache_read,m.cache_write
      FROM messages m LEFT JOIN live_positions p ON p.session=m.session AND p.origin=${originExpression}
      WHERE m.session=? AND (p.thread IS NULL OR p.thread<>?)
      ORDER BY p.seq IS NULL,p.seq,m.rowid LIMIT ?`).iterate(link.session,link.thread,liveBatchCount+1);
    function* outgoing(){for(const {cache_read,cache_write,...row} of rows)yield readLiveMessage({...row,cache:{read:cache_read,write:cache_write}});}
    return messageBatch(outgoing());
  }

  private async exchange(link:Link,connection:LiveConnection) {
    if(!this.uniqueOrigins(link.session))throw new Problem(409,'live_duplicate');
    this.store.db.prepare('UPDATE live_links SET last_attempt=? WHERE session=?').run(Date.now(),link.session);
    if(!link.ready){
      const row=this.store.db.prepare(`SELECT s.title,p.name FROM sessions s JOIN projects p ON s.project=p.id WHERE s.id=?`).get(link.session);
      if(!row)return;
      const title=clipText(String(row.title||'').trim()||String(row.name||'').trim()||'Narrow Signal',120);
      await this.call(connection,'create',{id:link.thread,title});
      if(!this.current(link,connection))return;
      this.store.db.prepare('UPDATE live_links SET ready=1 WHERE session=? AND thread=? AND generation=?')
        .run(link.session,link.thread,link.generation);
      link.ready=1;
    }
    for(let batchIndex=0;batchIndex<4&&this.current(link,connection);batchIndex++){
      const {batch,more}=this.pending(link);
      const data=await this.call(connection,'exchange',{id:link.thread,after:link.cursor,messages:batch});
      if(!this.current(link,connection))return;
      const page=pageOf(data,batch,link.cursor);
      if(!this.applyPage(link,page,connection))return;
      if(!page.more&&!more)return;
    }
  }

  private applyPage(link:Link,page:SyncPage,connection:LiveConnection){
    const next=page.entries.at(-1)?.seq??link.cursor;
    const changed=this.store.tx(()=>{
      if(!this.current(link,connection))return null;
      const locate=this.store.db.prepare(`SELECT m.role,m.text FROM messages m WHERE m.session=? AND ${originExpression}=? LIMIT 1`);
      const position=this.store.db.prepare(`INSERT INTO live_positions(session,origin,thread,seq) VALUES(?,?,?,?)
        ON CONFLICT(session,origin) DO UPDATE SET thread=excluded.thread,seq=excluded.seq
        WHERE live_positions.thread<>excluded.thread`);
      const assigned=this.store.db.prepare('SELECT seq FROM live_positions WHERE session=? AND origin=?');
      let touched=false,added=false;
      const place=(origin:string,seq:number)=>{
        if(position.run(link.session,origin,link.thread,seq).changes)touched=true;
        else if(assigned.get(link.session,origin)?.seq!==seq)throw new Problem(502,'sync_protocol');
      };
      const session=this.store.db.prepare('SELECT updated FROM sessions WHERE id=?').get(link.session);
      for(const ack of page.acks){
        if(locate.get(link.session,ack.origin))place(ack.origin,ack.seq);
      }
      for(const entry of page.entries){
        const stored=locate.get(link.session,entry.message.origin);
        if(stored)verifyLiveContent({role:stored.role,text:stored.text},entry.message);
        else {
          this.store.message({...entry.message,id:randomUUID(),session:link.session,parts:[]});
          added=true;
        }
        place(entry.message.origin,entry.seq);
      }
      if(!page.more&&this.store.db.prepare('SELECT 1 FROM live_positions WHERE session=? AND thread=? AND seq>? LIMIT 1')
        .get(link.session,link.thread,next))throw new Problem(502,'sync_protocol');
      if(added)this.store.db.prepare('UPDATE sessions SET updated=? WHERE id=?')
        .run(Math.max(Date.now(),Number(session?.updated??0)),link.session);
      this.store.db.prepare('UPDATE live_links SET cursor=?,last_synced=?,error=NULL,has_more=? WHERE session=?')
        .run(next,Date.now(),Number(page.more),link.session);
      if(touched||added)this.changed();
      return true;
    });
    if(changed===null)return false;
    link.cursor=next;
    return true;
  }
}
