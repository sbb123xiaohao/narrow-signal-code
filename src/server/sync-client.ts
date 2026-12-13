import {randomUUID} from 'node:crypto';
import type {Store} from './store.js';
import {Problem,nonempty,str} from '../shared/contracts.js';
import type {Core,Project} from '../shared/contracts.js';
import {studioOrigin,type AccountSecurity,type SyncAccountState} from '../shared/account-security.js';
import {validId} from '../sync/live-messages.js';
import {LiveSync} from './live-sync.js';
import {readCache} from '../shared/cache-usage.js';
import type {LiveConnection} from './live-sync.js';
import {StudioUsage} from './studio-usage.js';
import type {StudioUsageRecorder} from './studio-usage.js';

type Body=Record<string,any>;
type Connection={email:string;token:string;totp:boolean;security:AccountSecurity|null;abort:AbortController;live?:LiveConnection;studioAccount?:string};
type PendingEmail={email:string;challenge:string;codeLength?:6|8};

function security(value:unknown):AccountSecurity|null {
  if(!value||typeof value!=='object')return null;
  const flags=value as Partial<AccountSecurity>;
  if(typeof flags.mailConfigured!=='boolean'||typeof flags.emailVerified!=='boolean'||typeof flags.emailFactor!=='boolean')return null;
  return {mailConfigured:flags.mailConfigured,emailVerified:flags.emailVerified,emailFactor:flags.emailFactor};
}

async function remoteJson(response:Response) {
  if(!response.body)throw new Problem(502,'sync_protocol');
  const reader=response.body.getReader(),chunks:Uint8Array[]=[];
  let size=0;
  try{
    for(;;){
      const {value,done}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>4_000_000)throw new Problem(502,'sync_protocol');
      chunks.push(value);
    }
    const value:unknown=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if(!value||typeof value!=='object'||Array.isArray(value))throw new Problem(502,'sync_protocol');
    return value as Body;
  }catch(error){
    if(error instanceof Problem)throw error;
    if(error instanceof SyntaxError)throw new Problem(502,'sync_protocol');
    throw new Problem(502,'sync_unreachable');
  }finally{
    try{await reader.cancel();}catch{}
    reader.releaseLock();
  }
}

async function request(token:string,method:string,body:Body,signal?:AbortSignal) {
  let response:Response;
  const timeout=AbortSignal.timeout(15_000);
  try{
    response=await fetch(studioOrigin+'/v1/'+method,{
      method:'POST',redirect:'error',body:JSON.stringify(body),signal:signal?AbortSignal.any([signal,timeout]):timeout,
      headers:{'Content-Type':'application/json','X-Nuvora-Sync':'1',...(token?{Authorization:'Bearer '+token}:{})},
    });
  }catch{throw new Problem(502,'sync_unreachable');}
  const data=await remoteJson(response).catch(error=>{
    if(response.status===401)return {code:'sync_auth'} as Body;
    if(response.status>=500)throw new Problem(502,'sync_unreachable');
    throw error;
  });
  if(response.status>=500&&!['mail_delivery','mail_unavailable'].includes(data.code))throw new Problem(502,'sync_unreachable');
  if(!response.ok)throw new Problem(response.status,typeof data.code==='string'?data.code:'sync_protocol');
  return data;
}

export class SyncClient {
  private readonly store:Store;
  private readonly core:Core;
  readonly live:LiveSync;
  private readonly usage:StudioUsage;
  private usageTimer?:ReturnType<typeof setInterval>;
  private sendingUsage?:Promise<void>;
  private signed?:Connection;
  private pending?:PendingEmail;
  private signing?:AbortController;
  private stopped=false;

  constructor(store:Store,core:Core){
    this.store=store;this.core=core;
    this.live=new LiveSync(store,core,()=>this.signed?.live);
    this.usage=new StudioUsage(store,core);
  }
  start(){
    this.live.start();
    this.usageTimer=setInterval(()=>this.flushUsage(),10_000);
    this.usageTimer.unref();
  }
  async close(){
    this.stopped=true;
    clearInterval(this.usageTimer);
    this.cancelSignIn();
    this.disconnect();
    await Promise.all([this.live.close(),this.sendingUsage]);
  }
  private disconnect(){
    this.signed?.abort.abort();
    this.signed=undefined;
  }
  private cancelSignIn(){
    this.signing?.abort();
    this.signing=undefined;
    this.pending=undefined;
  }
  state():SyncAccountState {
    return {base:studioOrigin,email:this.signed?.email??'',connected:Boolean(this.signed),
      ...(this.signed?.live?{accountId:this.signed.live.account}:{}),
      ...(this.signed?.studioAccount?{managed:true}:{}),
      totp:this.signed?.totp??false,liveSupported:Boolean(this.signed?.live),
      security:this.signed?.security??null,pendingEmail:this.pending?.email??'',
      pendingCodeLength:this.pending?.codeLength};
  }
  private async signIn(action:string,body:Body){
    const pending=this.pending;
    const confirming=action==='login-email-confirm';
    if(confirming&&!pending)throw new Problem(400,'email_code_invalid');
    if(!confirming)this.pending=undefined;
    this.signing?.abort();
    const attempt=new AbortController();
    this.signing=attempt;
    try{
      const reply=await request('',action,confirming?{challenge:pending!.challenge,emailCode:body.emailCode}:
        {email:body.email,password:body.password,invite:body.invite,code:body.code,locale:body.locale},attempt.signal);
      if(this.stopped||this.signing!==attempt)throw new Problem(409,'changed');
      if((action==='login'||action==='register')&&reply.step==='email'){
        if(!validId(reply.challenge))throw new Problem(502,'sync_protocol');
        const email=nonempty(reply.email,254,'sync_protocol');
        this.disconnect();
        const codeLength=reply.codeLength===6||reply.codeLength===8?reply.codeLength:undefined;
        this.pending={email,challenge:reply.challenge,codeLength};
        return this.state();
      }
      const token=nonempty(reply.token,512,'sync_protocol'),email=nonempty(reply.email,254,'sync_protocol');
      if(confirming&&email!==pending!.email)throw new Problem(502,'sync_protocol');
      const signed:Connection={email,token,totp:Boolean(reply.totp),security:security(reply.security),abort:new AbortController()};
      if(reply.managed===true&&validId(reply.accountId))signed.studioAccount=reply.accountId;
      if(validId(reply.accountId)&&reply.liveSupported!==false)signed.live={base:studioOrigin,account:reply.accountId,post:(route,body)=>this.post(signed,route,body)};
      this.disconnect();
      this.signed=signed;this.pending=undefined;
      void this.live.tick();
      this.flushUsage();
      return this.state();
    }finally{if(this.signing===attempt)this.signing=undefined;}
  }
  usageRecorder():StudioUsageRecorder|undefined {
    const connection=this.signed,account=connection?.studioAccount;
    if(!connection||!account)return;
    return event=>{
      if(connection!==this.signed||this.stopped)return;
      this.usage.enqueue(studioOrigin,account,event);
      queueMicrotask(()=>this.flushUsage());
    };
  }

  private flushUsage(){
    const connection=this.signed,account=connection?.studioAccount;
    if(!connection||!account||this.stopped||this.sendingUsage)return;
    this.sendingUsage=this.usage.deliver(studioOrigin,account,async events=>{
      const reply=await this.post(connection,'usage',{events});
      return reply.ok===true;
    }).catch(()=>{}).finally(()=>{this.sendingUsage=undefined;});
  }

  private async post(connection:Connection,method:string,body:Body){
    try{
      const data=await request(connection.token,method,body,connection.abort.signal);
      if(this.stopped||connection!==this.signed)throw new Problem(401,'sync_auth');
      return data;
    }catch(error){
      if(error instanceof Problem&&error.status===401&&error.code==='sync_auth'&&connection===this.signed)this.disconnect();
      throw error;
    }
  }

  async action(action:string,b:Body,project:Project|null){
    if(action==='state'){
      const connection=this.signed;
      if(b.checkSession===true&&connection?.studioAccount){
        // An expired or revoked bearer clears the local session in post().
        // Older Studio releases have no session route.
        await this.post(connection,'session',{}).catch(()=>{});
      }
      return this.state();
    }
    if(this.stopped)throw new Problem(401,'sync_auth');
    if(action==='login'||action==='register'||action==='login-email-confirm')return this.signIn(action,b);
    if(action==='login-cancel'){this.cancelSignIn();return this.state();}
    if(action==='password-reset-start'||action==='password-reset'){
      try{await request('',action,{email:b.email,newPassword:b.newPassword,resetCode:b.resetCode,code:b.code,locale:b.locale});}
      catch(error){
        if(error instanceof Problem&&(error.status===404||error.status===401))throw new Problem(503,'mail_unavailable');
        throw error;
      }
      if(action==='password-reset'){
        const email=String(b.email??'').trim().toLowerCase();
        if(this.signed?.email===email)this.disconnect();
        if(this.pending?.email===email)this.cancelSignIn();
      }
      return {ok:true};
    }
    if(action.startsWith('live-'))return this.live.action(action.slice(5),b,project);
    const connection=this.signed;
    if(!connection)throw new Problem(401,'sync_auth');
    if(action==='logout'){
      this.cancelSignIn();
      this.disconnect();
      await request(connection.token,'logout',{}).catch(()=>{});
      return this.state();
    }
    const post=(method:string,body:Body)=>this.post(connection,method,body);
    const {store,core}=this;
    if(action==='subscription'){
      const data=await post('subscription',{}).catch(error=>{
        if(error instanceof Problem&&error.status===404)return {unsupported:true};
        throw error;
      });
      return data;
    }
    if(action==='list'){
      const {backups}=await post('list',{});
      if(!Array.isArray(backups))throw new Problem(502,'sync_protocol');
      return {backups:backups.filter((item:Body)=>(item.core??'work')===core)};
    }
    if(action==='security'){
      if(connection.security){
        const data=await post(action,{});
        connection.security=security(data.security);connection.totp=Boolean(data.totp);
      }
      return this.state();
    }
    if(action==='totp-start'||action==='email-verify-start')return post(action,{locale:b.locale});
    if(action==='totp-confirm'){await post(action,{code:b.code,emailCode:b.emailCode});connection.totp=true;return this.state();}
    if(action==='email-factor-start'||action==='password-change-start')return post(action,{password:b.password,code:b.code,locale:b.locale});
    if(action==='email-verify-confirm'||action==='email-factor-confirm'){
      const data=await post(action,{emailCode:b.emailCode,password:b.password,code:b.code});
      connection.security=security(data.security);
      return this.state();
    }
    if(action==='password-change'){
      try{await request(connection.token,action,{password:b.password,newPassword:b.newPassword,code:b.code,emailCode:b.emailCode});}
      catch(error){
        if(error instanceof Problem&&error.code==='sync_auth'&&connection===this.signed)this.disconnect();
        throw error;
      }
      if(connection===this.signed)this.disconnect();
      return this.state();
    }
    if(action==='remove')return post('remove',{id:b.id});
    if(action==='push'){
      if(!project)throw new Problem(409,'project_required');
      const session=store.getSession(project.id,nonempty(b.session,80));
      const title=(session.title||project.name).slice(0,150);
      const messages=store.history(session.id,false,false,true);
      const backup={version:1,core,title,messages:messages.map(m=>({role:m.role,text:m.text,created:m.created,origin:m.origin??m.id,input:m.input,output:m.output,cost:m.cost,model:m.model,duration:m.duration,cache:m.cache})),tasks:store.tasks(session.id).map(t=>({text:t.text,done:Boolean(t.done)}))};
      return post('put',{title,backup});
    }
    if(action==='pull'){
      if(!project)throw new Problem(409,'project_required');
      const {backup}=await post('get',{id:nonempty(b.id,80)});
      if(backup?.version!==1||!Array.isArray(backup.messages)||backup.messages.length>5000||!Array.isArray(backup.tasks)||backup.tasks.length>5000)throw new Problem(400,'invalid_input');
      if((backup.core??'work')!==core)throw new Problem(400,'core_mode');
      const id=store.tx(()=>{
        const id=store.session(project.id,nonempty(backup.title,150));
        for(const m of backup.messages){
          if(!['user','assistant'].includes(m.role))throw new Problem(400,'invalid_input');
          const token=(value:unknown)=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0?value:null;
          store.message({id:randomUUID(),origin:typeof m.origin==='string'&&m.origin.length<=80?m.origin:undefined,session:id,role:m.role,text:str(m.text,500000),created:Number.isSafeInteger(m.created)?m.created:Date.now(),parts:[],input:token(m.input),output:token(m.output),cost:typeof m.cost==='number'&&Number.isFinite(m.cost)&&m.cost>=0?m.cost:null,
            model:typeof m.model==='string'&&m.model.length<=160?m.model:null,duration:token(m.duration),cache:readCache(m.cache,token(m.input))});
        }
        for(const t of backup.tasks)store.addTask(id,nonempty(t.text,400),t.done===true);
        return id;
      });return {id};
    }
    throw new Problem(404,'missing');
  }
}
