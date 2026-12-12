import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Problem } from '../shared/contracts.js';
import type { Edit } from '../shared/contracts.js';
import { checkedPath, checkEdit, readSource, renameName, writeEdit } from './files.js';
import { syncDirectory } from './durable.js';
import type { Store } from './store.js';

type Change={path:string;before:string|null;after:string|null;mode?:number;desiredMode?:number;exactName?:boolean};
type Intent={rootId:string;files:Change[];directories:string[]};
type Batch={project:string;id:string;root:string;payload:string};

function rootIdentity(root:string) {
  const stat=fs.lstatSync(root,{bigint:true});
  if(!stat.isDirectory()||fs.realpathSync(root)!==root)throw Error('Workspace folder changed.');
  return stat.dev+':'+stat.ino;
}

function tempName(id:string,index:number,restoring=false) {
  return '.nuvora-'+id+'-'+index+(restoring?'-restore':'')+'.tmp';
}

export function prepareEditBatch(store:Store,project:string,root:string,edits:Edit[],undo:boolean,exact=new Set<string>()) {
  const directories = new Set<string>();
  const files:Change[]=[];
  const renames = new Map<string, number>();
  for(const edit of edits){
    const exactName=exact.has(edit.path);
    const before=checkEdit(root,edit,undo,exactName), after=undo?edit.before:edit.after;
    if(before===after)continue;
    const full=checkedPath(root,edit.path);
    const mode=before===null||process.platform==='win32'?undefined:fs.statSync(full).mode&0o777;
    const desiredMode=process.platform==='win32'?undefined:mode??(undo?edit.before_mode:edit.after_mode)??undefined;
    if (mode!==undefined) {
      if (!undo) edit.before_mode=mode;
      if (exactName&&after===null) renames.set(renameName(edit.path),mode);
    }
    files.push({path:edit.path,before,after,mode,desiredMode,exactName});
    if(after!==null){
      let parent=path.posix.dirname(edit.path);
      while(parent!=='.'&&!fs.existsSync(checkedPath(root,parent))){
        directories.add(parent);
        parent=path.posix.dirname(parent);
      }
    }
  }
  if (exact.size) {
    for (const change of files) {
      if (change.exactName && change.after!==null) {
        const sourceMode=renames.get(renameName(change.path));
        change.desiredMode=undo?change.desiredMode??sourceMode:sourceMode??change.desiredMode;
      }
    }
    // Case-insensitive volumes require removing the previous spelling first.
    files.sort((a,b)=>Number(Boolean(b.exactName&&b.after===null))-Number(Boolean(a.exactName&&a.after===null)));
  }
  if (!undo) for (const change of files) {
    if (change.desiredMode!==undefined && change.after!==null) {
      const edit=edits.find(item=>item.path===change.path)!;
      edit.after_mode=change.desiredMode;
    }
  }
  if(!files.length)return;
  const id=randomUUID(),rootId=rootIdentity(root);
  const intent:Intent={rootId,files,directories:[...directories].sort((a,b)=>b.length-a.length)};
  store.db.prepare('INSERT INTO edit_batches(project,id,payload) VALUES(?,?,?)').run(project,id,JSON.stringify(intent));
  return {id,...intent};
}

export function writeEditBatch(store:Store,root:string,intent:NonNullable<ReturnType<typeof prepareEditBatch>>) {
  // Holding the SQLite write lock prevents another instance from recovering this live batch.
  if(!store.db.prepare('SELECT id FROM edit_batches WHERE id=?').get(intent.id)||rootIdentity(root)!==intent.rootId)
    throw new Problem(409,'changed');
  for(const [index,change] of intent.files.entries()){
    try {
      if(readSource(root,change.path,true,change.exactName)!==change.before)throw new Problem(409,'file_changed',change.path);
      writeEdit(root,change,false,{mode:change.desiredMode,temp:tempName(intent.id,index),exactName:change.exactName});
    }catch(error){
      if(error instanceof Problem)throw error;
      throw new Problem(409,'edit_write_failed',change.path);
    }
  }
  for(const change of intent.files) {
    if(readSource(root,change.path,true,change.exactName)!==change.after)throw new Problem(409,'file_changed',change.path);
  }
  // The caller commits this deletion together with every review status change.
  store.db.prepare('DELETE FROM edit_batches WHERE id=?').run(intent.id);
}

function clearTemps(root:string,change:Change,id:string,index:number) {
  const parent=path.dirname(checkedPath(root,change.path));
  for(const restoring of [false,true]){
    const temp=path.join(parent,tempName(id,index,restoring));
    const info=fs.lstatSync(temp,{throwIfNoEntry:false});
    if(!info)continue;
    if(!info.isFile())throw Error('Unrecognized staging file.');
    fs.unlinkSync(temp);
    syncDirectory(parent);
  }
}

function recover(store:Store,row:Batch) {
  const {root,id,project}=row;
  const intent=JSON.parse(row.payload) as Intent;
  const conflicts:string[]=[];
  let sameRoot=false;
  try{sameRoot=rootIdentity(root)===intent.rootId;}catch{/* Keep the record for the original volume. */}
  if(!sameRoot)conflicts.push(...intent.files.map(change=>change.path));
  else {
    for(let index=intent.files.length-1;index>=0;index--){
      const change=intent.files[index];
      try{
        clearTemps(root,change,id,index);
        const current=readSource(root,change.path,true,change.exactName);
        if(current===change.before)continue;
        if(current!==change.after)throw Error('File was changed outside the batch.');
        writeEdit(root,change,true,{mode:change.mode,temp:tempName(id,index,true),exactName:change.exactName});
      }catch{conflicts.push(change.path);}
    }
    for(const dir of intent.directories) {
      try{
        const full=checkedPath(root,dir);
        fs.rmdirSync(full);
        syncDirectory(path.dirname(full));
      }catch{/* Directories containing other files are left in place. */}
    }
  }
  if(conflicts.length)store.db.prepare('UPDATE edit_batches SET conflicts=? WHERE project=?').run(JSON.stringify(conflicts),project);
  else store.db.prepare('DELETE FROM edit_batches WHERE id=?').run(id);
  return conflicts;
}

export function recoverEditBatches(store:Store,project?:string,id?:string) {
  return store.tx(()=>{
    const find=store.db.prepare(
      'SELECT b.project,b.id,p.root,b.payload FROM edit_batches b JOIN projects p ON p.id=b.project'+
      (project?' WHERE b.project=?':''));
    const rows=(project?find.all(project):find.all()) as unknown as Batch[];
    return rows.filter(row=>!id||row.id===id).flatMap(row=>recover(store,row));
  });
}

export function ensureEditRecovery(store:Store,project:string) {
  const conflicts=recoverEditBatches(store,project);
  if(conflicts.length)throw new Problem(409,'edit_rollback',conflicts.join(', '));
}

export function editRecoveryConflicts(store:Store,project:string):string[] {
  const row=store.db.prepare('SELECT conflicts FROM edit_batches WHERE project=?').get(project);
  return row?JSON.parse(String(row.conflicts)):[];
}
