import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { recoverEditBatches } from './edit-batches.js';
import { Store } from './store.js';
import { restoreWorkspace, snapshotWorkspace, workspaceSchemas, type WorkspaceBackup } from './workspace-backups.js';
import { workspaceSchemaVersion } from './workspace-schema.js';
import { durableJson, syncDirectory } from './durable.js';

export interface WorkspaceLease {
  dir:string;
  exclusive:boolean;
  downgrade():void;
  close():void;
}

export function lockWorkspace(folder:string,exclusive=false):WorkspaceLease {
  fs.mkdirSync(folder,{recursive:true,mode:0o700});
  const dir=fs.realpathSync(folder);
  const file=path.join(dir,'.workspace-runtime.sqlite');
  const info=fs.lstatSync(file,{throwIfNoEntry:false});
  if(info&&!info.isFile())throw Error('Invalid workspace lease file.');
  const lock=new DatabaseSync(file);
  let closed=false;
  const enter=(write:boolean)=>{
    lock.exec(write?'BEGIN EXCLUSIVE':'BEGIN');
    lock.prepare('SELECT name FROM sqlite_schema LIMIT 1').get();
  };
  try{
    fs.chmodSync(file,0o600);
    lock.exec('PRAGMA busy_timeout=0');
    enter(exclusive);
  }catch(error){lock.close();throw error;}
  const lease:WorkspaceLease={dir,exclusive,
    downgrade(){
      if(!lease.exclusive)return;
      lock.exec('ROLLBACK');
      enter(false);
      lease.exclusive=false;
    },
    close(){
      if(closed)return;
      closed=true;
      lock.close();
    },
  };
  return lease;
}

function isBusyLock(error: unknown) {
  const code = (error as { errcode?: number }).errcode;
  return code !== undefined && [5, 6].includes(code & 255);
}

export async function acquireWorkspace(folder:string,exclusive=false) {
  const deadline=Date.now()+4_000;
  for(;;){
    try{return lockWorkspace(folder,exclusive);}
    catch(error){
      if(!isBusyLock(error)||Date.now()>=deadline)throw error;
      await delay(50);
    }
  }
}

async function acquireWorkspaceForOpen(folder: string) {
  try {
    return lockWorkspace(folder, true);
  } catch (error) {
    if (!isBusyLock(error)) throw error;
    return acquireWorkspace(folder);
  }
}

function readySchemas(dir:string) {
  const versions=workspaceSchemas(dir);
  if(versions.some(value=>value!==null&&value>workspaceSchemaVersion))
    throw Error('This workspace requires a newer Narrow Signal database schema.');
  return versions.every(value=>value===workspaceSchemaVersion);
}

const upgradeMarker = (dir:string) => path.join(dir,'.workspace-schema-upgrade.json');
function clearUpgradeMarker(dir:string) {
  fs.rmSync(upgradeMarker(dir),{force:true});
  syncDirectory(dir);
}

export function recoverPendingWorkspaceMigration(lease:WorkspaceLease) {
  const marker=upgradeMarker(lease.dir);
  const stat=fs.lstatSync(marker,{throwIfNoEntry:false});
  if(!stat)return;
  if(!lease.exclusive||!stat.isFile()||stat.size>16_384)throw Error('Invalid workspace migration checkpoint.');
  const saved=JSON.parse(fs.readFileSync(marker,'utf8')) as WorkspaceBackup;
  if(saved?.format!==1||saved.dir!==lease.dir||typeof saved.id!=='string'||!(/^[0-9a-f-]{36}$/i.test(saved.id)))
    throw Error('Invalid workspace migration backup.');
  restoreWorkspace(saved);
  clearUpgradeMarker(lease.dir);
}

export async function openWorkspace(folder:string,held?:WorkspaceLease) {
  let lease=held??await acquireWorkspaceForOpen(folder);
  let work:Store|undefined,daily:Store|undefined;
  let checkpoint:WorkspaceBackup|undefined;
  let closed=false;
  const closeStores=()=>{
    if(closed)return;
    closed=true;
    try{work?.db.close();}finally{daily?.db.close();}
  };
  const close=()=>{ try{closeStores();}finally{if(!held)lease.close();} };
  try{
    if(fs.realpathSync(folder)!==lease.dir)throw Error('Workspace lease refers to a different data directory.');
    const deadline=Date.now()+4_000;
    while(!lease.exclusive&&(fs.existsSync(upgradeMarker(lease.dir))||!readySchemas(lease.dir))){
      if(held)throw Error('A workspace migration needs an exclusive lease.');
      lease.close();
      try{lease=lockWorkspace(folder,true);}
      catch(error){
        if(!isBusyLock(error)||Date.now()>=deadline)throw error;
        await delay(50);
        lease=await acquireWorkspaceForOpen(folder);
      }
    }
    if(lease.exclusive)recoverPendingWorkspaceMigration(lease);
    readySchemas(lease.dir);
    if(!held&&workspaceSchemas(lease.dir).some(value=>value!==null&&value<workspaceSchemaVersion)){
      const saved=await snapshotWorkspace(lease.dir,randomUUID(),'workspace','schema-'+workspaceSchemaVersion);
      durableJson(upgradeMarker(lease.dir),saved);
      checkpoint=saved;
    }
    work=await Store.open(path.join(lease.dir,'workspace.sqlite'));
    daily=await Store.open(path.join(lease.dir,'daily.sqlite'));
    if (lease.exclusive) {
      // Running calls can only be orphaned when no other runtime holds a shared lease.
      work.recoverInterruptedPluginCalls();
      daily.recoverInterruptedPluginCalls();
    }
    recoverEditBatches(work);
    if(checkpoint){
      clearUpgradeMarker(lease.dir);
      checkpoint=undefined;
    }
    if(!held)lease.downgrade();
    return {dir:lease.dir,work,daily,close};
  }catch(error){
    try{
      closeStores();
      if(checkpoint){
        restoreWorkspace(checkpoint);
        clearUpgradeMarker(lease.dir);
      }
    }finally{if(!held)lease.close();}
    throw error;
  }
}
