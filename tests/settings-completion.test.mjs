import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { providerAccount } from '../dist/server/provider-account.js';
import { sourceKit } from '../dist/server/archive.js';
import { ReleaseManager } from '../dist/server/releases.js';
import { updateControl } from '../dist/server/update-control.js';
import { desktopUpdates } from '../dist/desktop/updates.js';
import { schedulerDefinition } from '../dist/desktop/scheduler.js';
import { scheduleTick } from '../dist/server/schedule-tick.js';
import { startServer } from '../dist/server/http.js';
import { desktopModelVault } from '../dist/desktop/model-vault.js';
import { providerLimit, saveWithVault } from '../dist/server/model-vault.js';
import { serveSync } from '../dist/sync/service.js';
import { version } from '../dist/shared/version.js';

async function temporary(t) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'nuvora-settings-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  return dir;
}

test('connection profiles persist per core and reject ambiguous profile IDs', async t => {
  const dir = await temporary(t);
  let app = await startServer({ dir });
  const request = async (core, route, body, status = 200) => {
    const response = await fetch(app.address + '/api/' + route, {
      method: body ? 'POST' : 'GET',
      headers: { 'X-Nuvora-Client': 'workspace', 'X-Nuvora-Core': core, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  };
  const first = { id: 'first', name: 'First', endpoint: 'https://one.example.invalid', kind: 'api' };
  const second = { id: 'second', name: 'Second', endpoint: 'https://two.example.invalid', kind: 'sync' };
  try {
    await request('work', 'settings', { cloudConnections: [first, second], activeCloudId: second.id });
    await request('work', 'settings', { cloudConnections: [first, first] }, 400);
    assert.equal((await request('work', 'connections')).activeCloudId, second.id);
    assert.deepEqual((await request('daily', 'connections')).cloudConnections, []);
    await request('daily', 'connections/wsl/start', {}, 400);
    if (process.platform !== 'win32') await request('work', 'connections/wsl/start', {}, 400);
    await app.close();
    app = await startServer({ dir });
    assert.deepEqual((await request('work', 'bootstrap')).connections.cloudConnections, [first, second]);
    await request('work', 'settings', { cloudConnections: [first] });
    assert.equal((await request('work', 'connections')).activeCloudId, first.id);
  } finally {
    await app.close();
  }
});

test('the desktop vault reopens all model profiles and the separate search entry, even with long values', async t => {
  const dir = await temporary(t);
  let oversized = false;
  const storage = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'test',
    encryptString: text => oversized ? Buffer.alloc(5 * 1024 * 1024) : Buffer.from(text),
    decryptString: bytes => bytes.toString('utf8'),
  };
  const open = () => desktopModelVault(dir, dir, storage);
  const vault = open();
  const expected = new Map();
  for (let i = 0; i < providerLimit; i++) {
    const entry = {base:'http://localhost/v1', key:'測'.repeat(3000) + i};
    vault.set('work', 'test-' + i, entry);
    expected.set('test-' + i, entry);
  }
  const search = {base:'https://example.invalid', key:'test-only'};
  vault.set('work', 'search:brave', search);
  expected.set('search:brave', search);
  assert.deepEqual(open().read('work'), expected);
  assert.equal(open().read('daily').size, 0);
  assert.throws(() => vault.set('work', 'extra', search));
  oversized = true;
  assert.throws(() => vault.set('work', 'test-0', search));
  assert.deepEqual(open().read('work'), expected);
});

test('a rejected settings update leaves both the active model and its saved and session keys untouched', async t => {
  const dir = await temporary(t);
  const saved = new Map();
  let unavailable = false, writes = 0;
  const vault = {
    supported: () => true, read: () => new Map(saved),
    set(_core, id, entry) {
      writes++;
      if (unavailable) throw Error('test write failed');
      if (entry) saved.set(id, entry);
      else saved.delete(id);
    },
  };
  const app = await startServer({dir,modelVault:vault});
  try {
    const request = async (body, status = 200) => {
      const response = await fetch(app.address + '/api/' + (body ? 'settings' : 'bootstrap'), {
        method:body ? 'POST' : 'GET',body:JSON.stringify(body),
        headers:{'X-Nuvora-Client':'workspace','X-Nuvora-Core':'work','Content-Type':'application/json'},
      });
      assert.equal(response.status, status);
      return response.json();
    };
    const {settings} = await request();
    const provider = {...settings.providers[0],kind:'compatible',model:'fixture',env:'',base:'http://localhost:5678/v1'};
    const before = await request({provider,active:provider.id,key:'test-only',rememberKey:true});
    await request({provider,key:'invalid-new',rememberKey:true,active:'missing'},400);
    await request({provider,key:'',rememberKey:false,approval:'unknown'},400);
    assert.equal(writes,1);
    assert.deepEqual((await request()).settings, before);
    unavailable = true;
    await request({provider:{...provider,model:'replacement'},key:'failed',rememberKey:true},409);
    assert.deepEqual((await request()).settings, before);
    assert.equal(saved.get(provider.id).key, 'test-only');
    unavailable = false;
    const store = {tx: run => {run(); throw Error('test commit failed');}};
    assert.throws(() => saveWithVault(store,()=>{}, {vault,core:'work',id:provider.id}), /test commit failed/);
    assert.equal(saved.get(provider.id).key, 'test-only');
  } finally {
    await app.close();
  }
});

test('a new model can reuse a key for the same connection without replacing the source model', async t => {
  const dir = await temporary(t);
  const modelList = http.createServer((req, res) => {
    if (req.url !== '/v1/models' || req.headers.authorization !== 'Bearer fixture-key') {
      res.writeHead(401).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data: [{ id: 'second-model' }] }));
  });
  await new Promise(resolve => modelList.listen(0, '127.0.0.1', resolve));
  const app = await startServer({ dir });
  const request = async (core, route, body, status = 200) => {
    const response = await fetch(app.address + '/api/' + route, {
      method: body ? 'POST' : 'GET',
      headers: { 'X-Nuvora-Client': 'workspace', 'X-Nuvora-Core': core, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    return result;
  };
  try {
    const { settings } = await request('work', 'bootstrap');
    const base = 'http://127.0.0.1:' + modelList.address().port + '/v1';
    const first = { ...settings.providers[0], id: 'fixture-first', model: 'first-model', base, env: '' };
    const second = { ...first, id: 'fixture-second', model: 'second-model' };
    await request('work', 'settings', { provider: first, key: 'fixture-key' });
    await request('daily', 'settings', { provider: second, copyKeyFrom: first.id }, 400);
    await request('work', 'models', { provider: { ...second, base: base + '/other' }, copyKeyFrom: first.id }, 400);
    assert.deepEqual(await request('work', 'models', { provider: second, copyKeyFrom: first.id }), { models: ['second-model'] });
    const saved = await request('work', 'settings', { provider: second, active: second.id, copyKeyFrom: first.id });
    assert.equal(saved.active, second.id);
    assert.deepEqual(saved.providers.filter(item => item.id.startsWith('fixture-')).map(item => item.model), ['first-model', 'second-model']);
    assert.deepEqual(await request('work', 'models', { provider: second }), { models: ['second-model'] });
  } finally {
    await app.close();
    await new Promise(resolve => modelList.close(resolve));
  }
});

test('provider usage checks the official hosts, converts Anthropic cents and follows cursors',async ()=>{
  const key='fixture-key';
  const day=new Date(Date.now()-86_400_000).toISOString().slice(0,10);
  const request={key,from:day,to:day};
  const calls=[];
  const report=await providerAccount({...request,provider:'openai'},async (url,options)=>{
    calls.push({url:new URL(url),opts:options});
    const second=url.searchParams.has('page');
    return Response.json({data:[{start_time:Date.parse(day)/1000,results:[{amount:{value:second?0.45:0.13,currency:'usd'}}]}],
      has_more:!second,next_page:second?null:'next'});
  });
  assert.equal(calls.length,2);
  assert.equal(calls[1].url.href.includes('page=next'),true);
  assert.equal(calls[0].url.origin,'https://api.openai.com');
  assert.equal(calls[0].opts.headers.Authorization,'Bearer '+key);
  assert.equal(calls[0].opts.redirect,'error');
  assert.equal(report.totals[0].amount,0.58);
  const anthropic=await providerAccount({...request,provider:'anthropic'},async (url,options)=>{
    assert.equal(url.origin,'https://api.anthropic.com');
    assert.equal(options.headers['x-api-key'],key);
    return Response.json({has_more:false,data:[{starting_at:day+'T00:00:00Z',results:[{amount:'235.003',currency:'USD'}]}]});
  });
  assert.equal(anthropic.totals[0].amount,2.35003);
  const router=await providerAccount({provider:'openrouter-account',key},async url=>{
    assert.equal(url.pathname,'/api/v1/credits');
    return Response.json({data:{total_credits:10,total_usage:1.25}});
  });
  assert.deepEqual(router.balance,{limit:10,used:1.25,remaining:8.75,currency:'USD'});
  const unlimited=await providerAccount({provider:'openrouter-key',key},async ()=>
    Response.json({data:{limit:null,limit_remaining:null,usage:0}}));
  assert.equal(unlimited.balance.remaining,null);
  await assert.rejects(providerAccount({provider:'openrouter-key',key},async()=>Response.json({secret:key},{status:403})),
    error=>error.code==='provider_account_auth'&&!String(error).includes(key));
  await assert.rejects(providerAccount({provider:'https://example.invalid',key},async()=>assert.fail()),
    {code:'invalid_input'});
});

test('admin plans, account isolation, quota and idempotent billing ledger',async t=>{
  const dir=await temporary(t), admin=randomUUID(), invite=randomUUID();
  const options={dir,host:'127.0.0.1',port:0,invite,admin};
  let service=await serveSync(options);
  try {
    async function raw(route,body={},token=''){
      return fetch('http://127.0.0.1:'+service.port+'/v1/'+route,{method:'POST',
        headers:{'X-Nuvora-Sync':'1','Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(body)});
    }
    async function post(route,body={},token='',status=200){
      const response=await raw(route,body,token);
      const data=await response.json();
      assert.equal(response.status,status,JSON.stringify(data));
      return data;
    }
    const a=await post('register',{email:'one@example.invalid',password:'A local fixture password',invite});
    const b=await post('register',{email:'two@example.invalid',password:'B local fixture password',invite});
    assert.equal((await post('admin/billing/overview',{},a.token,403)).code,'sync_auth');
    assert.equal((await post('subscription',{},b.token)).backupLimit,100);
    await post('admin/billing/plan',{id:'starter',name:'Starter',currency:'CNY',price:1000,backupLimit:1,active:true},admin);
    const {users}=await post('admin/billing/users',{search:'one@'},admin);
    assert.deepEqual(users.map(user=>user.id),[a.accountId]);
    await post('admin/billing/subscription',{user:a.accountId,plan:'starter',expires:Date.now()+86_400_000},admin);
    assert.equal((await post('subscription',{},a.token)).backupLimit,1);
    assert.equal((await post('subscription',{},b.token)).membership,null);
    const input={title:'Test backup',backup:{version:1,messages:[],tasks:[]}};
    const concurrent=await Promise.all([raw('put',input,a.token),raw('put',input,a.token)]);
    assert.deepEqual(concurrent.map(reply=>reply.status).sort(),[200,409]);
    await Promise.all(concurrent.map(reply=>reply.json()));
    const payment={user:a.accountId,kind:'payment',reference:'external-1',amount:1000,currency:'CNY'};
    assert.deepEqual(await post('admin/billing/record',payment,admin),await post('admin/billing/record',payment,admin));
    await post('admin/billing/record',{...payment,amount:1100},admin,409);
    await post('admin/billing/record',{...payment,reference:'external-refund',kind:'refund',amount:100},admin);
    await service.close();
    service=await serveSync(options);
    assert.equal((await post('admin/billing/overview',{},admin)).ledger[0].net,900);
    await post('admin/billing/subscription',{user:a.accountId,plan:null},admin);
    assert.equal((await post('subscription',{},a.token)).backupLimit,100);
    assert.equal((await post('list',{},a.token)).backups.length,1);
  } finally { await service.close(); }
});

test('closed-app tick respects per-core opt-in and sends each job once',async t=>{
  const dir=await temporary(t), calls=[];
  const peer=http.createServer(async (req,res)=>{
    const pieces=[];
    for await (const chunk of req) pieces.push(chunk);
    const body=JSON.parse(Buffer.concat(pieces).toString());
    calls.push(body.messages.at(-1).content);
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.end('data: {"choices":[{"delta":{"content":"Scheduled result"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
  await new Promise(resolve=>peer.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>peer.close(resolve)));
  let installed=false, mutations=0;
  const status=async()=>({supported:true,enabled:installed});
  const nativeScheduler={status,setEnabled:async enabled=>{installed=enabled;mutations++;return status();}};
  const native={supported:()=>true,prepare:()=>true,notify:async(core,items)=>{calls.push(core+':'+items[0].title);return true;}};
  const root=path.join(dir,'project');await fs.mkdir(root);
  let app=await startServer({dir,root,nativeScheduler});
  const local=(core,route,body)=>fetch(app.address+'/api/'+route,{method:body?'POST':'GET',
    headers:{'X-Nuvora-Client':'workspace','X-Nuvora-Core':core,'Content-Type':'application/json'},
    ...(body?{body:JSON.stringify(body)}:{})}).then(async r=>{
    const data=await r.json();assert.ok(r.ok,JSON.stringify(data));return data;
  });
  const base='http://127.0.0.1:'+peer.address().port+'/v1';
  for (const core of ['work','daily']) {
    const boot=await local(core,'bootstrap'), provider={...boot.settings.providers[0],base,model:'fixture'};
    await local(core,'settings',{provider,active:provider.id});
    const due=Date.now()+60_000;
    await local(core,'reminder',{action:'add',title:core+' reminder',due});
    await local(core,'schedule',{action:'add',session:boot.sessions[0].id,provider:provider.id,base,model:provider.model,text:core+' message',due});
  }
  await local('work','desktop/scheduler',{enabled:true});
  await local('daily','desktop/scheduler',{enabled:true});
  await local('work','desktop/scheduler',{enabled:false});
  assert.equal(mutations,1);
  assert.equal((await local('daily','desktop/scheduler')).enabled,true);
  await app.close();
  for (const file of ['workspace.sqlite','daily.sqlite']) {
    const db=new DatabaseSync(path.join(dir,file));
    db.exec('UPDATE scheduled_messages SET due=0; UPDATE reminders SET due=0;');
    if(file==='daily.sqlite') db.prepare('INSERT OR REPLACE INTO kv(key,value) VALUES(?,?)').run('desktopReminders','true');
    db.close();
  }
  await scheduleTick(dir,native);
  await scheduleTick(dir,native);
  assert.deepEqual(calls.sort(),['daily message','daily:daily reminder']);
  const parsed=schedulerDefinition({platform:'linux',home:'/home/nuvora',data:'/home/nuvora/app data',
    executable:'/opt/Narrow Signal % Code',arguments:[],env:{DISPLAY:':0'}});
  assert.match(parsed.files[0][1],/ExecStart=:\/usr\/bin\/env "DISPLAY=:0" "\/opt\/Narrow Signal %% Code"/);
  assert.match(parsed.files[1][1],/OnCalendar=/);
  const win=schedulerDefinition({platform:'win32',home:'C:\\Users\\Test',data:'C:\\User data',executable:'C:\\App & Code\\app.exe',arguments:[]});
  assert.match(win.windowsCommand,/App &amp; Code/);
  assert.match(win.windowsArguments,/"--schedule-home=C:\\User data"/);
  const mac=schedulerDefinition({platform:'darwin',home:'/Users/test',data:'/Users/test/nuvora',executable:'/Applications/Narrow Signal',arguments:['/Applications/App & Demo']});
  assert.match(mac.files[0][1],/<key>StartInterval<\/key><integer>60<\/integer>/);
  assert.match(mac.files[0][1],/App &amp; Demo/);
});

test('desktop release checks are on demand, accept only stable versions and never install metadata',async t=>{
  const dir=await temporary(t);
  const manager=new ReleaseManager({dir,bundled:'1.9.9',automatic:true});
  const signed=updateControl(manager,()=>assert.fail('unconfigured restart'));
  const calls=[],opened=[];
  const stable={draft:false,prerelease:false,tag_name:'v1.10.0',html_url:'https://invalid.example/fake',
    assets:[{browser_download_url:'https://invalid.example/fake.zip'}]};
  let respond=()=>Response.json(stable);
  const desktop=desktopUpdates(signed,async url=>{opened.push(url);},async(url,options)=>{
    calls.push([url.href,options.redirect,options.signal instanceof AbortSignal]);
    return respond();
  });
  const initial=desktop.status();
  assert.equal(initial.configured,false);
  assert.equal(initial.automatic,false);
  assert.equal(initial.publicReleases,true);
  assert.equal(initial.checked,undefined);
  await desktop.action('releases');
  assert.deepEqual(opened,['https://github.com/sbb123xiaohao/narrow-signal-code/releases/latest']);
  assert.deepEqual(calls,[]);
  for (const bad of [
    ()=>Response.json({...stable,draft:true}),()=>Response.json({...stable,prerelease:true}),
    ()=>Response.json({...stable,tag_name:'v1.10.0-beta.2'}),()=>Response.json({...stable,tag_name:'1.01.0'}),
    ()=>Response.json({tag_name:'v2.0.0'}),()=>Response.json(null),()=>new Response('bad json'),
    ()=>new Response('rate limit',{status:403}),()=>new Response('x'.repeat(512*1024+1)),
    ()=>{throw new TypeError('network failure');},
  ]) {
    respond=bad;
    await assert.rejects(desktop.action('check'),{code:'update_unavailable'});
    assert.equal(desktop.status().checked,undefined);
  }
  const pending=Promise.withResolvers();
  respond=()=>pending.promise;
  const first=desktop.action('check');
  await assert.rejects(desktop.action('check'),{code:'update_busy'});
  pending.resolve(Response.json(stable));
  const status=await first;
  assert.equal(status.available,'1.10.0');
  assert.ok(status.checked);
  assert.equal(manager.status().available,undefined);
  for(const action of ['download','restart','rollback','https://invalid.example','releases?target=another']){
    await assert.rejects(desktop.action(action),{code:'update_configuration'});
  }
  assert.equal((await desktop.action('releases')).available,'1.10.0');
  assert.equal(opened.length,2);
  assert.equal(opened[0],opened[1]);
  respond=()=>Promise.reject(new Error('offline'));
  await assert.rejects(desktop.action('check'),{code:'update_unavailable'});
  assert.equal(desktop.status().checked,undefined);
  assert.equal(desktop.status().available,undefined);
  for (const tag_name of ['v1.9.9','1.8.11']) {
    respond=()=>Response.json({...stable,tag_name});
    assert.equal((await desktop.action('check')).available,undefined);
  }
  for(const call of calls) assert.deepEqual(call,[
    'https://api.github.com/repos/sbb123xiaohao/narrow-signal-code/releases/latest','error',true,
  ]);
  assert.deepEqual(await fs.readdir(dir),[]);
  const noBrowser=desktopUpdates(signed,async()=>{throw new Error('not installed');});
  await assert.rejects(noBrowser.action('releases'),{code:'update_open'});
});

test('signed updates validate archive bytes, activate, and roll back to the bundled release',async t=>{
  const dir=await temporary(t), pair=generateKeyPairSync('ed25519'), bytes=sourceKit();
  const publicKey=pair.publicKey.export({format:'pem',type:'spki'});
  const payload=Buffer.from(JSON.stringify({format:1,version,archive:'nuvora.zip',size:bytes.length,
    sha256:createHash('sha256').update(bytes).digest('hex')}));
  const good=sign(null,payload,pair.privateKey).toString('base64');
  let signature=good, validArchive=true;
  const manager=new ReleaseManager({dir,bundled:'0.16.0',feed:'https://updates.example.invalid/index.json',publicKey,automatic:true,
    upstream:async url=>url.pathname==='/index.json'?Response.json({payload:payload.toString('base64'),signature}):
      new Response(validArchive?bytes:Buffer.alloc(bytes.length))});
  const signed=updateControl(manager,()=>{});
  assert.equal(desktopUpdates(signed,async()=>assert.fail('unexpected browser')),signed);
  signature=Buffer.alloc(64).toString('base64');
  await assert.rejects(manager.check(),{code:'update_verification'});
  assert.equal(manager.status().checked,undefined);
  signature=good;
  validArchive=false;
  await assert.rejects(manager.download(),{code:'update_verification'});
  assert.equal(manager.status().staged,undefined);
  validArchive=true;
  assert.equal((await manager.download()).staged,version);
  const update=manager.request('update');
  assert.equal(update.receipt.version,version);
  assert.deepEqual(await fs.readFile(path.join(manager.location(update.receipt),'dist/public/nuvora-source.zip')),bytes);
  manager.complete();
  assert.equal(manager.status().current,version);
  assert.equal(manager.status().canRollback,true);
  assert.equal(manager.request('rollback').receipt,null);
  manager.complete();
  await manager.automatic();
  assert.equal(manager.status().staged,undefined);
  assert.equal(manager.status().current,'0.16.0');
  await manager.download();
  manager.request('update');
  manager.reject();
  assert.equal(manager.status().current,'0.16.0');
  assert.equal(manager.status().failed,version);
});
