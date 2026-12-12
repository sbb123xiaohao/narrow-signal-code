import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { startServer } from '../dist/server/http.js';
import { reviewEdits } from '../dist/server/edits.js';
import { lockWorkspace, openWorkspace } from '../dist/server/workspace-runtime.js';
import { workspaceDatabases, workspaceSchemas } from '../dist/server/workspace-backups.js';
import { workspaceSchemaVersion } from '../dist/server/workspace-schema.js';
import { ReleaseManager } from '../dist/server/releases.js';
import { startDesktopRelease } from '../dist/desktop/release-startup.js';
import { sampleZip } from './document-samples.mjs';

const work='workspace.sqlite', daily='daily.sqlite';
const schema=workspaceSchemaVersion;
const modules=fileURLToPath(new URL('../dist/',import.meta.url));
const fsText=(file)=>fs.readFileSync(file,'utf8');

function scratch(t){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'nuvora-recovery-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  return directory;
}

function database(dir,name,run,readOnly=false){
  const db=new DatabaseSync(path.join(dir,name),{readOnly});
  try{return run(db);}finally{db.close();}
}

async function child(code,args,expectedSignal){
  // On Windows a process killed by itself exits with code 1 and no POSIX
  // signal. Require the exact crash marker as well, so a JS exception fails.
  if (expectedSignal) code = [
    "import {writeSync as markCrash} from 'node:fs';",
    "function killFixture(){markCrash(2,'fixture:SIGKILL');process.kill(process.pid,'SIGKILL');}",
    code,
  ].join('\n');
  const processChild=spawn(process.execPath,['--input-type=module','-e',code,...args],{stdio:['ignore','ignore','pipe']});
  let errors='';
  processChild.stderr.on('data',bytes=>{errors+=bytes;});
  const [exit,signal]=await once(processChild,'exit');
  if(expectedSignal && process.platform==='win32'){
    assert.equal(exit,1,errors);
    assert.equal(signal,null,errors);
    assert.ok(errors.endsWith('fixture:'+expectedSignal),errors);
  } else if(expectedSignal)assert.equal(signal,expectedSignal,errors);
  else assert.equal(exit,0,errors);
}

async function editFixture(t){
  const dir=scratch(t),requested=path.join(dir,'project');
  fs.mkdirSync(requested);
  fs.writeFileSync(path.join(requested,'existing.txt'),'Original\n');
  const runtime=await openWorkspace(dir);
  try{
    const project=runtime.work.openProject(requested);
    // Review matches the registered root exactly. Registering resolves a short
    // temporary path to its canonical spelling.
    const root=project.root;
    const id=runtime.work.sessions(project.id)[0].id;
    const message=randomUUID(),edits=[randomUUID(),randomUUID()];
    runtime.work.db.prepare("INSERT INTO messages(id,session,role,text,created) VALUES(?,?,'assistant','Draft',?)")
      .run(message,id,Date.now());
    const insert=runtime.work.db.prepare("INSERT INTO edits(id,session,path,before,after,status,message) VALUES(?,?,?,?,?,'pending',?)");
    insert.run(edits[0],id,'existing.txt','Original\n','Proposed\n',message);
    insert.run(edits[1],id,'notes/new.txt',null,'New proposal\n',message);
    return {
      dir,root,project,id,edits,message,existing:path.join(root,'existing.txt'),created:path.join(root,'notes/new.txt'),
      statuses:()=>database(dir,work,db=>db.prepare('SELECT status FROM edits ORDER BY rowid').all().map(row=>row.status),true),
      payload:action=>({session:id,id:message,edits,action}),
    };
  }finally{runtime.close();}
}

test('only an exclusive workspace open recovers tool calls left running', async t => {
  const dir = scratch(t);
  const root = path.join(dir, 'project');
  fs.mkdirSync(root);
  const runtime = await openWorkspace(dir);
  try {
    const project = runtime.work.openProject(root);
    const session = runtime.work.sessions(project.id)[0].id;
    const message = randomUUID();
    runtime.work.db.prepare("INSERT INTO messages(id,session,role,text,created) VALUES(?,?,'assistant','Fixture',?)")
      .run(message, session, Date.now());
    const start = runtime.work.db.prepare(`INSERT INTO plugin_calls
      (id,session,message,plugin,name,tool,mode,args,files,revision,gateway_revision,status)
      VALUES(?,?,?,'example-plugin','Example','run','build','{}','[]','revision-1',?,'running')`);
    start.run('local-fixture', session, message, null);
    start.run('gateway-fixture', session, message, 'gateway-revision');
    const parallel = await openWorkspace(dir);
    try {
      assert.equal(parallel.work.db.prepare("SELECT count(*) AS n FROM plugin_calls WHERE status='running'").get().n, 2);
    } finally {
      parallel.close();
    }
  } finally {
    runtime.close();
  }
  const recovered = await openWorkspace(dir);
  try {
    const calls = recovered.work.db.prepare('SELECT id,status,error FROM plugin_calls').all();
    assert.deepEqual(calls.map(row => [row.id, row.status, row.error]), [
      ['local-fixture', 'failed', 'tool_interrupted'],
      ['gateway-fixture', 'failed', 'openclaw_uncertain'],
    ]);
  } finally {
    recovered.close();
  }
});

async function crashEdit(fixture,action,method,target,when='mutation'){
  await child([
    "import fs from 'node:fs';import path from 'node:path';import {pathToFileURL} from 'node:url';",
    'const [modules,dir,root,session,payload,method,target,when]=process.argv.slice(1);',
    "const {openWorkspace}=await import(pathToFileURL(path.join(modules,'server/workspace-runtime.js')));",
    "const {reviewEdits}=await import(pathToFileURL(path.join(modules,'server/edits.js')));",
    'const runtime=await openWorkspace(dir);',
    "if(when==='mutation'){",
    "  const physical=fs[method];fs[method]=function(...args){",
    "    const result=physical.apply(this,args);",
    "    if(args[method==='renameSync'?1:0]===target)killFixture();",
    "    return result;",
    "  };",
    "}else{",
    "  const db=runtime.work.db, exec=db.exec;",
    "  db.exec=function(sql){const result=exec.call(this,sql);",
    "    if(sql==='COMMIT'&&db.prepare(\"SELECT count(*) AS n FROM edits WHERE status='applied'\").get().n===2)",
    "      killFixture();",
    "    return result;",
    "  };",
    "}",
    'reviewEdits(runtime.work,root,session,JSON.parse(payload),true);process.exit(41);',
  ].join('\n'),[modules,fixture.dir,fixture.root,fixture.id,JSON.stringify(fixture.payload(action)),method,target,when],'SIGKILL');
}

test('a killed batch is rolled back on restart and preserves an independent edit',async t=>{
  const fixture=await editFixture(t);
  await crashEdit(fixture,'apply','renameSync',fixture.created);
  assert.deepEqual(fixture.statuses(),['pending','pending']);
  assert.equal(fsText(fixture.existing),'Proposed\n');
  assert.equal(fsText(fixture.created),'New proposal\n');
  fs.writeFileSync(fixture.existing,'Independent editor change\n');
  const server=await startServer({dir:fixture.dir,root:fixture.root});
  try{
    const url=server.address+'/api/';
    const headers={'X-Nuvora-Client':'workspace','Content-Type':'application/json'};
    assert.equal(fsText(fixture.existing),'Independent editor change\n');
    assert.equal(fs.existsSync(path.dirname(fixture.created)),false);
    assert.deepEqual((await (await fetch(url+'bootstrap',{headers})).json()).editRecovery,['existing.txt']);
    const tryDecision=async(route,body)=>fetch(url+route,{method:'POST',headers,body:JSON.stringify(body)});
    const blocked=await tryDecision('edit/batch',fixture.payload('reject'));
    assert.equal(blocked.status,409);
    assert.equal((await blocked.json()).code,'edit_rollback');
    fs.writeFileSync(fixture.existing,'Original\n');
    assert.equal((await tryDecision('edit/recover',{})).status,200);
    assert.deepEqual((await (await fetch(url+'bootstrap',{headers})).json()).editRecovery,[]);
    assert.deepEqual(fixture.statuses(),['pending','pending']);
    fs.writeFileSync(fixture.existing,'Proposed\n');
    const legacy=await tryDecision('edit/batch',fixture.payload('reject'));
    assert.equal(legacy.status,409);
    assert.equal((await legacy.json()).code,'edit_already_on_disk');
    assert.deepEqual(fixture.statuses(),['pending','pending']);
  }finally{await server.close();}
});

test('a killed undo restores the applied files and their permissions',async t=>{
  const fixture=await editFixture(t);
  const runtime=await openWorkspace(fixture.dir);
  try {reviewEdits(runtime.work,fixture.root,fixture.id,fixture.payload('apply'),true);}
  finally{runtime.close();}
  if(process.platform!=='win32')fs.chmodSync(fixture.created,0o750);
  await crashEdit(fixture,'undo','unlinkSync',fixture.created);
  assert.equal(fs.existsSync(fixture.created),false);
  const recovered=await openWorkspace(fixture.dir);
  try{
    assert.deepEqual(fixture.statuses(),['applied','applied']);
    assert.equal(fsText(fixture.existing),'Proposed\n');
    assert.equal(fsText(fixture.created),'New proposal\n');
    if(process.platform!=='win32')assert.equal(fs.statSync(fixture.created).mode&0o777,0o750);
  }finally{recovered.close();}
});

test('a crash after the database commit keeps a fully applied batch',async t=>{
  const fixture=await editFixture(t);
  await crashEdit(fixture,'apply','renameSync',fixture.created,'commit');
  const recovered=await openWorkspace(fixture.dir);
  try{
    assert.deepEqual(fixture.statuses(),['applied','applied']);
    assert.equal(fsText(fixture.existing),'Proposed\n');
    assert.equal(fsText(fixture.created),'New proposal\n');
    assert.equal(recovered.work.db.prepare('SELECT count(*) AS n FROM edit_batches').get().n,0);
  }finally{recovered.close();}
});

function releases(dir){
  const pair=generateKeyPairSync('ed25519');
  const options={dir,bundled:'0.17.1',feed:'https://updates.example.invalid/manifest.json',
    publicKey:pair.publicKey.export({format:'pem',type:'spki'})};
  let latest;
  const sourceOptions={...options,upstream:async url=>url.pathname==='/manifest.json'
    ?Response.json(latest.envelope):new Response(latest.bytes)};
  return {options,manager:new ReleaseManager(sourceOptions),set(version,schemaLevel=schema){
    const bytes=sampleZip([
      ['nuvora-code/package.json',JSON.stringify({name:'nuvora-code',type:'module',version,nuvoraWorkspaceSchema:schemaLevel})],
      ['nuvora-code/dist/desktop/application.js','export const entry = "desktop";\n'],
      ['nuvora-code/dist/server/http.js','export const entry = "server";\n'],
      ['nuvora-code/dist/sync/service.js','export const entry = "sync";\n'],
      ['nuvora-code/dist/shared/version.js','export const version = "'+version+'";\n'],
      ['nuvora-code/dist/public/index.html','<!doctype html><title>Narrow Signal</title>'],
      ['nuvora-code/dist/public/admin.js','export {};'],
    ]);
    const payload=Buffer.from(JSON.stringify({format:1,version,archive:'release.zip',size:bytes.length,
      sha256:createHash('sha256').update(bytes).digest('hex')}));
    latest={bytes,envelope:{payload:payload.toString('base64'),signature:sign(null,payload,pair.privateKey).toString('base64')}};
  }};
}
async function profile(dir,version=schema){
  const runtime=await openWorkspace(dir);
  try{
    runtime.work.put('recovery-test','work data');
    runtime.daily.put('recovery-test','daily data');
    if(version!==schema)for(const store of [runtime.work,runtime.daily])store.db.exec('PRAGMA user_version='+version);
  }finally{runtime.close();}
}

function readProfile(dir){
  return workspaceDatabases.map(name=>database(dir,name,
    db=>[db.prepare('PRAGMA user_version').get().user_version,
      JSON.parse(db.prepare("SELECT value FROM kv WHERE key='recovery-test'").get().value)],true));
}

function activation(workspace,launch,overrides={}){
  return {workspace,bundledVersion:'0.17.1',bundledSchema:schema,launch,...overrides};
}

test('startup validates installed bytes and falls back to the previous verified release',async t=>{
  const dir=scratch(t),workspace=path.join(dir,'workspace');
  await profile(workspace);
  const updates=releases(path.join(dir,'updates'));
  const one=updates.manager;
  updates.set('0.17.2');await one.download();one.request('update');one.complete();
  const previous=one.installed();
  updates.set('0.17.3');await one.download();one.request('update');one.complete();
  const last=one.installed();
  const target=path.join(one.location(last),'dist/desktop/application.js');
  const original=fsText(target);
  fs.writeFileSync(target,original.replace('desktop','DESKTOP'));
  assert.equal(one.installed(),undefined);
  assert.equal(one.status().current,'0.17.1');
  fs.unlinkSync(target);
  const fresh=new ReleaseManager(updates.options);
  const launched=[];
  await startDesktopRelease(fresh,activation(workspace,async(receipt,trial)=>{
    launched.push(receipt?.version);
    assert.ok(trial);
    trial.ready();
    trial.lease.close();
  }));
  assert.deepEqual(launched,['0.17.2']);
  assert.equal(fresh.installed().id,previous.id);
  assert.equal(fresh.status().failed,'0.17.3');
  assert.deepEqual(readProfile(workspace),[[schema,'work data'],[schema,'daily data']]);
  await one.download(); // The same signed release can repair a damaged copy.
  assert.equal(one.status().staged,'0.17.3');
  assert.equal(fsText(target),original);
});

test('each legacy schema is backed up, and an invalid migration rolls back its database',async t=>{
  const dir=scratch(t);
  await profile(dir,0);
  for(const file of workspaceDatabases)database(dir,file,db=>db.exec(
    "DROP TABLE edit_batches; CREATE TABLE legacy_order(name TEXT); INSERT INTO legacy_order(rowid,name) VALUES(93,'old'),(712,'new');"));
  const opened=await openWorkspace(dir);opened.close();
  const folder=path.join(dir,'database-backups/schema');
  const filenames=fs.readdirSync(folder).sort();
  assert.equal(filenames.length,2);
  const backups=filenames.map(filename=>database(folder,filename,db=>[db.prepare('PRAGMA user_version').get().user_version,
    JSON.parse(db.prepare("SELECT value FROM kv WHERE key='recovery-test'").get().value)],true));
  assert.deepEqual(backups,[[0,'daily data'],[0,'work data']]);
  for(const filename of filenames)assert.deepEqual(database(folder,filename,db=>db.prepare('SELECT rowid FROM legacy_order').all().map(row=>row.rowid),true),[93,712]);
  assert.deepEqual(workspaceSchemas(dir),[schema,schema]);
  database(dir,work,db=>db.exec("PRAGMA user_version=0; PRAGMA foreign_keys=OFF; DROP TABLE edit_batches; INSERT INTO sessions(id,project,title,updated) VALUES('bad','missing','legacy',1);"));
  await assert.rejects(openWorkspace(dir),/invalid relationships/);
  assert.equal(workspaceSchemas(dir)[0],0);
  assert.equal(database(dir,work,db=>db.prepare("SELECT 1 FROM sqlite_schema WHERE name='edit_batches'").get(),true),undefined);
  assert.equal(readProfile(dir)[0][1],'work data');
});

test('desktop recovery restores both snapshots after a force exit during a schema upgrade',async t=>{
  const dir=scratch(t),workspace=path.join(dir,'workspace');
  await profile(workspace);
  const updates=releases(path.join(dir,'updates'));
  updates.set('0.17.2',schema+1);await updates.manager.download();
  await child([
    "import path from 'node:path';import {DatabaseSync} from 'node:sqlite';import {pathToFileURL} from 'node:url';",
    'const [modules,folder,configuration,schemaString]=process.argv.slice(1); const schema=Number(schemaString);',
    "const {ReleaseManager}=await import(pathToFileURL(path.join(modules,'server/releases.js')));",
    "const {startDesktopRelease}=await import(pathToFileURL(path.join(modules,'desktop/release-startup.js')));",
    'await startDesktopRelease(new ReleaseManager(JSON.parse(configuration)),{',
    " workspace:folder,bundledVersion:'0.17.1',bundledSchema:schema,async launch(receipt,trial){",
    '  if(!receipt||!trial)process.exit(42);',
    "  for(const file of ['workspace.sqlite','daily.sqlite']){",
    '    const db=new DatabaseSync(path.join(folder,file));',
    "    try{db.exec('PRAGMA user_version='+(schema+1));",
    '      db.prepare("UPDATE kv SET value=? WHERE key=?").run(JSON.stringify("partial migration"),"recovery-test");',
    '    }finally{db.close();}',
    '  }',
    "  killFixture();",
    ' }});',
  ].join('\n'),[modules,workspace,JSON.stringify(updates.options),String(schema)],'SIGKILL');
  assert.deepEqual(readProfile(workspace),[[schema+1,'partial migration'],[schema+1,'partial migration']]);
  const restart=new ReleaseManager(updates.options);
  const marker=path.join(updates.options.dir,'desktop-activation.json');
  const manifest=JSON.parse(fsText(marker));
  assert.equal(manifest.databases[work].schema,schema);
  assert.equal(manifest.databases[daily].schema,schema);
  let loaded=0;
  await startDesktopRelease(restart,activation(workspace,async(receipt,trial)=>{
    assert.equal(receipt,undefined);assert.equal(trial,undefined);loaded++;
    assert.deepEqual(readProfile(workspace),[[schema,'work data'],[schema,'daily data']]);
  }));
  assert.equal(loaded,1);
  assert.equal(restart.status().failed,'0.17.2');
  assert.equal(fs.existsSync(marker),false);
  assert.equal(restart.interrupted(),undefined);
});

test('a rollback to an incompatible database schema preserves the data saved since the upgrade',async t=>{
  const dir=scratch(t),workspace=path.join(dir,'workspace');
  await profile(workspace);
  const updates=releases(path.join(dir,'updates'));
  updates.set('0.17.2',schema+1);
  await updates.manager.download();
  await startDesktopRelease(updates.manager,activation(workspace,async(receipt,trial)=>{
    assert.equal(receipt.version,'0.17.2');
    assert.ok(trial);
    for(const name of workspaceDatabases)database(workspace,name,db=>db.exec('PRAGMA user_version='+(schema+1)));
    trial.ready();
    trial.lease.close();
  }));
  database(workspace,work,db=>db.prepare("UPDATE kv SET value=? WHERE key='recovery-test'").run(JSON.stringify('Saved after update')));
  await startDesktopRelease(updates.manager,activation(workspace,async(receipt,trial)=>{
    assert.equal(trial,undefined);
    assert.equal(receipt.version,'0.17.2');
  },{rollback:true}));
  assert.equal(updates.manager.status().current,'0.17.2');
  assert.deepEqual(readProfile(workspace),[[schema+1,'Saved after update'],[schema+1,'daily data']]);
});

test('ordinary startup restores both stores if the second schema migration fails',async t=>{
  const dir=scratch(t);
  await profile(dir,schema-1);
  database(dir,daily,db=>db.exec('ALTER TABLE plugin_calls RENAME TO incomplete_plugin_calls'));
  await assert.rejects(openWorkspace(dir),/plugin_calls/);
  assert.deepEqual(readProfile(dir),[[schema-1,'work data'],[schema-1,'daily data']]);
  database(dir,daily,db=>db.exec('ALTER TABLE incomplete_plugin_calls RENAME TO plugin_calls'));
  const reopened=await openWorkspace(dir);
  reopened.close();
  assert.deepEqual(readProfile(dir),[[schema,'work data'],[schema,'daily data']]);
});
