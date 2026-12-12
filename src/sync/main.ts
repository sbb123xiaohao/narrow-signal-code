import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { DatabaseSync, backup } from 'node:sqlite';
import { serveSync } from './service.js';
import { smtpMailer } from './mail.js';
import { ReleaseManager, updateOptions } from '../server/releases.js';
import { updateControl } from '../server/update-control.js';
import { version } from '../shared/version.js';

const host=process.env.NUVORA_SYNC_HOST||'127.0.0.1';
const dir=path.resolve(process.env.NUVORA_SYNC_DATA||path.join(os.homedir(),'.nuvora-sync'));
const database=path.join(dir,'sync.sqlite');
const studioKey=(process.env.NUVORA_STUDIO_SERVICE_KEY_FILE
  ?fs.readFileSync(process.env.NUVORA_STUDIO_SERVICE_KEY_FILE,'utf8')
  :process.env.NUVORA_STUDIO_SERVICE_KEY??'').trim();
const manager=new ReleaseManager(updateOptions(path.join(dir,'updates'),version,'NUVORA_SYNC_UPDATE_'));
const recovery=path.join(manager.dir,'sync-before-release.sqlite');
await fsp.mkdir(dir,{recursive:true,mode:0o700});
const lock=new DatabaseSync(path.join(dir,'.sync-runtime.sqlite'));
try { lock.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE'); }
catch (error) { lock.close(); throw error; }

async function snapshot() {
  await fsp.mkdir(manager.dir,{mode:0o700,recursive:true});
  const tmp=recovery+'.part';
  const source=new DatabaseSync(database,{readOnly:true});
  try {
    await fsp.rm(tmp,{force:true});
    await backup(source,tmp);
    await fsp.chmod(tmp,0o600);
    await fsp.rename(tmp,recovery);
  } finally { source.close(); await fsp.rm(tmp,{force:true}); }
}

async function restore() {
  if (!fs.existsSync(recovery)) return;
  const tmp=database+'.restore';
  await fsp.copyFile(recovery,tmp);
  await fsp.chmod(tmp,0o600);
  await Promise.all(['-wal','-shm'].map(suffix=>fsp.rm(database+suffix,{force:true})));
  await fsp.rename(tmp,database);
}

if (manager.interrupted()) {
  await restore();
  manager.reject();
}
await manager.validateInstalled();
await fsp.rm(recovery,{force:true});
let port=Number(process.env.NUVORA_SYNC_PORT||4180);
let service:Awaited<ReturnType<typeof serveSync>>|undefined;
let changing:Promise<void>|undefined;
let closing=false;
const updater=updateControl(manager,rollback=>{
  if(changing||closing)return;
  try {
    const target=manager.request(rollback?'rollback':'update');
    changing=change(target).catch(error=>{
      console.error('Narrow Signal Sync update failed:',error instanceof Error ? error.message : 'startup failure');
    }).finally(()=>{changing=undefined;});
  } catch (error) {
    console.error('Narrow Signal Sync update could not start:',error instanceof Error ? error.message : 'startup failure');
  }
});
type Receipt=NonNullable<ReturnType<ReleaseManager['installed']>>;

async function launch(receipt?:Receipt) {
  const implementation=receipt ? (await import(pathToFileURL(path.join(manager.location(receipt),'dist/sync/service.js')).href)).serveSync as typeof serveSync : serveSync;
  const running=await implementation({dir,port,host,invite:process.env.NUVORA_SYNC_INVITE||'',admin:process.env.NUVORA_SYNC_ADMIN_TOKEN||'',
    mail:smtpMailer(process.env),updater,release:receipt?.version??version,studioKey});
  port=running.port;
  service=running;
  console.log('Narrow Signal Sync http://'+host+':'+port+' · '+(receipt?.version??version));
}

async function change(attempt:ReturnType<ReleaseManager['request']>) {
  const stable=manager.installed();
  try {
    await service?.close();
    service=undefined;
    await snapshot();
    await launch(attempt.receipt??undefined);
    manager.complete();
  } catch(error) {
    await service?.close().catch(()=>{});
    service=undefined;
    // The service has stopped serving requests. Restore the pre-upgrade database before reopening it.
    await restore();
    manager.reject();
    await launch(stable);
    throw error;
  } finally {
    if(service)await fsp.rm(recovery,{force:true});
  }
}

try {
  const damaged=manager.brokenActive();
  const target=damaged?manager.previous():manager.installed();
  await launch(target);
  if(damaged)manager.recoverActive(target);
}
catch (error) { lock.close(); throw error; }
const auto=setInterval(()=>void manager.automatic().catch(()=>{}),6*60*60_000);
auto.unref();
const initial=setTimeout(()=>void manager.automatic().catch(()=>{}),15_000);
initial.unref();
async function shutdown() {
  if (closing) return;
  closing=true;
  clearInterval(auto);
  clearTimeout(initial);
  try { await changing; await service?.close(); }
  finally { lock.close(); }
}
process.once('SIGINT',()=>void shutdown());process.once('SIGTERM',()=>void shutdown());
