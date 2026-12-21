import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {DatabaseSync} from 'node:sqlite';
import {serveSync} from '../dist/sync/service.js';
import {otp} from '../dist/sync/auth.js';

const invite='accounts-fixture-only';
const initialPassword='fixture starting password';
const nextPassword='fixture replacement password';
const totpCode=seed=>otp(seed,Math.floor(Date.now()/30000));
const different=code=>(code[0]==='1'?'2':'1')+code.slice(1);

test('sync refuses snapshots beyond restore limits without consuming a backup slot',async t=>{
 const f=await fixture(t,false), {token}=await f.register();
 const save=backup=>f.request('put',{title:'Scope',backup:{version:1,core:'work',title:'Scope',messages:[],tasks:[],...backup}},token);
 const tasks=Array(5000).fill({text:'A',done:false});
 assert.equal((await save({tasks})).status,200);
 for(const large of [{tasks:tasks.concat(tasks[0])},{messages:Array(5001).fill({role:'assistant',text:'Reply',created:1})}]){
   const result=await save(large);
   assert.equal(result.status,413);
   assert.equal(result.body.code,'sync_backup_large');
 }
 assert.equal((await f.post('list',{},token)).backups.length,1);
});

test('a snapshot cannot be saved with invalid task state, dates, text or core',async t=>{
 const f=await fixture(t,false), {token}=await f.register();
 const backup={version:1,title:'Before',messages:[],tasks:[]};
 for(const change of [
   {tasks:[{text:'A',done:'false'}]}, {messages:[null]}, {core:'other'},
   {core:'daily',tasks:[{text:'work only',done:false}]},
   {messages:[{role:'assistant',created:9e15,text:'too late'}]},
   {messages:[{role:'user',created:1,text:'prefix\0suffix'}]},
 ]){
   const res=await f.request('put',{title:'Before',backup:{...backup,...change}},token);
   assert.equal(res.status,400,JSON.stringify(change));
 }
 assert.equal((await f.post('list',{},token)).backups.length,0);
});

test('old snapshots without an inner title remain restorable under the stored title',async t=>{
 const f=await fixture(t,false), {token}=await f.register();
 const {id}=await f.post('put',{title:'Earlier title',backup:{version:1,messages:[],tasks:[]}},token);
 const db=new DatabaseSync(path.join(f.dir,'sync.sqlite'));
 try { db.prepare('UPDATE backups SET data=? WHERE id=?').run(JSON.stringify({version:1,messages:[],tasks:[]}),id); }
 finally {db.close();}
 const {backup}=await f.post('get',{id},token);
 assert.equal(backup.title,'Earlier title');
 assert.equal(backup.core??'work','work');
});

async function fixture(t,configureMail=true){
 const dir=await mkdtemp(path.join(tmpdir(),'nuvora-accounts-'));
 const inbox=[];
 const options={dir,host:'127.0.0.1',port:0,invite,admin:''};
 if(configureMail)options.mail=async message=>{inbox.push(message);};
 const service=await serveSync(options);
 t.after(async()=>{await service.close();await rm(dir,{recursive:true,force:true});});
 async function request(action,body={},token=''){
  const headers={'X-Nuvora-Sync':'1','Content-Type':'application/json'};
  if(token)headers.Authorization='Bearer '+token;
  const response=await fetch('http://127.0.0.1:'+service.port+'/v1/'+action,{method:'POST',headers,body:JSON.stringify(body)});
  return {status:response.status,body:await response.json()};
 }
 const post=async(action,body={},token='')=>{
  const reply=await request(action,body,token);
  assert.equal(reply.status,200,action+' '+JSON.stringify(reply.body));
  return reply.body;
 };
 const register=(email='account@example.invalid')=>post('register',{email,password:initialPassword,invite});
 const latestCode=()=>inbox.at(-1).text.split('\n\n')[1];
 async function verified(email){
  const account=await register(email);
  await post('email-verify-start',{},account.token);
  const status=await post('email-verify-confirm',{emailCode:latestCode()},account.token);
  assert.equal(status.security.emailVerified,true);
  return account;
 }
 return {dir,inbox,post,request,register,latestCode,verified};
}

test('mailbox verification is optional, scoped to the requesting session, rate-limited and single-use',async t=>{
 t.mock.timers.enable({apis:['Date'],now:Date.now()});
 const f=await fixture(t);
 const account=await f.register();
 assert.deepEqual(account.security,{mailConfigured:true,emailVerified:false,emailFactor:false});
 const other=await f.post('login',{email:account.email,password:initialPassword});
 assert.ok(other.token);
 let reply=await f.request('email-factor-start',{password:initialPassword},account.token);
 assert.equal(reply.body.code,'email_verification_required');
 await f.post('email-verify-start',{locale:'zh-CN'},account.token);
 const code=f.latestCode();
 assert.match(code,/^\d{8}$/);
 assert.equal(f.inbox[0].to,account.email);
 assert.match(f.inbox[0].subject,/邮箱验证码/);
 reply=await f.request('email-verify-confirm',{emailCode:code},other.token);
 assert.equal(reply.body.code,'email_code_invalid');
 reply=await f.request('email-verify-start',{},account.token);
 assert.equal(reply.status,429);
 const db=new DatabaseSync(path.join(f.dir,'sync.sqlite'),{readOnly:true});
 assert.match(db.prepare('SELECT digest FROM account_challenges').get().digest,/^[0-9a-f]{64}$/);
 db.close();
 for(let i=0;i<5;i++){
  reply=await f.request('email-verify-confirm',{emailCode:different(code)},account.token);
  assert.equal(reply.body.code,'email_code_invalid');
 }
 assert.equal((await f.request('email-verify-confirm',{emailCode:code},account.token)).body.code,'email_code_invalid');
 t.mock.timers.tick(31_000);
 await f.post('email-verify-start',{},account.token);
 const expired=f.latestCode();
 t.mock.timers.tick(10*60_000+1);
 assert.equal((await f.request('email-verify-confirm',{emailCode:expired},account.token)).body.code,'email_code_invalid');
 await f.post('email-verify-start',{},account.token);
 const valid=f.latestCode();
 assert.equal((await f.post('email-verify-confirm',{emailCode:valid},account.token)).security.emailVerified,true);
 assert.equal((await f.request('email-verify-confirm',{emailCode:valid},account.token)).status,409);
 assert.equal((await f.post('security',{},other.token)).security.emailVerified,true);
});

test('email sign-in can be used alone and combined with TOTP, and changing a factor revokes other sessions',async t=>{
 const f=await fixture(t);
 const {token,email}=await f.verified();
 const credentials={email,password:initialPassword};
 await f.post('email-factor-start',credentials,token);
 assert.equal((await f.post('email-factor-confirm',{...credentials,emailCode:f.latestCode()},token)).security.emailFactor,true);
 const first=await f.post('login',credentials);
 assert.equal(first.step,'email');
 assert.equal(first.token,undefined);
 assert.equal((await f.request('list',{},first.challenge)).status,401);
 const firstCode=f.latestCode();
 assert.equal((await f.request('login-email-confirm',{challenge:first.challenge,emailCode:different(firstCode)})).body.code,'email_code_invalid');
 const signed=await f.post('login-email-confirm',{challenge:first.challenge,emailCode:firstCode});
 assert.equal(signed.totp,false);
 assert.equal((await f.request('login-email-confirm',{challenge:first.challenge,emailCode:firstCode})).status,400);
 const {secret}=await f.post('totp-start',{},signed.token);
 const setupCode=f.latestCode();
 assert.equal((await f.request('totp-confirm',{code:totpCode(secret)},signed.token)).body.code,'email_code_invalid');
 await f.post('totp-confirm',{code:totpCode(secret),emailCode:setupCode},signed.token);
 assert.equal((await f.request('list',{},token)).status,401);
 const sent=f.inbox.length;
 assert.equal((await f.request('login',credentials)).body.code,'otp_required');
 assert.equal(f.inbox.length,sent);
 const second=await f.post('login',{...credentials,code:totpCode(secret)});
 const both=await f.post('login-email-confirm',{challenge:second.challenge,emailCode:f.latestCode()});
 assert.equal(both.totp,true);
 assert.equal(both.security.emailFactor,true);
 assert.equal((await f.request('email-factor-start',credentials,both.token)).body.code,'otp_required');
 await f.post('email-factor-start',{...credentials,code:totpCode(secret)},both.token);
 const disabled=await f.post('email-factor-confirm',{...credentials,code:totpCode(secret),emailCode:f.latestCode()},both.token);
 assert.equal(disabled.security.emailFactor,false);
 assert.equal((await f.request('list',{},signed.token)).status,401);
 assert.ok((await f.post('login',{...credentials,code:totpCode(secret)})).token);
});

test('password recovery responds uniformly, requires existing TOTP and consumes a reset code exactly once',async t=>{
 const f=await fixture(t);
 const account=await f.verified(),unverified=await f.register('unverified@example.invalid');
 const {secret}=await f.post('totp-start',{},account.token);
 await f.post('totp-confirm',{code:totpCode(secret)},account.token);
 const second=await f.post('login',{email:account.email,password:initialPassword,code:totpCode(secret)});
 const sends=f.inbox.length;
 const recovery=email=>f.request('password-reset-start',{email});
 const replies=await Promise.all([recovery('unknown@example.invalid'),recovery(unverified.email),recovery(account.email)]);
 for(const reply of replies)assert.deepEqual(reply,{status:200,body:{ok:true}});
 for(let i=0;f.inbox.length===sends&&i<25;i++)await sleep(20);
 assert.equal(f.inbox.length,sends+1);
 assert.equal(f.inbox.at(-1).to,account.email);
 const resetCode=f.latestCode();
 assert.match(resetCode,/^[A-Za-z0-9_-]{32}$/);
 const reset={email:account.email,newPassword:nextPassword,resetCode};
 assert.equal((await f.request('password-reset',reset)).body.code,'reset_code_invalid');
 const attempt=()=>f.request('password-reset',{...reset,code:totpCode(secret)});
 const results=await Promise.all([attempt(),attempt()]);
 assert.deepEqual(results.map(r=>r.status).sort(),[200,400]);
 assert.equal((await attempt()).status,400);
 assert.equal((await f.request('list',{},account.token)).status,401);
 assert.equal((await f.request('list',{},second.token)).status,401);
 assert.equal((await f.request('login',{email:account.email,password:initialPassword,code:totpCode(secret)})).status,401);
 assert.equal((await f.request('login',{email:account.email,password:nextPassword})).body.code,'otp_required');
 assert.ok((await f.post('login',{email:account.email,password:nextPassword,code:totpCode(secret)})).token);
});

test('signed-in password changes check the current password and email proof and revoke all tokens',async t=>{
 const f=await fixture(t);
 const {email,token}=await f.verified();
 const change={password:initialPassword,newPassword:nextPassword};
 assert.equal((await f.request('password-change',{...change,password:'incorrect password'},token)).body.code,'password_current');
 await f.post('email-factor-start',change,token);
 await f.post('email-factor-confirm',{...change,emailCode:f.latestCode()},token);
 const challenge=await f.post('login',{email,password:initialPassword});
 const second=await f.post('login-email-confirm',{challenge:challenge.challenge,emailCode:f.latestCode()});
 assert.equal((await f.request('password-change',change,token)).body.code,'email_code_invalid');
 await f.post('password-change-start',change,token);
 const code=f.latestCode();
 assert.equal((await f.request('password-change',{...change,emailCode:code},second.token)).body.code,'email_code_invalid');
 await f.post('password-change',{...change,emailCode:code},token);
 for(const active of [token,second.token])assert.equal((await f.request('list',{},active)).status,401);
 assert.equal((await f.request('login',{email,password:initialPassword})).status,401);
 const fresh=await f.post('login',{email,password:nextPassword});
 const signed=await f.post('login-email-confirm',{challenge:fresh.challenge,emailCode:f.latestCode()});
 assert.equal(signed.security.emailFactor,true);
});

test('existing passwords and backups work without SMTP, including a password change',async t=>{
 const f=await fixture(t,false);
 const {email,token}=await f.register();
 const {security}=await f.post('security',{},token);
 assert.equal(security.mailConfigured,false);
 assert.equal((await f.request('email-verify-start',{},token)).body.code,'mail_unavailable');
 assert.equal((await f.request('password-reset-start',{email})).body.code,'mail_unavailable');
 const backup=await f.post('put',{title:'Account backup',backup:{version:1,messages:[],tasks:[]}},token);
 await f.post('password-change',{password:initialPassword,newPassword:nextPassword},token);
 assert.equal((await f.request('list',{},token)).status,401);
 const next=await f.post('login',{email,password:nextPassword});
 assert.equal((await f.post('list',{},next.token)).backups[0].id,backup.id);
});
