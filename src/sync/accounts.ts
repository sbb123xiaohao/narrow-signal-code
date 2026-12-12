import {createHmac,randomBytes,randomInt,randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {nonempty,Problem,str} from '../shared/contracts.js';
import type {AccountSecurity} from '../shared/account-security.js';
import {hash,password,same,secret,verify} from './auth.js';
import {validId} from './live-messages.js';
import type {AccountMailer} from './mail.js';

type Account={id:string;email:string;pw:string;totp:string|null;pending:string|null;verified:number;factor:number};
type Fields=Record<string,unknown>;
type Purpose='verify'|'login'|'factor'|'reset'|'password'|'totp';
type Challenge={id:string;user:string;scope:string;digest:string;expires:number;attempts:number;sent:number;window:number;count:number};

export const publicAccountActions=new Set(['register','login','login-email-confirm','password-reset-start','password-reset']);
export const signedAccountActions=new Set(['security','email-verify-start','email-verify-confirm','email-factor-start','email-factor-confirm',
  'password-change-start','password-change','totp-start','totp-confirm']);
const accountView=`SELECT u.id,u.email,u.pw,u.totp,u.pending,coalesce(e.verified,0) AS verified,coalesce(e.factor,0) AS factor
  FROM users u LEFT JOIN account_email e ON e.user=u.id`;
const subjects:Record<Purpose,[string,string]>={
  verify:['邮箱验证码','Verify your email'],login:['登录验证码','Sign-in code'],factor:['更改邮件验证设置','Change email verification settings'],
  reset:['密码重置码','Password reset code'],password:['确认修改密码','Confirm a password change'],totp:['确认启用验证器','Confirm authenticator setup'],
};
const minute=60_000;
const sessionLife=7*24*60*minute;
const challengeLife=10*minute;
const dummySalt='ac0f2bed71186c0da15d26499112d71e';

function emailOf(input:unknown) {
  const email=nonempty(input,254).toLowerCase();
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw new Problem(400,'invalid_email');
  return email;
}

function newPassword(value:unknown) {
  const text=str(value,512);
  if(text.length<12)throw new Problem(400,'weak_password');
  return text;
}

export class Accounts {
  private readonly db:DatabaseSync;
  private readonly mail?:AccountMailer;
  private readonly key=randomBytes(32);
  private readonly budget=new Map<string,{end:number;count:number}>();
  private readonly recovery=new Set<Promise<void>>();
  private sending=0;

  constructor(db:DatabaseSync,mail?:AccountMailer){
    this.db=db;
    this.mail=mail;
    db.exec(`
      CREATE TABLE IF NOT EXISTS account_email (
        user TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        verified INTEGER NOT NULL, factor INTEGER NOT NULL DEFAULT 0 CHECK(factor IN (0,1))
      );
      CREATE TABLE IF NOT EXISTS account_challenges (
        user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, purpose TEXT NOT NULL,
        id TEXT NOT NULL UNIQUE, scope TEXT NOT NULL, digest TEXT NOT NULL, expires INTEGER NOT NULL,
        attempts INTEGER NOT NULL, sent INTEGER NOT NULL, window INTEGER NOT NULL, count INTEGER NOT NULL,
        PRIMARY KEY(user,purpose)
      );
    `);
  }

  async close(){await Promise.allSettled(this.recovery);}

  private tx<T>(work:()=>T){
    this.db.exec('BEGIN IMMEDIATE');
    try{const output=work();this.db.exec('COMMIT');return output;}
    catch(error){this.db.exec('ROLLBACK');throw error;}
  }

  private limit(key:string,max:number){
    const now=Date.now();
    let entry=this.budget.get(key);
    if(!entry||entry.end<=now){
      if(this.budget.size>=4096){
        for(const [id,value] of this.budget)if(value.end<=now)this.budget.delete(id);
        if(this.budget.size>=4096&&!entry)throw new Problem(429,'sync_limit');
      }
      entry={end:now+minute,count:0};this.budget.set(key,entry);
    }
    if(entry.count>=max)throw new Problem(429,'sync_limit');
    entry.count++;
  }

  private byEmail(email:string){return this.db.prepare(accountView+' WHERE u.email=?').get(email) as Account|undefined;}
  private byId(id:string){return this.db.prepare(accountView+' WHERE u.id=?').get(id) as Account|undefined;}

  signed(scope:string){
    const row=this.db.prepare(accountView+` JOIN tokens t ON t.user=u.id WHERE t.hash=? AND t.expires>?`).get(scope,Date.now());
    if(!row)throw new Problem(401,'sync_auth');
    return row as Account;
  }

  private current(user:Account,scope:string){
    const account=scope?this.signed(scope):this.byId(user.id);
    if(!account||account.id!==user.id||account.pw!==user.pw||account.totp!==user.totp||account.factor!==user.factor){
      throw new Problem(scope?409:401,scope?'changed':'sync_auth');
    }
    return account;
  }

  private security(user:Account):AccountSecurity {
    return {mailConfigured:Boolean(this.mail),emailVerified:Boolean(user.verified),emailFactor:Boolean(user.factor)};
  }

  private session(user:Account){
    const token=randomBytes(32).toString('base64url');
    this.db.prepare('DELETE FROM tokens WHERE expires<?').run(Date.now());
    this.db.prepare('INSERT INTO tokens VALUES(?,?,?)').run(hash(token),user.id,Date.now()+sessionLife);
    return {token,email:user.email,accountId:user.id,totp:Boolean(user.totp),security:this.security(user)};
  }

  private totp(user:Account,input:unknown,status=400){
    if(user.totp&&!verify(user.totp,input))throw new Problem(status,'otp_required');
  }

  private async reauthenticate(user:Account,scope:string,b:Fields){
    this.limit('proof:'+user.id,20);
    const actual=await password(str(b.password,512),user.pw.split(':')[0]);
    const current=this.current(user,scope);
    if(!same(actual,current.pw))throw new Problem(400,'password_current');
    this.totp(current,b.code);
    return current;
  }

  private challenge(user:string,purpose:Purpose){
    return this.db.prepare('SELECT * FROM account_challenges WHERE user=? AND purpose=?').get(user,purpose) as Challenge|undefined;
  }

  private digest(id:string,code:string){return createHmac('sha256',this.key).update(id+'\0'+code).digest('hex');}

  private requireMail(){
    if(!this.mail)throw new Problem(503,'mail_unavailable');
    return this.mail;
  }

  private async send(user:Account,purpose:Purpose,scope:string,locale:unknown,before?:()=>void){
    const mail=this.requireMail();
    if(this.sending>=8)throw new Problem(429,'mail_rate');
    const id=randomUUID(),now=Date.now();
    const code=purpose==='reset'?randomBytes(24).toString('base64url'):String(randomInt(100_000_000)).padStart(8,'0');
    this.tx(()=>{
      this.current(user,scope);
      const last=this.challenge(user.id,purpose);
      const window=last&&last.window+60*minute>now?last.window:now;
      const count=last&&window===last.window?last.count+1:1;
      if(count>8||last&&last.sent+30_000>now&&last.expires>now)throw new Problem(429,'mail_rate');
      this.db.prepare(`INSERT INTO account_challenges(user,purpose,id,scope,digest,expires,attempts,sent,window,count)
        VALUES(?,?,?,?,?,?,5,?,?,?) ON CONFLICT(user,purpose) DO UPDATE SET id=excluded.id,scope=excluded.scope,
        digest=excluded.digest,expires=excluded.expires,attempts=excluded.attempts,sent=excluded.sent,window=excluded.window,count=excluded.count`)
        .run(user.id,purpose,id,scope,this.digest(id,code),now+challengeLife,now,window,count);
      before?.();
    });
    const chinese=typeof locale==='string'&&locale.startsWith('zh');
    const subject=subjects[purpose][chinese?0:1];
    const text=chinese?`${subject}\n\n${code}\n\n此码十分钟内有效，仅可使用一次。如果这不是你的操作，可以忽略这封邮件。`:
      `${subject}\n\n${code}\n\nThis code is valid for 10 minutes and can be used once. If you did not request it, you can ignore this email.`;
    this.sending++;
    try{await mail({to:user.email,subject:'Narrow Signal · '+subject,text});}
    catch{
      this.db.prepare("UPDATE account_challenges SET expires=0,attempts=0,digest='' WHERE id=?").run(id);
      throw new Problem(502,'mail_delivery');
    }finally{this.sending--;}
    return id;
  }

  private complete<T>(user:Account,purpose:Purpose,scope:string,input:unknown,accept:(account:Account)=>T,id?:string,totp?:unknown):T {
    const result=this.tx(()=>{
      const row=this.challenge(user.id,purpose);
      if(!row||row.scope!==scope||(id&&row.id!==id)||row.expires<=Date.now()||!row.attempts)return;
      const current=this.current(user,scope);
      const code=typeof input==='string'&&input.length<=64?input.trim():'';
      const correct=same(row.digest,this.digest(row.id,code))&&(purpose!=='reset'||!current.totp||verify(current.totp,totp));
      if(!correct){
        this.db.prepare('UPDATE account_challenges SET attempts=attempts-1 WHERE id=?').run(row.id);
        return;
      }
      this.db.prepare("UPDATE account_challenges SET expires=0,attempts=0,digest='' WHERE id=?").run(row.id);
      return {value:accept(current)};
    });
    if(!result)throw new Problem(400,purpose==='reset'?'reset_code_invalid':'email_code_invalid');
    return result.value;
  }

  private revoke(user:string,keep=''){
    this.db.prepare('DELETE FROM tokens WHERE user=? AND hash<>?').run(user,keep);
    this.db.prepare("UPDATE account_challenges SET expires=0,attempts=0,digest='' WHERE user=?").run(user);
  }

  private recoveryMail(email:string,locale:unknown){
    this.requireMail();
    if(this.recovery.size>=16)return;
    const job=new Promise<void>(resolve=>setImmediate(resolve)).then(async()=>{
      const user=this.byEmail(email);
      if(user?.verified)await this.send(user,'reset','',locale);
    }).catch(()=>{});
    this.recovery.add(job);
    void job.then(()=>this.recovery.delete(job));
  }

  async publicAction(action:string,b:Fields,ip:string,invite:string){
    this.limit('public:'+ip,20);
    if(action==='login-email-confirm'){
      if(!validId(b.challenge))throw new Problem(400,'email_code_invalid');
      const row=this.db.prepare("SELECT user FROM account_challenges WHERE id=? AND purpose='login'").get(b.challenge);
      const user=row&&this.byId(String(row.user));
      if(!user?.factor)throw new Problem(400,'email_code_invalid');
      return this.complete(user,'login','',b.emailCode,current=>this.session(current),b.challenge);
    }
    const email=emailOf(b.email);
    if(action==='password-reset-start'){
      this.recoveryMail(email,b.locale);
      return {ok:true};
    }
    if(action==='password-reset'){
      const next=newPassword(b.newPassword);
      const user=this.byEmail(email);
      const digest=await password(next);
      if(!user?.verified)throw new Problem(400,'reset_code_invalid');
      return this.complete(user,'reset','',b.resetCode,current=>this.setPassword(current,digest),undefined,b.code);
    }
    if(action==='register'){
      if(!invite||!same(str(b.invite??'',512),invite))throw new Problem(403,'invite_required');
      const pw=await password(newPassword(b.password)),id=randomUUID(),now=Date.now();
      return this.tx(()=>{
        const inserted=this.db.prepare('INSERT OR IGNORE INTO users(id,email,pw,created) VALUES(?,?,?,?)').run(id,email,pw,now);
        if(!inserted.changes)throw new Problem(409,'email_exists');
        return this.session({id,email,pw,totp:null,pending:null,verified:0,factor:0});
      });
    }
    if(action!=='login')throw new Problem(404,'missing');
    const user=this.byEmail(email);
    const actual=await password(str(b.password,512),user?.pw.split(':')[0]??dummySalt);
    if(!user||!same(actual,user.pw))throw new Problem(401,'sync_auth');
    const current=this.current(user,'');
    this.totp(current,b.code,401);
    if(current.factor){
      const challenge=await this.send(current,'login','',b.locale);
      return {step:'email',challenge,email,codeLength:8};
    }
    return this.tx(()=>this.session(this.current(current,'')));
  }

  private setPassword(current:Account,digest:string){
    this.db.prepare('UPDATE users SET pw=?,pending=NULL WHERE id=?').run(digest,current.id);
    this.revoke(current.id);
    return {ok:true};
  }

  async signedAction(action:string,b:Fields,user:Account,scope:string){
    if(action==='security')return {totp:Boolean(user.totp),security:this.security(user)};
    if(action==='email-verify-start'){
      if(user.verified)throw new Problem(409,'changed');
      await this.send(user,'verify',scope,b.locale);
      return {ok:true};
    }
    if(action==='email-verify-confirm'){
      if(user.verified)throw new Problem(409,'changed');
      return this.complete(user,'verify',scope,b.emailCode,current=>{
        this.db.prepare('INSERT INTO account_email(user,verified) VALUES(?,?)').run(current.id,Date.now());
        return {security:{...this.security(current),emailVerified:true}};
      });
    }
    if(action==='totp-start'){
      if(user.totp)throw new Problem(409,'changed');
      const seed=secret();
      const begin=()=>this.db.prepare('UPDATE users SET pending=? WHERE id=?').run(seed,user.id);
      if(user.factor)await this.send(user,'totp',scope,b.locale,begin);
      else this.tx(()=>{this.current(user,scope);begin();});
      return {secret:seed};
    }
    if(action==='totp-confirm'){
      this.limit('totp:'+user.id,20);
      const finish=(current:Account)=>{
        if(current.totp||!current.pending||!verify(current.pending,b.code))throw new Problem(400,'otp_required');
        this.db.prepare('UPDATE users SET totp=pending,pending=NULL WHERE id=?').run(current.id);
        this.revoke(current.id,scope);
        return {ok:true};
      };
      return user.factor?this.complete(user,'totp',scope,b.emailCode,finish):this.tx(()=>finish(this.current(user,scope)));
    }
    const current=await this.reauthenticate(user,scope,b);
    if(action==='email-factor-start'||action==='email-factor-confirm'){
      if(!current.verified)throw new Problem(409,'email_verification_required');
      if(action==='email-factor-start'){
        await this.send(current,'factor',scope,b.locale);
        return {ok:true};
      }
      return this.complete(current,'factor',scope,b.emailCode,account=>{
        this.db.prepare('UPDATE account_email SET factor=? WHERE user=?').run(Number(!account.factor),account.id);
        this.db.prepare('UPDATE users SET pending=NULL WHERE id=?').run(account.id);
        this.revoke(account.id,scope);
        return {security:{...this.security(account),emailFactor:!account.factor}};
      });
    }
    if(action==='password-change-start'){
      if(!current.factor)throw new Problem(409,'changed');
      await this.send(current,'password',scope,b.locale);
      return {ok:true};
    }
    if(action==='password-change'){
      const digest=await password(newPassword(b.newPassword));
      return current.factor?this.complete(current,'password',scope,b.emailCode,account=>this.setPassword(account,digest)):
        this.tx(()=>this.setPassword(this.current(current,scope),digest));
    }
    throw new Problem(404,'missing');
  }
}
