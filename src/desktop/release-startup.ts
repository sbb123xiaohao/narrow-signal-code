import fs from 'node:fs';
import path from 'node:path';
import { durableJson, syncDirectory } from '../server/durable.js';
import { restoreWorkspace, snapshotWorkspace, workspaceSchemas } from '../server/workspace-backups.js';
import type { WorkspaceBackup } from '../server/workspace-backups.js';
import { acquireWorkspace, recoverPendingWorkspaceMigration } from '../server/workspace-runtime.js';
import type { WorkspaceLease } from '../server/workspace-runtime.js';
import type { Receipt, ReleaseManager, Selection } from '../server/releases.js';

export interface DesktopTrial {
  lease:WorkspaceLease; version:string; ready():void;
}

interface Options {
  workspace:string; bundledVersion:string; bundledSchema:number; scheduled?:boolean; rollback?:boolean;
  launch(receipt?:Receipt,trial?:DesktopTrial):Promise<void>;
}

function pendingBackup(marker:string) {
  const stat=fs.lstatSync(marker,{throwIfNoEntry:false});
  if(!stat)return;
  if(!stat.isFile()||stat.size>16_384)throw Error('Invalid desktop recovery record: '+marker);
  const saved=JSON.parse(fs.readFileSync(marker,'utf8')) as WorkspaceBackup;
  if(saved?.format!==1||typeof saved.id!=='string'||typeof saved.dir!=='string'||!path.isAbsolute(saved.dir))
    throw Error('Invalid desktop recovery record: '+marker);
  return saved;
}

export async function startDesktopRelease(manager:ReleaseManager,options:Options) {
  const marker=path.join(manager.dir,'desktop-activation.json');
  const {workspace,bundledVersion,bundledSchema,scheduled,rollback,launch}=options;
  const clear=()=>{
    if(!fs.existsSync(marker))return;
    fs.unlinkSync(marker);
    syncDirectory(manager.dir);
  };
  const interrupted=manager.interrupted();
  const saved=pendingBackup(marker);
  if(interrupted){
    const backup=saved;
    if(backup){
      if(backup.id!==interrupted.id)throw Error('Desktop recovery record does not match the interrupted upgrade.');
      const lease=await acquireWorkspace(backup.dir,true);
      try {restoreWorkspace(backup);manager.reject();}
      finally {lease.close();}
    }else manager.reject(); // Startup could not have touched either database before the checkpoint.
  }else if(saved&&!manager.settled(saved.id)) {
    throw Error('Desktop upgrade outcome is missing. Workspace recovery is preserved in '+marker+'.');
  }
  clear(); // A release may have committed immediately before the application exited.
  await manager.validateInstalled();

  const stable=manager.installed();
  async function tryRelease(attempt:Selection) {
    let lease:WorkspaceLease|undefined, backup:WorkspaceBackup|undefined, committed=false;
    const target=attempt.receipt??undefined;
    const version=target?.version??bundledVersion;
    try{
      lease=await acquireWorkspace(workspace,true);
      recoverPendingWorkspaceMigration(lease);
      const schema=target?manager.schemaFor(target):bundledSchema;
      if(workspaceSchemas(lease.dir).some(value=>value!==null&&value>schema))
        throw Error('This release cannot read the current workspace database schema.');
      const saved=await snapshotWorkspace(lease.dir,attempt.id,stable?.version??bundledVersion,version);
      durableJson(marker,saved);
      backup=saved;
      const ready=()=>{
        if(committed)return;
        if(workspaceSchemas(saved.dir,true).some(value=>value!==schema))
          throw Error('The release did not open both databases with the expected schema.');
        manager.complete();
        committed=true;
        clear();
        lease!.downgrade();
      };
      await launch(target,{lease,version,ready});
      ready();
      // The launched runtime owns this lease until its server or scheduled run closes.
      return true;
    }catch(error){
      if(committed||backup&&manager.settled(backup.id)){
        lease?.close();
        throw error;
      }
      try{
        if(backup)restoreWorkspace(backup);
        manager.reject();
        clear();
      }finally{lease?.close();}
      return false;
    }
  }

  async function recover(){
    const previous=manager.previous();
    if(previous&&await tryRelease(manager.requestRecovery(previous)))return;
    if(await tryRelease(manager.requestRecovery()))return;
    throw Error('Could not start a compatible workspace release. Database backups are available in '+path.join(workspace,'database-backups')+'.');
  }
  if(manager.brokenActive()){await recover();return;}
  if(!scheduled){
    const status=manager.status();
    if(rollback?status.canRollback:status.staged){
      if(await tryRelease(manager.request(rollback?'rollback':'update')))return;
    }
  }
  try{
    if(stable&&workspaceSchemas(workspace).some(value=>value!==null&&value>manager.schemaFor(stable)))
      throw Error('The installed release cannot read this workspace database schema.');
    await launch(stable);
  }
  catch(error){
    if(!stable)throw error;
    await recover();
  }
}
