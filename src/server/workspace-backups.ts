import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { durableJson, fileDigest, syncDirectory, syncFile } from './durable.js';
import { verifyDatabase, workspaceSchema } from './workspace-schema.js';

export const workspaceDatabases=['workspace.sqlite','daily.sqlite'] as const;
type CoreFile=(typeof workspaceDatabases)[number];
type BackupEntry={schema:number;size:number;sha256:string};
export interface WorkspaceBackup {
  format:1; id:string; dir:string; from:string; to:string; created:number;
  databases:Record<CoreFile,BackupEntry|null>;
}

function regular(file:string) {
  const info=fs.lstatSync(file,{throwIfNoEntry:false});
  if(info&&!info.isFile())throw Error('Workspace database must be a regular file: '+file);
  return Boolean(info);
}

function inspect(file:string, verify=false) {
  if(!regular(file))return null;
  const db=new DatabaseSync(file,{readOnly:true});
  try{
    if(verify)verifyDatabase(db);
    return workspaceSchema(db);
  }finally{db.close();}
}

export function workspaceSchemas(dir:string, verify=false) {
  return workspaceDatabases.map(name=>inspect(path.join(dir,name),verify));
}

export async function snapshotDatabase(source:DatabaseSync, file:string, schema:number):Promise<BackupEntry> {
  const folder=path.dirname(file);
  fs.mkdirSync(folder,{recursive:true,mode:0o700});
  const temp=file+'.'+randomUUID()+'.part';
  try{
    // The SQLite backup API copies the page image, retaining rowids and committed WAL data.
    await backup(source,temp);
    fs.chmodSync(temp,0o600);
    const copied=new DatabaseSync(temp);
    try{
      copied.exec('PRAGMA synchronous=FULL;');
      if(copied.prepare('PRAGMA journal_mode=DELETE').get()?.journal_mode!=='delete')
        throw Error('Workspace backup could not be saved as a standalone database.');
      verifyDatabase(copied);
      if(workspaceSchema(copied)!==schema)throw Error('Backup schema did not match its source.');
    }finally{copied.close();}
    const digest=fileDigest(temp);
    syncFile(temp);
    fs.renameSync(temp,file);
    syncDirectory(folder);
    return {schema,...digest};
  }finally{
    for(const suffix of ['','-wal','-shm','-journal'])fs.rmSync(temp+suffix,{force:true});
  }
}

function backupFolder(backup:WorkspaceBackup) {
  if(!/^[a-f0-9-]{36}$/i.test(backup.id))throw Error('Invalid workspace backup identifier.');
  return path.join(backup.dir,'database-backups','releases',backup.id);
}

function savedDatabase(folder:string,name:CoreFile,schema:number) {
  return path.join(folder,name.replace(/\.sqlite$/,'')+'-v'+schema+'.sqlite');
}

export async function snapshotWorkspace(dir:string,id:string,from:string,to:string) {
  const backup:WorkspaceBackup={format:1,id,dir:fs.realpathSync(dir),from,to,created:Date.now(),
    databases:{'workspace.sqlite':null,'daily.sqlite':null}};
  const folder=backupFolder(backup);
  fs.mkdirSync(folder,{mode:0o700,recursive:true});
  for(const name of workspaceDatabases){
    const file=path.join(dir,name);
    if(!regular(file))continue;
    const source=new DatabaseSync(file,{readOnly:true});
    try{
      const schema=workspaceSchema(source);
      backup.databases[name]=await snapshotDatabase(source,savedDatabase(folder,name,schema),schema);
    }finally{source.close();}
  }
  durableJson(path.join(folder,'backup.json'),backup);
  return backup;
}

export function restoreWorkspace(backup:WorkspaceBackup) {
  if(backup.format!==1||!path.isAbsolute(backup.dir)||fs.realpathSync(backup.dir)!==backup.dir)
    throw Error('Invalid workspace backup location.');
  const folder=backupFolder(backup);
  // Verify both snapshots before modifying either destination.
  for(const name of workspaceDatabases){
    const entry=backup.databases[name];
    if(entry===null)continue;
    if(!entry||!Number.isSafeInteger(entry.schema)||entry.schema<0)throw Error('Invalid backup schema.');
    const source=savedDatabase(folder,name,entry.schema);
    const actual=fileDigest(source);
    if(actual.sha256!==entry.sha256||actual.size!==entry.size||inspect(source,true)!==entry.schema)
      throw Error('Workspace backup is incomplete or damaged: '+source);
  }
  for(const name of workspaceDatabases){
    const target=path.join(backup.dir,name);
    regular(target);
    const entry=backup.databases[name];
    const temp=target+'.'+backup.id+'.restore';
    try{
      if(entry){
        fs.rmSync(temp,{force:true});
        fs.copyFileSync(savedDatabase(folder,name,entry.schema),temp,fs.constants.COPYFILE_EXCL);
        fs.chmodSync(temp,0o600);
        syncFile(temp);
      }
      // The caller holds the exclusive workspace lease throughout replacement of both files.
      for(const suffix of ['-wal','-shm','-journal']){
        regular(target+suffix);
        fs.rmSync(target+suffix,{force:true});
      }
      if(entry)fs.renameSync(temp,target);
      else fs.rmSync(target,{force:true});
      syncDirectory(backup.dir);
    }finally{fs.rmSync(temp,{force:true});}
  }
}
