import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {Problem,nonempty,requiredText} from '../shared/contracts.js';
import {readSyncBackup} from '../shared/sync-backup.js';
import {readBody,json,failure} from '../server/net.js';
import {hash,same} from './auth.js';
import {initializeLiveSync,liveRequest} from './live.js';
import {Accounts,publicAccountActions,signedAccountActions} from './accounts.js';
import type {AccountMailer} from './mail.js';
import {adminBilling,billingTransaction,initializeBilling,subscription} from './billing.js';
import {version} from '../shared/version.js';
import type {UpdateControl} from '../server/update-control.js';
import { channelHandlers } from './channels.js';
import { stripeBilling } from './stripe.js';
import { mobileMessaging } from './mobile.js';
import { dailyEngine } from './daily-engine.js';
import { channelReplies } from './channel-replies.js';
import { initializeStudioAccounts, studioAccount, studioActions } from './studio-account.js';
export interface SyncOptions{dir:string;port:number;host:string;invite:string;admin:string;mail?:AccountMailer;updater?:UpdateControl;release?:string;
  studioKey?:string;integrationEnv?:NodeJS.ProcessEnv;stripeFetch?:typeof fetch;channelFetch?:typeof fetch}

const staticAssets:Record<string,[string,string]>={
  '/select-menu.css':['select-menu.css','text/css; charset=utf-8'],
  '/mobile/':['mobile/index.html','text/html; charset=utf-8'], '/mobile/app.js':['mobile/app.js','text/javascript; charset=utf-8'],
  '/mobile/style.css':['mobile/style.css','text/css; charset=utf-8'], '/mobile/manifest.webmanifest':['mobile/manifest.webmanifest','application/manifest+json'],
  '/mobile/sw.js':['mobile/sw.js','text/javascript; charset=utf-8'], '/mobile/icon.png':['icon.png','image/png'],
};
export async function serveSync(o:SyncOptions){
  fs.mkdirSync(o.dir,{recursive:true,mode:0o700});
  const file=path.join(o.dir,'sync.sqlite');const db=new DatabaseSync(file);
  let channels:ReturnType<typeof channelHandlers>, stripe:ReturnType<typeof stripeBilling>, mobile:ReturnType<typeof mobileMessaging>;
  let replies:ReturnType<typeof channelReplies>;
  try {
    fs.chmodSync(file,0o600);
    db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=4000;
  CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,email TEXT UNIQUE NOT NULL,pw TEXT,totp TEXT,pending TEXT,created INTEGER);
  CREATE TABLE IF NOT EXISTS tokens(hash TEXT PRIMARY KEY,user TEXT REFERENCES users(id),expires INTEGER);
  CREATE TABLE IF NOT EXISTS backups(id TEXT PRIMARY KEY,user TEXT REFERENCES users(id),title TEXT,data TEXT,created INTEGER);
  CREATE INDEX IF NOT EXISTS backups_user ON backups(user,created);`);
    initializeLiveSync(db);
    initializeStudioAccounts(db);
    initializeBilling(db);
    const env=o.integrationEnv??process.env;
    const daily=dailyEngine(db,env);
    replies=channelReplies(db,daily);
    channels=channelHandlers(db,env,replies,o.channelFetch);stripe=stripeBilling(db,env,o.stripeFetch);mobile=mobileMessaging(db,daily);
  } catch (error) { db.close(); throw error; }
  const accounts=new Accounts(db,o.mail);
  const server=http.createServer(async(req,res)=>{
    try{
      res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('X-Frame-Options','DENY');res.setHeader('Referrer-Policy','no-referrer');
      const url=new URL(req.url??'/', 'http://localhost'), route=url.pathname;
      if(req.method==='GET'&&route==='/health'){
        db.prepare('SELECT 1').get();
        return json(res,{ok:true,version:o.release??version});
      }
      const hook=channels.get(route);
      if(hook){await hook(req,res,url);return;}
      if(route==='/hooks/stripe'&&stripe){await stripe.webhook(req,res);return;}
      if(req.method==='GET'&&route==='/mobile'){res.writeHead(308,{Location:'/mobile/'}).end();return;}
      if(req.method==='GET'&&Object.hasOwn(staticAssets,route)){
        const [file,type]=staticAssets[route];
        res.setHeader('Content-Security-Policy',"default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'");
        res.writeHead(200,{'Content-Type':type,'Cache-Control':'no-cache'}).end(fs.readFileSync(new URL('../public/'+file,import.meta.url)));return;
      }
      if(req.method==='GET' && (route==='/'||route==='/admin'||route==='/admin.js')){
        if(route==='/admin.js'){res.writeHead(200,{'Content-Type':'text/javascript'});res.end(fs.readFileSync(new URL('../public/admin.js',import.meta.url)));return;}
        res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'");
        res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});res.end(fs.readFileSync(new URL('../public/admin.html',import.meta.url)));return;
      }
      if(req.method!=='POST'||req.headers['x-nuvora-sync']!=='1') throw new Problem(403,'sync_auth');
      const action=route.startsWith('/v1/')?route.slice(4):'';
      const publicAccount=publicAccountActions.has(action), signedAccount=signedAccountActions.has(action);
      const adminRoute=action==='admin'||action.startsWith('admin/');
      const token=String(req.headers.authorization??'').replace(/^Bearer /,'');
      const studioUser=req.headers['x-nuvora-studio-user'];
      if(studioUser!==undefined&&(!studioActions.has(action)||typeof studioUser!=='string'||!o.studioKey||o.studioKey.length<32||!same(token,o.studioKey)))
        throw new Problem(403,'sync_auth');
      if(adminRoute&&(o.admin.length<32||!same(token,o.admin)))throw new Problem(403,'sync_auth');
      const limit=publicAccount||signedAccount||adminRoute||action.startsWith('payments/')?16_384:action==='mobile/send'?64_000:3_500_000;
      const b=await readBody(req,limit);
      if(action==='admin/update'){
        if(!b.action)return json(res,o.updater?.status()??null);
        if(!o.updater)throw new Problem(409,'update_configuration');
        return json(res,await o.updater.action(b.action,run=>res.once('finish',run)),b.action==='restart'||b.action==='rollback'?202:200);
      }
      if(action.startsWith('admin/billing/'))return json(res,adminBilling(db,action.slice('admin/billing/'.length),b));
      if(action==='admin/channels')return json(res,replies.stats());
      if(route==='/v1/admin'){
        const count=(q:string)=>db.prepare(q).get()?.n??0;
        return json(res,{version:o.release??version,users:count('SELECT count(*) AS n FROM users'),backups:count('SELECT count(*) AS n FROM backups'),bytes:count('SELECT coalesce(sum(length(cast(data as blob))),0) AS n FROM backups'),activeTokens:db.prepare('SELECT count(*) AS n FROM tokens WHERE expires>?').get(Date.now())?.n});
      }
      if(publicAccount)return json(res,await accounts.publicAction(action,b,req.socket.remoteAddress??'unknown',o.invite));
      const scope=hash(token);
      if(signedAccount)return json(res,await accounts.signedAction(action,b,accounts.signed(scope),scope));
      const user=studioUser===undefined?accounts.signed(scope):studioAccount(db,studioUser);
      if(route==='/v1/subscription')return json(res,subscription(db,String(user.id)));
      if(action.startsWith('payments/')){
        if(!stripe)throw new Problem(404,'missing');
        return json(res,await stripe.userAction(action.slice('payments/'.length),{id:String(user.id),email:String(user.email)},b));
      }
      if(action==='mobile/send')return json(res,await mobile(String(user.id),b));
      if(route.startsWith('/v1/live/'))return json(res,liveRequest(db,route.slice('/v1/live/'.length),String(user.id),b));
      if(route==='/v1/logout'){db.prepare('DELETE FROM tokens WHERE hash=?').run(scope);return json(res,{ok:true});}
      if(route==='/v1/list'){return json(res,{backups:db.prepare("SELECT id,title,created,COALESCE(json_extract(data,'$.core'),'work') AS core FROM backups WHERE user=? ORDER BY created DESC").all(user.id)});}
      if(route==='/v1/get'){
        const row=db.prepare('SELECT data,title FROM backups WHERE user=? AND id=?').get(user.id,nonempty(b.id,80));
        if(!row)throw new Problem(404,'missing');
        const backup=JSON.parse(String(row.data));
        if(backup && typeof backup==='object' && backup.title==null)backup.title=row.title;
        return json(res,{backup});
      }
      if(route==='/v1/put'){
        const title=requiredText(b.title,150);
        readSyncBackup(b.backup,title);
        const body=JSON.stringify(b.backup);
        const id=billingTransaction(db,()=>{
          const {backupLimit}=subscription(db,String(user.id));
          if(Number(db.prepare('SELECT count(*) AS n FROM backups WHERE user=?').get(user.id)?.n)>=backupLimit)throw new Problem(409,'backup_full');
          const id=randomUUID();
          db.prepare('INSERT INTO backups VALUES(?,?,?,?,?)').run(id,user.id,title,body,Date.now());
          return id;
        });
        return json(res,{id});
      }
      if(route==='/v1/remove'){db.prepare('DELETE FROM backups WHERE user=? AND id=?').run(user.id,nonempty(b.id,80));return json(res,{ok:true});}
      throw new Problem(404,'missing');
    }catch(e){const err=failure(e);if(!res.destroyed)json(res,err,err.status);}
  });
  await new Promise<void>((r,j)=>{server.once('error',j);server.listen(o.port,o.host,()=>{server.off('error',j);r();});}).catch(e=>{db.close();throw e;});
  replies.start();
  return {port:(server.address() as {port:number}).port,close:async()=>{
    const stopping=replies.close();
    await new Promise<void>(r=>{server.close(()=>r());server.closeIdleConnections();});
    try{await stopping;await accounts.close();}finally{db.close();}
  }};
}
