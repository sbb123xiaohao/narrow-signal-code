import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { LiveSync } from '../dist/server/live-sync.js';
import { Store } from '../dist/server/store.js';
import { initializeLiveSync, liveRequest } from '../dist/sync/live.js';

const message=(text,origin=randomUUID())=>({text,origin,role:'user',created:1,parts:[],input:null,output:null,cost:null});
async function peer(t,post) {
  const dir=await mkdtemp(join(tmpdir(),'signal-peer-'));
  const store=await Store.open(join(dir,'workspace.sqlite'));
  const connection={base:'local',account:'fixture',post};
  const live=new LiveSync(store,'work',()=>connection);
  t.after(async()=>{
    await live.close();
    store.db.close();
    await rm(dir,{recursive:true,force:true});
  });
  const project=store.openProject(dir);
  const act=(action,session,options={})=>live.action(action,{session,...options},project);
  return {store,project,live,act};
}

test('legacy duplicate message IDs remain available locally without claiming a lossy sync succeeded',async t=>{
  let requests=0;
  const {store,project,live,act}=await peer(t,async()=>{requests++;return {};});
  const row=message('An intentional repeat');
  const {id}=store.restoreSession(project.id,'Legacy',[row,row],[]);
  await assert.rejects(act('start',id),{code:'live_duplicate'});
  assert.equal(live.state(id).state,'local');
  // A link created by an earlier release must be checked on reopening too.
  const thread=randomUUID();
  store.db.prepare("INSERT INTO live_links(session,thread,base,account,ready,cursor,last_synced) VALUES(?,?,'local','fixture',1,1,1)")
    .run(id,thread);
  store.db.prepare('INSERT INTO live_positions VALUES(?,?,?,1)').run(id,row.origin,thread);
  await assert.rejects(act('now',id),{code:'live_duplicate'});
  assert.equal(live.state(id).error,'live_duplicate');
  await live.tick();
  assert.equal(requests,0);
  await act('detach',id);
  assert.deepEqual(store.history(id).map(m=>m.text),[row.text,row.text]);
});

test('desktop sync rolls back a conflicting page from an older service and resumes on manual retry',async t=>{
  const original=message('original'),remote=message('remote');
  let calls=0,conflict=true;
  const {store,project,act,live}=await peer(t,async route=>{
    if(route==='live/create')return {};
    calls++;
    return {acks:[{origin:original.origin,seq:2}],entries:[
      {seq:1,message:remote},{seq:2,message:conflict?{...original,text:'different'}:original},
    ],more:false};
  });
  const {id}=store.restoreSession(project.id,'Local',[original],[]);
  await act('start',id);
  await assert.rejects(act('now',id),{code:'live_conflict'});
  assert.equal(live.state(id).error,'live_conflict');
  assert.deepEqual(store.history(id).map(row=>row.text),['original']);
  assert.equal(store.db.prepare('SELECT cursor FROM live_links').get().cursor,0);
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM live_positions').get().n,0);
  const before=calls;
  await live.tick();
  assert.equal(calls,before);
  conflict=false;
  await act('now',id);
  assert.equal(live.state(id).state,'synced');
  assert.deepEqual(store.history(id).map(row=>row.text),['remote','original']);
});

test('an incomplete acknowledgment or a repeated sequence identity cannot advance the desktop cursor',async t=>{
  const first=message('local'),remote=message('other');
  const ack={seq:1,origin:first.origin};
  let page;
  const {store,project,act}=await peer(t,async route=>route==='live/create'?{}:page);
  const {id}=store.restoreSession(project.id,'Incomplete',[first],[]);
  for(const entries of [[],[{seq:1,message:remote}],[{seq:1,message:first},{seq:2,message:first}]]){
    page={acks:[ack],entries,more:false};
    if(!entries.length)await act('start',id);
    await assert.rejects(act('now',id),{code:'sync_protocol'});
    assert.equal(store.db.prepare('SELECT cursor FROM live_links').get().cursor,0);
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM live_positions').get().n,0);
    assert.deepEqual(store.history(id).map(m=>m.text),['local']);
  }
  page={acks:[ack],entries:[{seq:1,message:first}],more:false};
  assert.equal((await act('now',id)).state,'synced');
});

test('an acknowledgment deferred to a later page stays pending until the entry arrives',async t=>{
  const local=message('local'),remote=message('remote');
  let delayed=true;
  const {store,project,live,act}=await peer(t,async (route,body)=>{
    if(route==='live/create')return {};
    if(!body.after)return {acks:[{origin:local.origin,seq:2}],entries:[{seq:1,message:remote}],more:true};
    return {acks:[],entries:delayed?[]:[{seq:2,message:local}],more:false};
  });
  const {id}=store.restoreSession(project.id,'Waiting',[local],[]);
  await act('start',id);
  await assert.rejects(act('now',id),{code:'sync_protocol'});
  assert.equal(live.state(id).state,'error');
  assert.equal(store.db.prepare('SELECT cursor FROM live_links').get().cursor,1);
  delayed=false;
  assert.equal((await act('now',id)).state,'synced');
  assert.deepEqual(store.history(id).map(m=>m.text),['remote','local']);
});

test('three desktops converge across overlapping pages and a dropped response after the server commits',async t=>{
  const cloud=new DatabaseSync(':memory:');
  cloud.exec("CREATE TABLE users (id TEXT PRIMARY KEY); INSERT INTO users VALUES('fixture')");
  initializeLiveSync(cloud);
  t.after(()=>cloud.close());
  const peers=[];
  for(let index=0;index<3;index++){
    const p=await peer(t,async (route,body)=>{
      const data=liveRequest(cloud,route.slice(5),'fixture',body);
      if(p.loseResponse&&route==='live/exchange'){
        p.loseResponse=false;
        throw Error('response dropped');
      }
      return data;
    });
    peers.push(p);
  }
  const [first,...rest]=peers;
  first.id=first.store.session(first.project.id,'Shared');
  const {thread}=await first.act('start',first.id);
  await first.act('now',first.id);
  for(const p of rest){
    p.id=(await p.act('open',undefined,{id:thread})).session;
    await p.act('now',p.id);
  }
  const exchange=()=>Promise.all(peers.map(p=>p.act('now',p.id)));
  for(const [index,p] of peers.entries()){
    p.store.tx(()=>{
      for(let i=0;i<45;i++)p.store.message({...message(index+' / '+i+' 🌱'),id:randomUUID(),session:p.id});
    });
  }
  rest[0].loseResponse=true;
  await assert.rejects(exchange(),/response dropped/);
  await exchange();
  await exchange();
  const transcript=p=>p.store.history(p.id).map(m=>[m.text,m.origin]);
  assert.equal(transcript(first).length,135);
  for(const p of peers){
    assert.equal(p.live.state(p.id).state,'synced');
    assert.deepEqual(transcript(p),transcript(first));
  }
});
