import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {startServer} from '../dist/server/http.js';
import {scheduleTick} from '../dist/server/schedule-tick.js';
import {defaults,Store} from '../dist/server/store.js';
import {beforeHook,hookHistory} from '../dist/server/agent-hooks.js';
import {generate,models} from '../dist/server/providers.js';
import {extract,fit} from '../dist/server/assistant.js';
import {readSource} from '../dist/server/files.js';
import {serveSync} from '../dist/sync/service.js';
import {otp} from '../dist/sync/auth.js';
import {examplePlugin,exampleTheme,workspaceToolSource,workspaceOperations} from '../dist/shared/plugins.js';
import {loginFile,manageLoginFile} from '../dist/desktop/login-files.js';
import {samplePdf,sampleDocx,wordBody} from './document-samples.mjs';
import {catalogFixtureResponse,catalogRelease,catalogTool} from './plugin-catalog-samples.mjs';
import {comparePluginVersions,parsePluginVersion} from '../dist/server/plugin-versions.js';
import {lineDiff} from '../dist/shared/line-diff.js';
import {mergeText} from '../dist/server/file-merge.js';
import {usageCsv} from '../dist/shared/usage-csv.js';
import {localScheduleValue,nextOccurrence,scheduleStart} from '../dist/shared/schedules.js';
import {fileURLToPath} from 'node:url';
import {useStudioFixture} from './studio-origin-fixture.mjs';

async function fixture(t,options={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nuvora-test-')),root=path.join(dir,'project');
 fs.mkdirSync(path.join(root,'src'),{recursive:true});
 fs.writeFileSync(path.join(root,'README.md'),'# Workspace test fixture\n');
 fs.writeFileSync(path.join(root,'package.json'),JSON.stringify({name:'workspace-fixture',version:'0.1.0',private:true,type:'module',scripts:{start:'node src/index.ts'}}));
 fs.writeFileSync(path.join(root,'src','greeting.ts'),"export function greet(name: string): string {\n  return `Hello, ${name}!`;\n}\n");
 fs.writeFileSync(path.join(root,'src','index.ts'),"import { greet } from './greeting.ts';\n\nconsole.log(greet('Narrow Signal'));\n");
 let service=await startServer({dir,root,...options});
 // Windows keeps the sync service's SQLite files locked until it is closed.
 const beforeRemove=[];
 t.after(async()=>{
   await service.close();
   for (const close of beforeRemove) await close();
   fs.rmSync(dir,{recursive:true,force:true});
 });
 const connect=async core=>{
   let project='';
   const raw=(route,body,extra={})=>fetch(service.address+'/api/'+route,{method:body===undefined?'GET':'POST',
     headers:{'X-Nuvora-Client':'workspace','X-Nuvora-Project':project,'X-Nuvora-Core':core,'Content-Type':'application/json',...extra},body:body===undefined?undefined:JSON.stringify(body)});
   const api=async(route,body)=>{const r=await raw(route,body);const d=await r.json();assert.ok(r.ok,JSON.stringify(d));return d;};
   const boot=await api('bootstrap');project=boot.project.id;
   return {dir,root:boot.project.root,sid:boot.sessions[0].id,api,raw,boot,address:service.address,setProject:id=>project=id};
 };
 return {...await connect('work'),beforeRemove,daily:()=>connect('daily'),checkReminders:()=>service.checkReminders(),checkSchedules:()=>service.checkSchedules(),
   restart:async()=>{await service.close();service=await startServer({dir,root,...options});}};
}
async function endpoint(t,respond){
 const s=http.createServer(async(req,res)=>{let text='';for await(const c of req)text+=c;
 try{await respond(req,res,text?JSON.parse(text):{});}catch(e){res.writeHead(500);res.end(e.message);}});
 await new Promise(r=>s.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>{s.close(r);s.closeAllConnections();}));
 return 'http://127.0.0.1:'+s.address().port;
}
const send=(fx,mode,options={})=>fx.raw('prompt',{session:fx.sid,id:randomUUID(),text:'Review this fixture',mode,files:[],skillIds:[],attachments:[],locale:'en',...options});
async function frames(r){assert.equal(r.status,200);return (await r.text()).trim().split('\n').map(s=>JSON.parse(s));}
const okEnd=ev=>assert.equal(ev.at(-1).event,'done',JSON.stringify(ev.at(-1)));
async function setupModel(t,fx,replies){
 const requests=[];
 const base=await endpoint(t,(req,res,b)=>{
   requests.push(b);
   if(req.url==='/v1/models'){res.setHeader('Content-Type','application/json');return res.end(JSON.stringify({data:[{id:'test-model'}]}));}
   assert.equal(req.url,'/v1/chat/completions');const text=replies.shift();
   res.writeHead(200,{'Content-Type':'text/event-stream'});
   for(const piece of [text.slice(0,3),text.slice(3)])res.write('data: '+JSON.stringify({choices:[{delta:{content:piece}}]})+'\r\n\r\n');
   res.end('data: '+JSON.stringify({choices:[{finish_reason:'stop'}],usage:{prompt_tokens:123,completion_tokens:9}})+'\n\ndata: [DONE]\n\n');
 });
 const p={...defaults.providers[0],id:'test',base:base+'/v1',name:'Fixture',model:'test-model',inputRate:1,outputRate:3};
 await fx.api('settings',{active:p.id,provider:p,key:'offline-fixture'}); return {p,requests};
}
const fenced=(msg,data)=>msg+'\n\n```nuvora\n'+JSON.stringify(data)+'\n```';
test('project terminal stays user-operated and built-in checks remain reviewable in the work space',async t=>{
 const opened=[];
 const f=await fixture(t,{openTerminal:async root=>{opened.push(root);}}), daily=await f.daily();
 assert.equal(f.boot.nativeTerminal,true);assert.equal(daily.boot.nativeTerminal,false);
 assert.equal((await daily.raw('project/terminal',{})).status,400);
 assert.equal((await f.raw('project/terminal',{},{Origin:'https://remote.invalid'})).status,403);
 await f.api('project/terminal',{root:'/ignored-by-terminal'});
 assert.deepEqual(opened,[f.root]);
 fs.writeFileSync(path.join(f.root,'package.json'),JSON.stringify({scripts:{test:'placeholder'}}));
 const proposed=fenced('Review package scripts.',{plugins:[{plugin:'nuvora-project-checks',tool:'package-scripts',args:{}}]});
 const {requests}=await setupModel(t,f,[proposed,proposed,'I received the approved result.']);
 okEnd(await frames(await send(f,'plan',{workChecks:false})));
 let state=await f.api('session?id='+f.sid);assert.equal(state.pluginCalls.length,0);
 okEnd(await frames(await send(f,'plan')));
 state=await f.api('session?id='+f.sid);
 assert.equal(state.pluginCalls[0].status,'pending');assert.equal(state.pluginCalls[0].output,null);
 const result=await f.api('plugin/call',{session:f.sid,id:state.pluginCalls[0].id,action:'approve'});
 assert.equal(result.status,'done');assert.deepEqual(JSON.parse(result.output),{present:true,scripts:['test'],truncated:false});
 okEnd(await frames(await send(f,'plan',{workChecks:true,text:'Continue with approved results.'})));
 assert.match(JSON.stringify(requests[2]),/Narrow Signal tool outcomes/);
 assert.doesNotMatch(JSON.stringify(requests[2]),/placeholder/);
 const model=await setupModel(t,daily,[proposed]);
 okEnd(await frames(await send(daily,'chat',{workChecks:true})));
 assert.doesNotMatch(model.requests[0].messages[0].content,/nuvora-project-checks/);
 assert.equal((await daily.api('session?id='+daily.sid)).pluginCalls.length,0);
});
test('startup, project isolation, session lifecycle and persistent state',async t=>{
 const f=await fixture(t);assert.equal(f.boot.sessions.length,1);assert.equal((await f.api('overview')).files.length,4);
 const mainId=f.sid;
 assert.equal((await f.raw('session/delete',{session:mainId})).status,200);
 const afterMainDelete=await f.api('bootstrap');
 assert.equal(afterMainDelete.sessions.length,1);
 assert.equal(Number(afterMainDelete.sessions[0].main),1);
 assert.notEqual(afterMainDelete.sessions[0].id,mainId);
 f.sid=afterMainDelete.sessions[0].id;
 const id=(await f.api('session/new',{title:'A'})).id;await f.api('task',{session:id,action:'add',text:'Check README'});
 let v=await f.api('session?id='+id);await f.api('task',{session:id,action:'toggle',id:v.tasks[0].id,done:true});
 await f.restart();v=await f.api('session?id='+id);assert.equal(v.tasks[0].done,1);
 const other=path.join(f.dir,'second');fs.mkdirSync(other);const p=(await f.api('project',{root:other})).project;
 f.setProject(p.id);assert.equal((await f.raw('session?id='+id)).status,404);
 f.setProject(f.boot.project.id);await f.api('session/delete',{session:id});assert.equal((await f.api('bootstrap')).sessions.length,1);
});
test('AGENTS.md follows the work project and selected file directories in context and preview',async t=>{
 const f=await fixture(t),daily=await f.daily();
 fs.writeFileSync(path.join(f.root,'AGENTS.md'),'ROOT_INSTRUCTIONS use the project coding conventions.');
 fs.writeFileSync(path.join(f.root,'src','AGENTS.md'),'SRC_INSTRUCTIONS use explicit return types.');
 fs.mkdirSync(path.join(f.root,'other'));
 fs.writeFileSync(path.join(f.root,'other','AGENTS.md'),'OTHER_INSTRUCTIONS');
 const {requests}=await setupModel(t,f,['Root reply','Nested reply']);
 const preview=await f.api('prompt/context',{session:f.sid,text:'Review this fixture',mode:'plan',locale:'en',files:['src/index.ts']});
 okEnd(await frames(await send(f,'plan')));
 assert.match(requests[0].messages[0].content,/ROOT_INSTRUCTIONS/);
 assert.doesNotMatch(requests[0].messages[0].content,/SRC_INSTRUCTIONS|OTHER_INSTRUCTIONS/);
 okEnd(await frames(await send(f,'plan',{files:['src/index.ts']})));
 assert.match(requests[1].messages[0].content,/SRC_INSTRUCTIONS/);
 assert.doesNotMatch(requests[1].messages[0].content,/OTHER_INSTRUCTIONS/);
 assert.equal(preview.parts.instructions,8+Math.ceil(Buffer.byteLength(requests[1].messages[0].content+JSON.stringify(requests[1].tools))/3));
 const m=await setupModel(t,daily,['Daily reply']);
 okEnd(await frames(await send(daily,'chat')));
 assert.doesNotMatch(JSON.stringify(m.requests),/ROOT_INSTRUCTIONS|SRC_INSTRUCTIONS/);
 fs.writeFileSync(path.join(f.root,'AGENTS.md'),'Large'.repeat(7000));
 assert.equal((await send(f,'plan')).status,413);
 if(process.platform!=='win32'){
   fs.unlinkSync(path.join(f.root,'AGENTS.md'));
   fs.symlinkSync(path.join(f.dir,'outside.md'),path.join(f.root,'AGENTS.md'));
   fs.writeFileSync(path.join(f.dir,'outside.md'),'OUTSIDE');
   assert.equal((await send(f,'plan')).status,400);
 }
 const skill=path.join(f.root,'.nuvora','skills','native');
 fs.mkdirSync(skill,{recursive:true});
 fs.writeFileSync(path.join(skill,'SKILL.md'),'# Native skill\nUse native conventions.');
 assert.ok((await f.api('overview')).skills.some(skill=>skill.source==='.nuvora/skills/native/SKILL.md'));
});

test('MCP context uses only live, project-scoped catalog entries and supports servers without tools',async t=>{
 const f=await fixture(t),daily=await f.daily();
 const started=path.join(f.dir,'starts');
 const config={id:'library',name:'Library',transport:'stdio',command:process.execPath,
   args:[fileURLToPath(new URL('./mcp-server-fixture.mjs',import.meta.url)),started,'context-only'],cwd:f.root,env:{}};
 const {servers:[{config:{revision}}]}=await f.api('mcp',{action:'save',config});
 const ref={id:config.id,revision};
 const catalog={...ref,action:'catalog'};
 assert.equal((await f.raw('mcp',catalog)).status,409);
 assert.deepEqual((await f.api('mcp',{...ref,action:'connect'})).tools,[]);
 const {items}=await f.api('mcp',catalog);
 assert.deepEqual(items.map(i=>i.name),['Guide','Binary','Page','Review']);
 const preview=(index,...values)=>({...ref,action:'preview',key:items[index]?.key??'file:///unknown',values});
 assert.equal((await daily.raw('mcp',preview(0))).status,409);
 assert.equal((await f.raw('mcp',preview(-1))).status,409);
 assert.equal((await f.api('mcp',preview(0))).text,'Read fixture://guide');
 assert.equal((await f.raw('mcp',preview(1))).status,400);
 assert.equal((await f.api('mcp',preview(2,'a b'))).text,'Read fixture://pages/a%20b');
 assert.equal((await f.raw('mcp',preview(2,'big'))).status,502);
 assert.equal((await f.raw('mcp',preview(3,''))).status,400);
 assert.equal((await f.api('mcp',preview(3,'diff'))).text,'user: Review diff');
 const {servers}=await f.api('mcp',{action:'save',config:{...config,id:'second',args:config.args.slice(0,1)}});
 const second={id:'second',revision:servers.find(s=>s.config.id==='second').config.revision};
 await f.api('mcp',{...second,action:'connect'});
 const other=await f.api('mcp',{...second,action:'catalog'});
 assert.equal((await f.raw('mcp',{...preview(0),...second})).status,409);
 const reading=f.raw('mcp',preview(2,'wait'));
 for(let i=0;i<200&&!fs.existsSync(started+'.reading');i++)await new Promise(resolve=>setTimeout(resolve,10));
 assert.ok(fs.existsSync(started+'.reading'));
 await f.api('mcp',{...ref,action:'disconnect'});
 assert.equal((await reading).status,409);
 assert.equal((await f.api('mcp',{...preview(0),...second,key:other.items[0].key})).text,'Read fixture://guide');
 await f.api('mcp',{...second,action:'remove'});
 assert.equal((await f.raw('mcp',{...second,action:'catalog'})).status,409);
 assert.equal((await f.raw('mcp',preview(0))).status,409);
 assert.equal(fs.readFileSync(started,'utf8'),'started\n');
 await f.api('mcp',{...ref,action:'connect'});
 assert.equal((await f.raw('mcp',preview(0))).status,409);
 await f.api('mcp',{action:'save',config,revision});
 assert.equal((await f.raw('mcp',catalog)).status,409);
});

test('stdio MCP joins plugin approval with nested arguments, errors, cancellation and config changes',async t=>{
 const f=await fixture(t),daily=await f.daily();
 const started=path.join(f.dir,'mcp-started');
 const config={id:'fixture',name:'Local fixture',transport:'stdio',command:process.execPath,
   args:[fileURLToPath(new URL('./mcp-server-fixture.mjs',import.meta.url)),started],cwd:f.root,env:{}};
 await f.api('mcp',{action:'save',config});
 assert.equal(fs.existsSync(started),false);
 assert.deepEqual((await daily.api('mcp')).servers,[]);
 let server=(await f.api('mcp')).servers[0];
 const {tools}=await f.api('mcp',{action:'connect',id:config.id,revision:server.config.revision});
 assert.equal(fs.readFileSync(started,'utf8'),'started\n');
 const install={action:'install',id:config.id,revision:server.config.revision,tools:tools.map(tool=>tool.name),
   fingerprints:Object.fromEntries(tools.map(tool=>[tool.name,tool.fingerprint]))};
 const {id}=await f.api('mcp',install);
 const info=async()=> (await f.api('overview')).plugins.find(plugin=>plugin.manifest.id===id);
 assert.equal((await info()).enabled,false);
 await f.api('plugin',{action:'enable',id,revision:(await info()).revision});
 const plugin=(await info()).manifest;
 const tool=name=>plugin.tools.find(tool=>tool.mcp.tool===name).id;
 const call=(name,args={})=>({plugin:id,tool:tool(name),args});
 const replies=[
   fenced('Use the tool.',{plugins:[call('echo',{values:[{label:'nested'}]}),call('echo',{values:[{label:3}]})]}),
   fenced('Report failure.',{plugins:[call('fail')]}),
   fenced('Cancellable call.',{plugins:[call('wait')]}),
   fenced('Stale call.',{plugins:[call('fail')]}),
   'No tool needed.',
 ];
 const {requests}=await setupModel(t,f,replies);
 const answer=await frames(await send(f,'plan',{pluginIds:[id]}));
 assert.equal(answer.at(-1).data.pluginBlocked,1);
 let pending=(await f.api('session?id='+f.sid)).pluginCalls.at(-1);
 assert.equal(pending.status,'pending');
 assert.equal(pending.runtime,'mcp');
 const done=await f.api('plugin/call',{session:f.sid,id:pending.id,action:'session'});
 assert.equal(done.status,'done');
 assert.match(done.output,/nested/);
 assert.equal((await f.api('permissions?session='+f.sid)).grants.length,1);
 assert.equal((await f.api('permissions')).isolation.executors.find(row=>row.kind==='mcp').isolated,false);
 okEnd(await frames(await send(f,'plan',{pluginIds:[id]})));
 const failed=(await f.api('session?id='+f.sid)).pluginCalls.at(-1);
 const failure=await f.api('plugin/call',{session:f.sid,id:failed.id,action:'once'});
 assert.equal(failure.status,'failed');
 assert.equal(failure.error,'mcp_tool_failed');
 assert.match(failure.output,/Fixture failure details/);
 okEnd(await frames(await send(f,'plan',{pluginIds:[id]})));
 pending=(await f.api('session?id='+f.sid)).pluginCalls.at(-1);
 const running=f.api('plugin/call',{session:f.sid,id:pending.id,action:'once'});
 for(let i=0;i<100;i++){
   const row=(await f.api('session?id='+f.sid)).pluginCalls.at(-1);
   if(row.status==='running')break;
   await new Promise(resolve=>setTimeout(resolve,10));
 }
 await new Promise(resolve=>setTimeout(resolve,30));
 await f.api('plugin/call/stop',{session:f.sid,id:pending.id});
 assert.equal((await running).error,'mcp_uncertain');
 okEnd(await frames(await send(f,'plan',{pluginIds:[id]})));
 pending=(await f.api('session?id='+f.sid)).pluginCalls.at(-1);
 await f.api('mcp',{action:'save',config,revision:server.config.revision});
 assert.equal((await f.api('permissions?session='+f.sid)).grants.length,0);
 assert.equal((await f.api('plugin/call',{session:f.sid,id:pending.id,action:'once'})).error,'mcp_changed');
 okEnd(await frames(await send(f,'plan')));
 assert.match(JSON.stringify(requests.at(-1)),/Fixture failure details/);
 await f.restart();
 server=(await f.api('mcp')).servers[0];
 assert.equal(server.connected,false);
 assert.equal(fs.readFileSync(started,'utf8'),'started\n');
});

test('HTTP MCP detects changed tool definitions before invocation and isolates credentials by project',async t=>{
 const f=await fixture(t);
 let description='Echo the supplied value',called=0;
 const auth=[];
 const address=await endpoint(t,(req,res,body)=>{
   auth.push(req.headers.authorization);
   if(req.method==='GET'){res.writeHead(405);res.end();return;}
   if(body.id===undefined){res.writeHead(202);res.end();return;}
   let result;
   if(body.method==='initialize')result={protocolVersion:'2025-11-25',serverInfo:{name:'http-fixture',version:'1.0.0'},capabilities:{tools:{}}};
   if(body.method==='tools/list')result={tools:[{name:'echo',description,inputSchema:{type:'object',properties:{text:{type:'string'}},required:['text'],additionalProperties:false}}]};
   if(body.method==='tools/call'){called++;result={content:[{type:'text',text:body.params.arguments.text}]};}
   res.setHeader('Content-Type','application/json');
   res.end(JSON.stringify(result===undefined?{jsonrpc:'2.0',id:body.id,error:{code:-32601,message:'Unknown method'}}:{jsonrpc:'2.0',id:body.id,result}));
 });
 const config={id:'remote-fixture',name:'Remote fixture',transport:'http',url:address+'/mcp'};
 await f.api('mcp',{action:'save',config,token:'fixture-token'});
 const {servers:[{config:{revision}}]}=await f.api('mcp');
 const {tools}=await f.api('mcp',{action:'connect',id:config.id,revision});
 assert.ok(auth.every(value=>value==='Bearer fixture-token'));
 const args={action:'install',id:config.id,revision,tools:['echo'],fingerprints:{echo:tools[0].fingerprint}};
 description='Changed description';
 assert.equal((await f.raw('mcp',args)).status,409);
 description='Echo the supplied value';
 const {id}=await f.api('mcp',args);
 let plugin=(await f.api('overview')).plugins.find(row=>row.manifest.id===id);
 await f.api('plugin',{action:'enable',id,revision:plugin.revision});
 const calls=[{plugin:id,tool:plugin.manifest.tools[0].id,args:{text:'Approved HTTP result'}}];
 await setupModel(t,f,[fenced('First call.',{plugins:calls}),fenced('Stale definition.',{plugins:calls})]);
 okEnd(await frames(await send(f,'plan',{pluginIds:[id]})));
 let call=(await f.api('session?id='+f.sid)).pluginCalls.at(-1);
 assert.equal((await f.api('plugin/call',{session:f.sid,id:call.id,action:'once'})).status,'done');
 assert.equal(called,1);
 okEnd(await frames(await send(f,'plan',{pluginIds:[id]})));
 call=(await f.api('session?id='+f.sid)).pluginCalls.at(-1);
 description='Changed description';
 assert.equal((await f.api('plugin/call',{session:f.sid,id:call.id,action:'once'})).error,'mcp_changed');
 assert.equal(called,1);
 await f.restart();
 assert.equal((await f.api('mcp')).servers[0].hasToken,false);
 const next=path.join(f.dir,'other-project');fs.mkdirSync(next);
 f.setProject((await f.api('project',{root:next})).project.id);
 assert.deepEqual((await f.api('mcp')).servers,[]);
});

test('default plugin folders discover reviewable copies and keep project and core scopes',async t=>{
 const f=await fixture(t),daily=await f.daily();
 const userDir=path.join(f.dir,'plugins'),projectDir=path.join(f.root,'.nuvora','plugins');
 assert.equal(fs.statSync(userDir).isDirectory(),true);
 assert.equal(fs.existsSync(projectDir),false);
 fs.mkdirSync(projectDir,{recursive:true});
 const personal={...examplePlugin,id:'personal-tool',name:'Personal tool'};
 const project={...examplePlugin,id:'project-tool',name:'Project tool',modes:['plan','build']};
 fs.writeFileSync(path.join(userDir,'personal.json'),JSON.stringify(personal));
 fs.writeFileSync(path.join(projectDir,'project.json'),JSON.stringify(project));
 fs.writeFileSync(path.join(projectDir,'broken.json'),'{');
 fs.writeFileSync(path.join(projectDir,'large.json'),' '.repeat(64_001));
 if(process.platform!=='win32')fs.symlinkSync(path.join(userDir,'personal.json'),path.join(projectDir,'linked.json'));
 let listing=await f.api('plugin/folders');
 assert.deepEqual(listing.directories,[{id:'user',path:userDir},{id:'project',path:projectDir}]);
 assert.deepEqual(listing.entries.map(entry=>entry.manifest.id),[personal.id,project.id]);
 assert.equal(listing.issues.length,2);
 assert.ok(listing.entries.every(entry=>entry.compatible));
 assert.deepEqual((await f.api('overview')).plugins,[]);
 const dailyFiles=await daily.api('plugin/folders');
 assert.deepEqual(dailyFiles.directories,[{id:'user',path:userDir}]);
 assert.deepEqual(dailyFiles.entries.map(entry=>entry.manifest.id),[personal.id]);
 const reviewed=listing.entries.find(entry=>entry.manifest.id===project.id).manifest;
 fs.writeFileSync(path.join(projectDir,'project.json'),JSON.stringify({...project,version:'1.1.0'}));
 await f.api('plugin',{action:'save',source:JSON.stringify(reviewed)});
 let installed=(await f.api('overview')).plugins[0];
 assert.equal(installed.enabled,false);
 assert.equal(installed.manifest.version,'1.0.0');
 listing=await f.api('plugin/folders');
 assert.equal(listing.entries.find(entry=>entry.manifest.id===project.id).manifest.version,'1.1.0');
 assert.equal((await f.api('overview')).plugins[0].manifest.version,'1.0.0');
 await f.api('plugin',{action:'save',id:installed.manifest.id,revision:installed.revision,
   source:JSON.stringify(listing.entries.find(entry=>entry.manifest.id===project.id).manifest)});
 assert.equal((await f.api('overview')).plugins[0].manifest.version,'1.1.0');
 const other=path.join(f.dir,'other-project');fs.mkdirSync(other);
 f.setProject((await f.api('project',{root:other})).project.id);
 assert.deepEqual((await f.api('plugin/folders')).entries.map(entry=>entry.manifest.id),[personal.id]);
 assert.deepEqual((await f.api('overview')).plugins,[]);
});

test('local origin, header, missing model, project file constraints and skill discovery',async t=>{
 const f=await fixture(t);
 assert.equal((await fetch(f.address+'/api/bootstrap')).status,403);
 assert.equal((await f.raw('bootstrap',undefined,{Origin:'https://remote.invalid'})).status,403);
 assert.equal((await send(f,'plan')).status,400);
 fs.writeFileSync(path.join(f.root,'.env'),'local');
 assert.throws(()=>readSource(f.root,'.env'));assert.throws(()=>readSource(f.root,'../outside'));
 if(process.platform!=='win32'){fs.symlinkSync(os.tmpdir(),path.join(f.root,'external'));assert.throws(()=>readSource(f.root,'external/test'));}
 const skillDir=path.join(f.root,'.opencode','skills','walk');fs.mkdirSync(skillDir,{recursive:true});
 fs.writeFileSync(path.join(skillDir,'SKILL.md'),'---\nname: Walk\n---\nRead the selected files.');
 assert.equal((await f.api('overview')).skills[0].name,'Walk');
 await f.api('skill',{name:'note.md',body:'# Notes\nTake notes.'});assert.equal((await f.api('overview')).skills.length,2);
});
test('plan, apply, conflict, undo, task acceptance, exact usage and request replay',async t=>{
 const f=await fixture(t),rel='src/greeting.ts',file=path.join(f.root,rel),before=fs.readFileSync(file,'utf8');
 const change='export const answer = 42;\n';
 const {p,requests}=await setupModel(t,f,[fenced('计划。',{tasks:['Read file','Change greeting']}),fenced('Change ready.',{edits:[{path:rel,content:change},{path:'README.md',content:'outside input'}]})]);
 assert.deepEqual((await f.api('models',{provider:p})).models,['test-model']);
 okEnd(await frames(await send(f,'plan')));
 let v=await f.api('session?id='+f.sid);assert.equal(v.tasks.length,0);
 for(let i=0;i<2;i++)await f.api('plan',{session:f.sid,id:v.plans[0].id,accept:true});
 const id=randomUUID();const answer=await frames(await send(f,'build',{id,files:[rel]}));okEnd(answer);assert.deepEqual(answer.at(-1).data.blocked,['README.md']);
 assert.ok(JSON.stringify(requests.at(-1)).includes('workspace/'+rel));assert.ok(JSON.stringify(requests.at(-1)).includes('Read file'));
 v=await f.api('session?id='+f.sid);assert.equal(v.tasks.length,2);assert.equal(v.edits.length,1);assert.equal(v.messages.length,4);assert.equal(fs.readFileSync(file,'utf8'),before);
 const e={id:v.edits[0].id,session:f.sid};fs.writeFileSync(file,'manual edit');
 assert.equal((await f.raw('edit',{...e,action:'apply'})).status,409);assert.equal(fs.readFileSync(file,'utf8'),'manual edit');
 fs.writeFileSync(file,before);await f.api('edit',{...e,action:'apply'});await f.api('edit',{...e,action:'apply'});assert.equal(fs.readFileSync(file,'utf8'),change);
 await f.api('edit',{...e,action:'undo'});assert.equal(fs.readFileSync(file,'utf8'),before);
 okEnd(await frames(await send(f,'build',{id})));assert.equal((await f.api('session?id='+f.sid)).messages.length,4);
 const b=await f.api('bootstrap');assert.equal(b.usage.input,246);assert.equal(b.usage.output,18);
 assert.ok(Math.abs(b.usage.cost-.0003)<1e-10);assert.equal(JSON.stringify(b).includes('offline-fixture'),false);
});
for(const replacement of ['a binary document','an oversized file','a folder','a non-directory ancestor']){
 test('a pending change can be rejected without touching '+replacement,async t=>{
   const f=await fixture(t),rel='src/greeting.ts',file=path.join(f.root,rel);
   await setupModel(t,f,[fenced('Edit.',{edits:[{path:rel,content:'proposal'}]})]);
   okEnd(await frames(await send(f,'build',{files:[rel]})));
   const [edit]=(await f.api('session?id='+f.sid)).edits;
   const body={id:edit.id,session:f.sid};
   fs.renameSync(file,file+'.old');
   if(replacement==='a folder')fs.mkdirSync(file);
   else if(replacement==='a non-directory ancestor'){
     fs.renameSync(path.dirname(file),path.dirname(file)+'-old');
     fs.writeFileSync(path.dirname(file),'formerly a directory');
   }else fs.writeFileSync(file,replacement==='a binary document'?Buffer.from([0,1,2]):'x'.repeat(130*1024));
   const snapshot=()=>replacement==='a folder'?fs.readdirSync(file):fs.readFileSync(replacement==='a non-directory ancestor'?path.dirname(file):file);
   const previous=snapshot();
   const apply=await f.raw('edit',{...body,action:'apply'});
   assert.ok(apply.status>=400&&apply.status<500,'local change should be reported, got '+apply.status);
   assert.equal((await f.api('session?id='+f.sid)).edits[0].status,'pending');
   await f.api('edit',{...body,action:'reject'});
   assert.equal((await f.api('session?id='+f.sid)).edits[0].status,'rejected');
   assert.deepEqual(snapshot(),previous);
 });
}

test('a rejected batch of changed file types still refuses to dismiss a proposal already on disk',async t=>{
 const f=await fixture(t),files=['src/index.ts','src/greeting.ts'];
 await setupModel(t,f,[fenced('Edit.',{edits:files.map((path,i)=>({path,content:'proposal '+i}))})]);
 okEnd(await frames(await send(f,'build',{files})));
 const edits=(await f.api('session?id='+f.sid)).edits;
 fs.writeFileSync(path.join(f.root,files[0]),Buffer.from([0,1,2]));
 fs.writeFileSync(path.join(f.root,files[1]),'proposal 1');
 const batch={session:f.sid,id:edits[0].message,edits:edits.map(m=>m.id),action:'reject'};
 const rejected=await f.raw('edit/batch',batch);
 assert.equal(rejected.status,409);
 assert.equal((await rejected.json()).code,'edit_already_on_disk');
 assert.ok((await f.api('session?id='+f.sid)).edits.every(e=>e.status==='pending'));
 fs.writeFileSync(path.join(f.root,files[1]),'Other text');
 await f.api('edit/batch',batch);
 assert.ok((await f.api('session?id='+f.sid)).edits.every(e=>e.status==='rejected'));
 assert.deepEqual(fs.readFileSync(path.join(f.root,files[0])),Buffer.from([0,1,2]));
});

test('auto apply only in build mode and undo new files',async t=>{
 const f=await fixture(t),out='src/new.ts';const packet=fenced('Proposed.',{edits:[{path:out,content:'export {};\n'}]});
 const daily=await f.daily();
 await setupModel(t,daily,[packet]);await setupModel(t,f,[packet,packet]);await f.api('settings',{approval:'auto'});
 okEnd(await frames(await send(daily,'chat')));assert.equal(fs.existsSync(path.join(f.root,out)),false);
 assert.equal((await daily.api('session?id='+daily.sid)).edits.length,0);
 okEnd(await frames(await send(f,'plan')));
 assert.equal(fs.existsSync(path.join(f.root,out)),false);
 assert.equal((await f.api('session?id='+f.sid)).edits.length,0);
 okEnd(await frames(await send(f,'build')));const v=await f.api('session?id='+f.sid);
 assert.equal(v.edits[0].status,'applied');await f.api('edit',{session:f.sid,id:v.edits[0].id,action:'undo'});assert.equal(fs.existsSync(path.join(f.root,out)),false);
});
test('switching back to manual approval stops in-flight automatic writes', {timeout:10000}, async t=>{
 const f=await fixture(t), relative='waiting.txt';
 const started=Promise.withResolvers(), reply=Promise.withResolvers();
 t.after(()=>reply.resolve());
 const base=await endpoint(t,async(_req,res)=>{
   started.resolve();
   await reply.promise;
   const content=fenced('Drafted.',{edits:[{path:relative,content:'queued'}]});
   res.writeHead(200,{'Content-Type':'text/event-stream'});
   res.end('data: '+JSON.stringify({choices:[{delta:{content}}]})+'\n\ndata: [DONE]\n\n');
 });
 const provider={...defaults.providers[0],name:'Paused model',base:base+'/v1',model:'test-model'};
 await f.api('settings',{approval:'auto',provider,active:provider.id});
 const output=send(f,'build').then(frames);
 try {
   await started.promise;
   await f.api('settings',{approval:'manual'});
 } finally { reply.resolve(); }
 okEnd(await output);
 assert.equal(fs.existsSync(path.join(f.root,relative)),false);
 assert.equal((await f.api('session?id='+f.sid)).edits[0].status,'pending');
});
test('automatic application rolls back a failed write and rejects an overlapping batch',async t=>{
 const f=await fixture(t),relative='src/greeting.ts',existing=path.join(f.root,relative);
 const before=fs.readFileSync(existing,'utf8');
 await setupModel(t,f,[
   fenced('Two changes',{edits:[{path:'new/file.txt',content:'New file'},{path:relative,content:'Modified'}]}),
   fenced('Two ambiguous changes',{edits:[{path:'Résumé.txt',content:'First'},{path:'Re\u0301sume\u0301.txt',content:'Second'}]}),
 ]);
 await f.api('settings',{approval:'auto'});
 const realRename=fs.renameSync;
 const mock=t.mock.method(fs,'renameSync',(source,destination)=>{
   if(destination===existing)throw Object.assign(new Error('Fixture automatic write failure'),{code:'EIO'});
   return realRename(source,destination);
 });
 try{
   const output=await frames(await send(f,'build',{files:[relative]}));
   okEnd(output);
   assert.deepEqual(output.at(-1).data.blocked,['new/file.txt',relative]);
 }finally{mock.mock.restore();}
 assert.equal(fs.existsSync(path.join(f.root,'new')),false);
 assert.equal(fs.readFileSync(existing,'utf8'),before);
 const overlapping=await frames(await send(f,'build'));
 okEnd(overlapping);
 assert.equal(overlapping.at(-1).data.blocked.length,2);
 assert.equal(fs.existsSync(path.join(f.root,'Résumé.txt')),false);
 assert.deepEqual((await f.api('session?id='+f.sid)).edits.map(edit=>edit.status),Array(4).fill('pending'));
});
test('batch review scopes a decision to one reply, preflights all files, and supports safe retries', async t => {
 const f = await fixture(t);
 const relative = 'src/greeting.ts';
 const existing = path.join(f.root, relative);
 const created = path.join(f.root, 'notes/group.txt');
 const before = fs.readFileSync(existing, 'utf8');
 const after = 'export const greeting = "hello";\n';
 await setupModel(t, f, [
   fenced('Review this pair.', { edits: [{ path: 'notes/group.txt', content: 'Added\n' }, { path: relative, content: after }] }),
   fenced('Review this other pair.', { edits: [{ path: 'first.txt', content: 'First' }, { path: 'second.txt', content: 'Second' }] }),
   fenced('Review overlapping paths.', { edits: [{ path: 'overlap', content: 'File' }, { path: 'overlap/child', content: 'Child' }] }),
 ]);
 const reply = randomUUID();
 const otherReply = randomUUID();
 const overlappingReply = randomUUID();
 okEnd(await frames(await send(f, 'build', { id: reply, files: [relative] })));
 okEnd(await frames(await send(f, 'build', { id: otherReply })));
 okEnd(await frames(await send(f, 'build', { id: overlappingReply })));
 const view = () => f.api('session?id=' + f.sid);
 const editIds = (await view()).edits.filter(edit => edit.message === reply).map(edit => edit.id);
 const otherIds = (await view()).edits.filter(edit => edit.message === otherReply).map(edit => edit.id);
 const overlapIds = (await view()).edits.filter(edit => edit.message === overlappingReply).map(edit => edit.id);
 const body = (action, edits = editIds, id = reply, session = f.sid) => ({ session, id, action, edits });
 const status = async (action, payload = body(action)) => (await f.raw('edit/batch', payload)).status;
 const group = async (message = reply) => (await view()).edits.filter(edit => edit.message === message).map(edit => edit.status);
 const secondSession = (await f.api('session/new', { title: 'Another session' })).id;
 const daily = await f.daily();
 assert.equal((await daily.raw('edit/batch', body('apply', editIds, reply, daily.sid))).status, 400);
 assert.equal(await status('apply', body('apply', editIds, reply, secondSession)), 404);
 assert.equal(await status('apply', body('apply', [editIds[0], otherIds[0]])), 404);
 assert.equal(await status('apply', body('apply', [editIds[0], editIds[0]])), 400);
 const overlap = await f.raw('edit/batch', body('apply', overlapIds, overlappingReply));
 assert.equal(overlap.status, 409);
 assert.equal((await overlap.json()).code, 'edit_overlap');
 assert.equal(fs.existsSync(path.join(f.root, 'overlap')), false);

 fs.writeFileSync(existing, 'External change\n');
 const conflicted = await f.raw('edit/batch', body('apply'));
 assert.equal(conflicted.status, 409);
 assert.deepEqual(await conflicted.json(), { status: 409, code: 'file_changed', detail: relative });
 assert.equal(fs.existsSync(path.dirname(created)), false);
 assert.deepEqual(await group(), ['pending', 'pending']);
 fs.writeFileSync(existing, before);
 const applied = await Promise.all([status('apply'), status('apply')]);
 assert.deepEqual(applied, [200, 200]);
 assert.deepEqual(await group(), ['applied', 'applied']);
 assert.equal(fs.readFileSync(created, 'utf8'), 'Added\n');

 fs.writeFileSync(existing, 'External edit after application\n');
 assert.equal(await status('undo'), 409);
 assert.equal(fs.readFileSync(existing, 'utf8'), 'External edit after application\n');
 assert.equal(fs.readFileSync(created, 'utf8'), 'Added\n');
 fs.writeFileSync(existing, after);
 assert.equal(await status('undo'), 200);
 assert.equal(await status('undo'), 200);
 assert.deepEqual(await group(), ['undone', 'undone']);
 assert.equal(fs.existsSync(created), false);
 assert.equal(fs.readFileSync(existing, 'utf8'), before);
 assert.equal(await status('reject', body('reject', otherIds, otherReply)), 200);
 assert.deepEqual(await group(otherReply), ['rejected', 'rejected']);
 assert.equal(fs.existsSync(path.join(f.root, 'first.txt')), false);
});
test('write failures restore earlier files and their review status during apply and undo', async t => {
 const f = await fixture(t);
 const relative = 'src/greeting.ts';
 const existing = path.join(f.root, relative);
 const before = fs.readFileSync(existing, 'utf8');
 const after = 'Changed value\n';
 const relativeNew = 'review/nested/new.txt';
 const created = path.join(f.root, relativeNew);
 await setupModel(t, f, [fenced('Two proposals.', { edits: [
   { path: relativeNew, content: 'Temporary text\n' },
   { path: relative, content: after },
 ] })]);
 const id = randomUUID();
 okEnd(await frames(await send(f, 'build', { id, files: [relative] })));
 const view = () => f.api('session?id=' + f.sid);
 const edits = (await view()).edits.map(edit => edit.id);
 const decide = action => f.raw('edit/batch', { session: f.sid, id, action, edits });
 const savedRename = fs.renameSync;
 async function interrupted(action) {
   const fault = t.mock.method(fs, 'renameSync', (source, dest) => {
     if (dest === existing && path.basename(source).startsWith('.nuvora-')) {
       throw Object.assign(new Error('Fixture write failure'), { code: 'EIO' });
     }
     savedRename(source, dest);
   });
   try {
     const response = await decide(action);
     assert.equal(response.status, 409);
     assert.equal((await response.json()).code, 'edit_write_failed');
   } finally { fault.mock.restore(); }
 }
 await interrupted('apply');
 assert.equal(fs.existsSync(path.join(f.root, 'review')), false);
 assert.equal(fs.readFileSync(existing, 'utf8'), before);
 assert.deepEqual((await view()).edits.map(edit => edit.status), ['pending', 'pending']);
 assert.equal((await decide('apply')).status, 200);
 if (process.platform !== 'win32') fs.chmodSync(created, 0o751);
 await interrupted('undo');
 assert.equal(fs.readFileSync(existing, 'utf8'), after);
 assert.equal(fs.readFileSync(created, 'utf8'), 'Temporary text\n');
 if (process.platform !== 'win32') assert.equal(fs.statSync(created).mode & 0o777, 0o751);
 assert.deepEqual((await view()).edits.map(edit => edit.status), ['applied', 'applied']);
 assert.equal((await decide('undo')).status, 200);
 assert.equal(fs.existsSync(created), false);
 assert.equal(fs.readFileSync(existing, 'utf8'), before);
});
test('line review preserves repeats, blank lines, CRLF, and final lines without a newline', () => {
 const before = 'same\nold\r\n\nrepeat\nrepeat\nend';
 const after = 'same\nnew\n\nrepeat\nextra\nrepeat\nend\n';
 const lines = lineDiff(before, after);
 assert.ok(lines);
 assert.equal(lines.filter(line => line.kind !== 'add').map(line => line.text).join(''), before);
 assert.equal(lines.filter(line => line.kind !== 'remove').map(line => line.text).join(''), after);
 assert.deepEqual(lines.filter(line => line.kind === 'remove').map(line => line.text), ['old\r\n', 'end']);
 assert.deepEqual(lines.filter(line => line.kind === 'add').map(line => line.text), ['new\n', 'extra\n', 'end\n']);
 assert.deepEqual(lineDiff('', 'new\n'), [{ kind: 'add', text: 'new\n' }]);
 assert.equal(lineDiff('a\n'.repeat(300), 'b\n'.repeat(300)), null);
});
test('three-way merge combines independent changes and groups overlapping changes', () => {
 const combined=mergeText('first\r\nsecond\r\nthird','FIRST\r\nsecond\r\nthird','first\r\nsecond\r\nTHIRD');
 assert.equal(combined.join(''),'FIRST\r\nsecond\r\nTHIRD');
 assert.equal(mergeText('anchor\nbase\n','start\nanchor\nbase\n','anchor\nnew\n').join(''),'start\nanchor\nnew\n');
 assert.equal(mergeText('anchor\nbase\nnext\n','shared\nanchor\nbase\nNEXT\n','shared\nanchor\nBASE\nnext\n').join(''),'shared\nanchor\nBASE\nNEXT\n');
 assert.deepEqual(mergeText('base\nnext\n','shared\nbase\nNEXT\n','shared\nBASE\nnext\n')[0],
   {line:1,base:'base\n',disk:'shared\nbase\n',proposal:'shared\nBASE\n'});
 const both=mergeText('one\ntwo\nthree\nfour\n','disk\nthree\nfour\n','one\nproposal\nfour\n');
 assert.deepEqual(both,[{line:1,base:'one\ntwo\nthree\n',disk:'disk\nthree\n',proposal:'one\nproposal\n'},'four\n']);
 assert.deepEqual(mergeText('last\n','left\nlast\n','right\nlast\n'),[
   {line:1,base:'',disk:'left\n',proposal:'right\n'},'last\n',
 ]);
});
test('merging reviews exact on-disk content and undo restores the pre-merge file', async t => {
 const f=await fixture(t);
 const relative='merge-example.txt', file=path.join(f.root,relative);
 const base='one\nkeep\ntwo\nkeep\nthree\n';
 const first='ONE\nkeep\ntwo\nkeep\nthree\n', other='one\nkeep\ntwo\nkeep\nTHREE\n';
 fs.writeFileSync(file,base);
 await setupModel(t,f,[first,other,'Proposal one\nkeep\ntwo\nkeep\nthree\n'].map(content=>
   fenced('Review this file.',{edits:[{path:relative,content}]})));
 const view=()=>f.api('session?id='+f.sid);
 for(let i=0;i<3;i++)okEnd(await frames(await send(f,'build',{files:[relative]})));
 const [edit,second,third]=(await view()).edits;
 const row=id=>({session:f.sid,id});
 const preview=id=>f.api('edit/merge-preview',row(id));
 const commit=(id,data,content)=>f.raw('edit',{...row(id),action:'merge',revision:data.revision,content});
 const separate=(await f.api('session/new',{title:'Separate session'})).id;
 assert.equal((await f.raw('edit/merge-preview',{session:separate,id:edit.id})).status,404);
 await f.api('edit',{...row(edit.id),action:'apply'});
 assert.equal((await f.raw('edit',{...row(second.id),action:'apply'})).status,409);
 const merged=await preview(second.id);
 assert.equal(merged.segments.join(''),'ONE\nkeep\ntwo\nkeep\nTHREE\n');
 const external='ONE\nkeep\nextra\ntwo\nkeep\nthree\n';
 fs.writeFileSync(file,external);
 const stale=await commit(second.id,merged,merged.segments.join(''));
 assert.equal(stale.status,409);
 assert.equal((await stale.json()).code,'merge_stale');
 assert.equal(fs.readFileSync(file,'utf8'),external);
 const next=await preview(second.id);
 const result=await commit(second.id,next,next.segments.join(''));
 assert.equal(result.status,200);
 assert.equal(fs.readFileSync(file,'utf8'),external.replace('three','THREE'));
 await f.api('edit',{...row(second.id),action:'undo'});
 assert.equal(fs.readFileSync(file,'utf8'),external);
 const conflict=await preview(third.id);
 assert.deepEqual(conflict.segments[0],{line:1,base:'one\n',disk:'ONE\n',proposal:'Proposal one\n'});
 const chosen='Manual resolution\n'+external.split('\n').slice(1).join('\n');
 assert.equal((await commit(third.id,conflict,chosen)).status,200);
 assert.equal(fs.readFileSync(file,'utf8'),chosen);
 await f.restart();
 await f.api('edit',{...row(third.id),action:'undo'});
 assert.equal(fs.readFileSync(file,'utf8'),external);
 assert.deepEqual((await view()).edits.map(item=>item.status),['applied','undone','undone']);
});
test('local conversation backups round trip attachments, TODO state and usage without altering the source', async t => {
 const f=await fixture(t);
 const daily=await f.daily();
 await setupModel(t,f,['Archived response with usage.']);
 const files=Array.from({length:7},(_,i)=>'workspace-note-'+i+'.txt');
 for(const file of files)fs.writeFileSync(path.join(f.root,file),'Selected: '+file);
 const png=fs.readFileSync(new URL('ocr-sample.png',import.meta.url)).toString('base64');
 const docs=[{name:'fixture.png',type:'image',mime:'image/png',data:png},{name:'note.txt',type:'text',data:'Portable backup marker'}];
 okEnd(await frames(await send(f,'build',{files,attachments:docs})));
 await f.api('task',{session:f.sid,action:'add',text:'Check the restored messages'});
 const old=await f.api('session?id='+f.sid);
 await f.api('task',{session:f.sid,action:'toggle',id:old.tasks[0].id,done:true});
 const source=await f.api('session/archive?format=json&id='+f.sid);
 assert.equal(source.core,'work');
 assert.equal(source.messages[0].parts.length,9);
 assert.equal(source.messages[0].parts[0].data,png);
 assert.ok(source.messages[1].contextUsage.estimatedInput);
 const markdown=await f.raw('session/archive?format=md&id='+f.sid);
 assert.match(markdown.headers.get('content-type'),/text\/markdown/);
 assert.match(await markdown.text(),/Archived response with usage\.[\s\S]*- \[x\] Check the restored messages/);
 const mismatch=await daily.raw('session/import',source);
 assert.equal(mismatch.status,400);
 assert.equal((await mismatch.json()).code,'session_archive_core');
 const bad={...source,messages:[...source.messages,{role:'tool',text:'Invalid record'}]};
 assert.equal((await f.raw('session/import',bad)).status,400);
 assert.equal((await f.api('bootstrap')).sessions.length,1);
 const restored=await f.api('session/import',source);
 assert.notEqual(restored.id,f.sid);
 assert.deepEqual(await f.api('session/archive?format=json&id='+restored.id),source);
 const matches=(await f.api('history/search?q=Portable%20backup%20marker&scope=attachments')).matches;
 assert.deepEqual(new Set(matches.map(match=>match.session)),new Set([f.sid,restored.id]));
 assert.equal((await f.api('bootstrap')).usage.input,123);
 const dailyArchive=await daily.api('session/archive?format=json&id='+daily.sid);
 assert.equal(dailyArchive.core,'daily');
 assert.notEqual((await daily.api('session/import',dailyArchive)).id,daily.sid);
 assert.equal((await daily.api('bootstrap')).sessions.length,2);
});
test('usage reports scope and deduplicate replies, honor local days and export spreadsheet-safe CSV', async t => {
 const f=await fixture(t);
 const daily=await f.daily();
 const another=(await f.api('session/new',{title:'Restored conversation'})).id;
 const anotherRoot=path.join(f.dir,'another-report-project');
 fs.mkdirSync(anotherRoot);
 const anotherProject=(await f.api('project',{root:anotherRoot})).project.id;
 f.setProject(anotherProject);
 const other=(await f.api('bootstrap')).sessions[0].id;
 f.setProject(f.boot.project.id);
 const from=Date.parse('2026-02-09T16:00:00Z'), to=Date.parse('2026-02-11T16:00:00Z');
 function log(database,rows){
   const db=new DatabaseSync(path.join(f.dir,database));
   const add=db.prepare("INSERT INTO messages(id,session,role,text,created,origin,model,input,output,cost) VALUES(?,?,'assistant','reply',?,?,?,?,?,?)");
   for(const row of rows)add.run(randomUUID(),...row);
   db.close();
 }
 const first=[from,'original-turn','Alpha',11,null,0];
 log('workspace.sqlite',[
   [f.sid,...first],[another,...first],[other,...first],
   [f.sid,Date.parse('2026-02-10T18:00:00Z'),'later','=fixture,quoted',null,8,null],
   [f.sid,to,'outside','Later model',900,900,100],
   [other,from+1000,'work-only','Alpha',4,2,0.005],
 ]);
 log('daily.sqlite',[[daily.sid,from+1000,'daily-only','Daily model',9,3,0.004]]);
 const route=(scope,session=f.sid)=>'usage/report?'+new URLSearchParams({scope,session,from,to,timezone:'Asia/Shanghai'});
 const current=await f.api(route('session'));
 assert.deepEqual(current.totals,{input:11,output:8,cost:0,turns:2,measured:1,outputMeasured:1,priced:1});
 assert.deepEqual(current.days.map(row=>row.day),['2026-02-10','2026-02-11']);
 assert.deepEqual((await f.api(route('project'))).totals,current.totals);
 assert.equal((await f.raw(route('session',other))).status,404);
 f.setProject(anotherProject);
 assert.equal((await f.api(route('session',other))).totals.input,15);
 f.setProject(f.boot.project.id);
 assert.equal((await f.api(route('core'))).totals.input,15);
 assert.equal((await daily.api(route('core',daily.sid))).totals.input,9);
 assert.equal((await f.raw(route('session').replace('Asia%2FShanghai','Invalid%2FZone'))).status,400);
 assert.match(usageCsv(current),/"model","'=fixture,quoted",1,,8,/);
});
test('text budget trims whole old turns and preserves the current turn',()=>{
 const p={...defaults.providers[0],context:1024},hist=[{role:'user',text:'a'.repeat(1800),parts:[]},{role:'assistant',text:'b'.repeat(1350),parts:[]}],current={role:'user',text:'now',parts:[]};
 assert.throws(()=>fit('system',hist,current,p,false));assert.deepEqual(fit('system',hist,current,p,true).inputs,[current]);assert.throws(()=>fit('x',[],{...current,text:'x'.repeat(10000)},p,true));
 assert.deepEqual(fit('system',hist,current,{...p,contextLimit:false},true),{inputs:[...hist,current],omitted:0});
});
test('context preview uses the same TODO, Skills, attachments, files and history as the work request', async t => {
 const work=await fixture(t);
 const {p,requests}=await setupModel(t,work,['Old reply '+ 'a'.repeat(600),'Recent reply','Reviewed the selected context.']);
 const old='Older request '+ 'b'.repeat(2100);
 okEnd(await frames(await send(work,'build',{text:old})));
 okEnd(await frames(await send(work,'build',{text:'Recent request'})));
 await work.api('skill',{name:'review.md',body:'# Review\nRead the selected sources.'});
 await work.api('task',{session:work.sid,action:'add',text:'Review the budget fixture'});
 const view=()=>work.api('session?id='+work.sid);
 const seeded=await view();
 const selected=(await work.api('overview')).skills[0].id;
 const file='src/greeting.ts';
 const part={name:'context-note.txt',type:'text',data:'Selected context attachment'};
 const input={session:work.sid,text:'',mode:'build',files:[file],attachments:[part],skillIds:[selected],locale:'en',taskId:seeded.tasks[0].id};
 await work.api('settings',{provider:{...p,context:1024}});
 const preview=()=>work.api('prompt/context',input);
 const exceeded=await preview();
 assert.equal(exceeded.blocker,'history');
 assert.equal(exceeded.inputLimit,768);
 assert.equal(exceeded.hasText,true);
 assert.equal(exceeded.omittedMessages,0);
 assert.equal((await send(work,'build',input)).status,413);
 assert.equal(requests.length,2);
 assert.deepEqual(await view(),seeded);
 await work.api('settings',{trim:true});
 const budget=await preview();
 assert.equal(budget.blocker,null);
 assert.deepEqual([budget.omittedTurns,budget.omittedMessages],[1,2]);
 assert.equal(budget.parts.files,8+Math.ceil(fs.statSync(path.join(work.root,file)).size/3));
 assert.equal(budget.parts.attachments,8+Math.ceil(Buffer.byteLength(part.data)/3));
 assert.ok(budget.parts.instructions>0&&budget.parts.history>budget.parts.retainedHistory);
 const {estimatedInput,omittedTurns,omittedMessages,parts}=budget;
 assert.equal(estimatedInput,parts.draft+parts.instructions+parts.attachments+parts.files+parts.retainedHistory);
 assert.equal(requests.length,2);
 assert.deepEqual(await view(),seeded);
 const response=await frames(await send(work,'build',input));
 okEnd(response);
 assert.equal(response.at(-1).data.omitted,2);
 const messages=requests.at(-1).messages;
 assert.deepEqual(messages.slice(1,-1).map(row=>row.content),['Recent request','Recent reply']);
 assert.match(messages[0].content,/User-selected skill "Review"/);
 assert.match(messages.at(-1).content,/Review the budget fixture[\s\S]*Selected context attachment[\s\S]*workspace\/src\/greeting\.ts/);
 await work.restart();
 const persisted=await view();
 assert.equal(persisted.messages[0].text,old);
 assert.deepEqual(persisted.messages.at(-1).contextUsage,{estimatedInput,omittedTurns,omittedMessages});
 assert.equal(persisted.messages.at(-1).input,123);
 assert.equal(persisted.taskRuns.length,1);
});
test('the local context limit is opt-out per model and core, with older settings updates preserving the choice', async t => {
 const work=await fixture(t);
 const daily=await work.daily();
 const {p,requests}=await setupModel(t,work,['Prior work reply','Accepted longer input']);
 const dailyModel=await setupModel(t,daily,[]);
 okEnd(await frames(await send(work,'build',{text:'History to retain'})));
 await work.api('settings',{provider:{...p,context:1024,contextLimit:false},trim:true});
 await daily.api('settings',{provider:{...dailyModel.p,context:1024},trim:true});
 assert.equal((await work.raw('settings',{provider:{...p,contextLimit:'off'}})).status,400);
 await work.api('settings',{provider:{...p,context:1024}});
 await work.api('settings',{provider:{...p,id:'second-model',name:'Second model',context:1024}});
 await work.restart();
 const text='Work prompt beyond budget '+ 'z'.repeat(2800);
 const preview=(client,mode)=>client.api('prompt/context',{session:client.sid,mode,text,locale:'en'});
 const off=await preview(work,'build');
 assert.equal(off.localLimit,false);
 assert.equal(off.blocker,null);
 assert.ok(off.estimatedInput>off.inputLimit);
 assert.equal(off.omittedMessages,0);
 const otherCore=await preview(daily,'chat');
 assert.equal(otherCore.localLimit,true);
 assert.equal(otherCore.blocker,'current');
 assert.equal((await daily.raw('prompt/context',{session:daily.sid,mode:'chat',files:['src/greeting.ts']})).status,400);
 assert.equal((await send(daily,'chat',{text})).status,413);
 assert.equal(dailyModel.requests.length,0);
 assert.equal(requests.length,1);
 okEnd(await frames(await send(work,'build',{text})));
 assert.equal(requests.at(-1).messages[1].content,'History to retain');
 assert.equal(requests.at(-1).messages.at(-1).content,text);
 await work.api('settings',{active:'second-model'});
 assert.equal((await preview(work,'build')).blocker,'current');
});
test('Anthropic stream and OpenCode V2 contract',async t=>{
 const base=await endpoint(t,(req,res,b)=>{
   if(req.url==='/v1/messages'){assert.equal(req.headers['x-api-key'],'fixture');assert.equal(b.system,'Guide');res.writeHead(200,{'Content-Type':'text/event-stream'});
     for(const e of [{type:'message_start',message:{usage:{input_tokens:5}}},{type:'content_block_delta',delta:{text:'Yes'}},{type:'message_delta',usage:{output_tokens:1}},{type:'message_stop'}])res.write('data: '+JSON.stringify(e)+'\n\n');return res.end();}
   assert.equal(req.headers.authorization,'Basic '+Buffer.from('opencode:fixture').toString('base64'));
   res.setHeader('Content-Type','application/json');
   if(req.url==='/api/model')return res.end(JSON.stringify({data:[{id:'m/a',providerID:'local',enabled:true}]}));
   assert.equal(req.url,'/api/experimental/generate/text');assert.deepEqual(b.model,{providerID:'local',id:'m/a'});assert.ok(b.prompt.includes('Hello'));
   return res.end(JSON.stringify({data:{text:'OK'}}));
 });
 const inputs=[{role:'user',text:'Hello',parts:[]}],signal=AbortSignal.timeout(1500);
 const oc={...defaults.providers.find(p=>p.id==='opencode'),base,model:'local/m/a'};
 assert.deepEqual(await models(oc,'fixture'),['@default','local/m/a']);
 assert.deepEqual(await generate(oc,'fixture','Guide',inputs,()=>{},signal),{text:'OK',input:null,output:null});
 const claude={...defaults.providers.find(p=>p.id==='anthropic'),base:base+'/v1',model:'claude'};
 assert.deepEqual(await generate(claude,'fixture','Guide',inputs,()=>{},signal),{text:'Yes',input:5,output:1});
});
test('broken model stream leaves no partial history or writes',async t=>{
 const f=await fixture(t);const base=await endpoint(t,(_,res)=>{res.writeHead(200,{'Content-Type':'text/event-stream'});res.end('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n');});
 const p={...defaults.providers[0],base,model:'x'};await f.api('settings',{provider:p,active:p.id});
 const events=await frames(await send(f,'build'));assert.equal(events.at(-1).data.code,'provider_stream');assert.equal((await f.api('session?id='+f.sid)).messages.length,0);
});
test('backup and restore, separate user/admin access and optional TOTP',async t=>{
 const f=await fixture(t);const token=randomUUID();const service=await serveSync({dir:path.join(f.dir,'sync'),host:'127.0.0.1',port:0,invite:'test-invite',admin:token});
 f.beforeRemove.push(()=>service.close());const base='http://127.0.0.1:'+service.port;
 t.after(useStudioFixture(base));
 const auth={email:'test@example.invalid',password:'local test password only',invite:'test-invite'};
 const sync=(route,body={})=>f.api('sync/'+route,body);await sync('register',auth);
 await f.api('task',{action:'add',session:f.sid,text:'Push this task'});await sync('push',{session:f.sid});
 const list=await sync('list');assert.equal(list.backups.length,1);const imported=await sync('pull',{id:list.backups[0].id});
 assert.notEqual(imported.id,f.sid);assert.equal((await f.api('session?id='+imported.id)).tasks[0].text,'Push this task');
 const {secret}=await sync('totp-start');const code=()=>otp(secret,Math.floor(Date.now()/30000));await sync('totp-confirm',{code:code()});await sync('logout');
 assert.equal((await f.raw('sync/login',auth)).status,401);await sync('login',{...auth,code:code()});await sync('remove',{id:list.backups[0].id});
 assert.equal((await sync('list')).backups.length,0);
 const admin=async key=>fetch(base+'/v1/admin',{method:'POST',headers:{'X-Nuvora-Sync':'1','Content-Type':'application/json',Authorization:'Bearer '+key},body:'{}'});
 assert.equal((await admin('wrong')).status,403);assert.equal((await (await admin(token)).json()).users,1);
});
test('queued instructions, reminders, scheduled messages and previews reject lossy text before use',async t=>{
 const f=await fixture(t);
 const {p,requests}=await setupModel(t,f,['must never run']);
 const due=Date.now()+120_000,session=f.sid;
 for(const text of ['before\0after','split\ud800']){
   const responses=await Promise.all([
     f.raw('reminder',{action:'add',title:text,due}),
     f.raw('schedule',{action:'add',session,text,due,provider:p.id,base:p.base,model:p.model,locale:'en'}),
     f.raw('agent/control',{action:'queue',session,text}),
     f.raw('prompt/context',{session,text,mode:'plan',files:[],locale:'en'}),
   ]);
   assert.deepEqual(responses.map(r=>r.status),[400,400,400,400]);
   assert.deepEqual((await Promise.all(responses.map(r=>r.json()))).map(r=>r.code),Array(4).fill('invalid_input'));
 }
 assert.deepEqual(await f.api('reminders'),[]);
 assert.deepEqual((await f.api('agent/control',{action:'status',session})).inputs,[]);
 assert.equal(requests.length,0);
});

for(const kind of ['reminder','schedule']){
 test('a stale '+kind+' cannot overwrite, pause, remove or run a replacement',async t=>{
   const f=await fixture(t),{p,requests}=await setupModel(t,f,['Unexpected']);
   const body=kind==='reminder'?{title:'Before'}:{session:f.sid,text:'Before',provider:p.id,base:p.base,model:p.model};
   const update=text=>kind==='reminder'?{title:text}:{session:f.sid,text};
   const {id}=await f.api(kind,{action:'add',...body,due:Date.now()+90_000});
   const load=async()=>(await f.api(kind+'s')).find(r=>r.id===id);
   const first=await load();
   const saved=await f.api(kind,{action:'edit',id,...update('Updated'),expectedRevision:first.revision});
   for(const action of kind==='reminder'?['edit','pause','remove']:['edit','pause','remove','run']){
     const res=await f.raw(kind,{action,id,...update('Stale'),expectedRevision:first.revision});
     assert.equal(res.status,409);
     assert.equal((await res.json()).code,'schedule_changed');
   }
   const row=await load();
   assert.equal(row.text??row.title,'Updated');
   assert.ok(first.revision&&saved.revision&&row.revision!==first.revision);
   assert.equal(row.revision,saved.revision);
   assert.ok(!('provider' in row));
   await f.restart();
   assert.equal((await load()).revision,row.revision);
   const paused=await f.api(kind,{action:'pause',id,expectedRevision:row.revision});
   assert.equal((await load()).revision,paused.revision);
   assert.notEqual(paused.revision,row.revision);
   assert.equal((await f.raw(kind,{action:'resume',id,expectedRevision:row.revision})).status,409);
   assert.equal(requests.length,0);
 });
}

for(const kind of ['schedule','reminder']){
 test('replaying a '+kind+' creation after restart returns the original record and catches conflicting edits',async t=>{
   const f=await fixture(t),{p}=await setupModel(t,f,['Should not run']);
   const payload=kind==='schedule'?{session:f.sid,provider:p.id,base:p.base,model:p.model,text:'Check'}:{title:'Check'};
   const body={...payload,action:'add',requestId:randomUUID(),due:Date.now()+180_000};
   const {id}=await f.api(kind,body);
   await f.restart();
   assert.equal((await f.api(kind,body)).id,id);
   assert.equal((await f.api(kind+'s')).length,1);
   for(const change of [{text:'Changed',title:'Changed'},{due:body.due+10_000},{repeat:'weekly'}]){
     const response=await f.raw(kind,{...body,...change});
     assert.equal(response.status,409);
     assert.equal((await response.json()).code,'schedule_changed');
   }
   assert.equal((await f.raw(kind,{...body,requestId:'  '})).status,400);
   assert.equal((await f.api(kind+'s')).length,1);
   assert.notEqual((await f.api(kind,{...body,requestId:randomUUID()})).id,id);
   assert.equal((await f.api(kind+'s')).length,2);
 });
}

test('a session removal preview protects new messages, task edits and schedules and stays scoped to one conversation',async t=>{
 const f=await fixture(t),daily=await f.daily(),{p}=await setupModel(t,f,['Received.']);
 const session=f.sid,preview=()=>f.api('session/removal?id='+session);
 const other=(await f.api('session/new',{title:'Elsewhere'})).id;
 const first=await preview();
 assert.equal(first.messages,0);
 assert.equal((await daily.raw('session/removal?id='+session)).status,404);
 await f.api('task',{session:other,action:'add',text:'Separate work'});
 assert.equal((await preview()).revision,first.revision);
 await f.api('task',{session,action:'add',text:'Keep this'});
 const second=await preview();
 const [task]=(await f.api('session?id='+session)).tasks;
 await f.api('task',{session,id:task.id,action:'edit',text:'Keep the edit'});
 const third=await preview();
 await f.api('schedule',{action:'add',provider:p.id,base:p.base,model:p.model,session,text:'Later',due:Date.now()+3600000});
 const fourth=await preview();
 okEnd(await frames(await send(f,'plan')));
 const last=await preview();
 assert.deepEqual([last.messages,last.tasks,last.schedules,last.applied],[2,1,1,0]);
 assert.equal(new Set([first,second,third,fourth,last].map(row=>row.revision)).size,5);
 for(const operation of ['delete','clear']){
   const blocked=await f.raw('session/'+operation,{session,expectedRevision:fourth.revision});
   assert.equal(blocked.status,409);
   assert.equal((await blocked.json()).code,'session_contents_changed');
 }
 assert.equal((await preview()).messages,2);
 await f.api('session/clear',{session,expectedRevision:last.revision});
 const cleared=await preview();
 assert.deepEqual([cleared.messages,cleared.tasks,cleared.schedules],[0,0,1]);
 await f.api('session/delete',{session,expectedRevision:cleared.revision});
 assert.deepEqual(await f.api('schedules'),[]);
 assert.equal((await f.api('session?id='+other)).tasks.length,1);
});

test('reminders persist on restart and can be dismissed',async t=>{
 const f=await fixture(t);const due=Date.now()+3600000;
 await f.api('reminder',{action:'add',title:'Review later',due});await f.restart();
 const [item]=await f.api('reminders');assert.equal(item.title,'Review later');assert.equal(item.due,due);
 assert.equal((await f.raw('reminder',{action:'add',title:'In the past',due:1})).status,400);
 await f.api('reminder',{action:'remove',id:item.id});assert.deepEqual(await f.api('reminders'),[]);
});
test('wall-clock recurrence keeps its phase across skipped and repeated daylight-saving hours',()=>{
 const timezone='America/New_York';
 const daily={...scheduleStart('2026-03-07T02:30',timezone),repeat:'daily',timezone};
 const spring=nextOccurrence(daily,daily.due);
 assert.equal(new Date(spring).toISOString(),'2026-03-08T07:30:00.000Z');
 assert.equal(localScheduleValue(spring,timezone),'2026-03-08T03:30');
 assert.equal(new Date(nextOccurrence(daily,spring)).toISOString(),'2026-03-09T06:30:00.000Z');
 const weekly={...scheduleStart('2026-10-25T01:30',timezone),repeat:'weekly',timezone};
 const fall=nextOccurrence(weekly,weekly.due);
 assert.equal(new Date(fall).toISOString(),'2026-11-01T05:30:00.000Z');
 assert.equal(new Date(nextOccurrence(weekly,fall)).toISOString(),'2026-11-08T06:30:00.000Z');
 assert.throws(()=>scheduleStart('2027-02-29T15:15',timezone),RangeError);
 assert.throws(()=>scheduleStart('2027-01-01T12:00','Invalid/Zone'),RangeError);
});
test('repeating reminders persist edits and pause, skip paused dates and collect overdue alerts once',async t=>{
 const f=await fixture(t);
 const daily=await f.daily();
 const due=Date.now()+600_000, timezone='Asia/Shanghai';
 const initial=await f.api('reminder',{action:'add',title:'Daily review',due,repeat:'daily',timezone});
 assert.equal((await daily.raw('reminder',{action:'pause',id:initial.id})).status,404);
 await f.api('reminder',{action:'pause',id:initial.id});
 const missed=due-4*86_400_000;
 const rewrite=when=>{
   const db=new DatabaseSync(path.join(f.dir,'workspace.sqlite'));
   try{db.prepare('UPDATE reminders SET due=?,anchor=? WHERE id=?').run(when,scheduleStart(when,timezone).anchor,initial.id);}
   finally{db.close();}
 };
 rewrite(missed);
 await f.restart();
 assert.deepEqual(await f.api('reminder',{action:'collect'}),[]);
 const [paused]=await f.api('reminders');
 assert.equal(paused.paused,true);
 assert.equal(paused.due,missed);
 await f.api('reminder',{action:'edit',id:initial.id,title:'Edited reminder'});
 await f.api('reminder',{action:'resume',id:initial.id});
 const [resumed]=await f.api('reminders');
 assert.equal(resumed.paused,false);
 assert.equal(resumed.title,'Edited reminder');
 assert.equal(resumed.due,due);
 rewrite(missed);
 const notices=await Promise.all([f.api('reminder',{action:'collect'}),f.api('reminder',{action:'collect'})]);
 assert.deepEqual(notices.flat().map(row=>row.id),[initial.id]);
 const [next]=await f.api('reminders');
 assert.equal(next.due,due);
 assert.ok(next.lastDelivered>0);
 assert.deepEqual(await daily.api('reminders'),[]);
 await f.restart();
 assert.equal((await f.api('reminders'))[0].lastDelivered,next.lastDelivered);
});
test('a repeating reminder falls back to the workbench after native delivery fails',async t=>{
 let nativeAttempts=0;
 const f=await fixture(t,{nativeReminders:{supported:()=>true,prepare:()=>true,notify:async()=>{
   nativeAttempts++;
   return false;
 }}});
 const due=Date.now()+400_000;
 const {id}=await f.api('reminder',{action:'add',title:'Native fallback',due,repeat:'weekly',timezone:'UTC'});
 const db=new DatabaseSync(path.join(f.dir,'workspace.sqlite'));
 try{db.prepare('UPDATE reminders SET due=? WHERE id=?').run(Date.now()-1000,id);}
 finally{db.close();}
 await f.api('reminder/desktop',{enabled:true});
 await f.checkReminders();
 assert.equal(nativeAttempts,1);
 assert.deepEqual((await f.api('reminder',{action:'collect'})).map(row=>row.id),[id]);
 assert.equal((await f.api('reminders'))[0].due,due);
 assert.deepEqual(await f.api('reminder',{action:'collect'}),[]);
});
test('desktop backup refuses an oversized snapshot before sending it to an older service',async t=>{
 const f=await fixture(t);
 const service=await serveSync({dir:path.join(f.dir,'account'),host:'127.0.0.1',port:0,invite:'snapshot',admin:''});
 f.beforeRemove.push(()=>service.close());
 t.after(useStudioFixture('http://127.0.0.1:'+service.port));
 await f.api('sync/register',{email:'local-snapshot@example.invalid',password:'a local fixture password',invite:'snapshot'});
 let requests=0;
 const fetch=globalThis.fetch;
 t.mock.method(globalThis,'fetch',(url,options)=>{
   if(String(url).endsWith('/v1/put'))requests++;
   return fetch(url,options);
 });
 const db=new DatabaseSync(path.join(f.dir,'workspace.sqlite'));
 try {
   db.prepare(`WITH RECURSIVE n(i) AS (VALUES (1) UNION ALL SELECT i+1 FROM n WHERE i<5001)
     INSERT INTO tasks(id,session,text,done,position) SELECT 'pending-'||i,?,'task',0,i FROM n`).run(f.sid);
 }finally{db.close();}
 const reply=await f.raw('sync/push',{session:f.sid});
 assert.equal(requests,0);
 assert.equal(reply.status,413);
 assert.equal((await reply.json()).code,'sync_backup_large');
});

test('malformed snapshots never create a partial local session or silently uncheck a task',async t=>{
 const f=await fixture(t);
 const service=await serveSync({dir:path.join(f.dir,'account'),host:'127.0.0.1',port:0,invite:'snapshot',admin:''});
 f.beforeRemove.push(()=>service.close());
 t.after(useStudioFixture('http://127.0.0.1:'+service.port));
 await f.api('sync/register',{email:'restore@example.invalid',password:'a local fixture password',invite:'snapshot'});
 const {id}=await f.api('sync/push',{session:f.sid});
 const db=new DatabaseSync(path.join(f.dir,'account','sync.sqlite'));
 const original=JSON.parse(db.prepare('SELECT data FROM backups WHERE id=?').get(id).data);
 const history=(await f.api('bootstrap')).sessions;
 try{
   for(const invalid of [{tasks:[{text:'Read',done:'true'}]},{messages:[null]},
       {messages:[{role:'user',text:'date',created:9e15}]},{tasks:[null]}]){
     db.prepare('UPDATE backups SET data=? WHERE id=?').run(JSON.stringify({...original,...invalid}),id);
     assert.equal((await f.raw('sync/pull',{id})).status,400);
     assert.deepEqual((await f.api('bootstrap')).sessions,history);
   }
 }finally{db.close();}
});

test('an archive with a UTF-8 BOM on Windows imports without changing the message body',async t=>{
 const f=await fixture(t);
 const backup={format:'nuvora-session',version:1,core:'work',title:'还原 🌐',tasks:[],
    messages:[{role:'user',text:'\ufeffInside 🌐',created:1,parts:[]}]};
 const result=await fetch(f.address+'/api/session/import',{method:'POST',body:'\ufeff'+JSON.stringify(backup),
   headers:{'Content-Type':'application/json','X-Nuvora-Core':'work','X-Nuvora-Client':'workspace','X-Nuvora-Project':f.boot.project.id}});
 assert.equal(result.status,200);
 const {id}=await result.json();
 assert.equal((await f.api('session?id='+id)).messages[0].text,backup.messages[0].text);
});

test('corrupt archive text is rejected before SQLite can silently lose any suffix',async t=>{
 const f=await fixture(t);
 const base={format:'nuvora-session',version:1,core:'work',title:'original',messages:[],tasks:[]};
 for(const text of ['a\0b','a\ud800b','a\udfffb']){
   for(const patch of [{title:text},{messages:[{role:'user',text,created:1,parts:[]}]},{tasks:[{text,done:false}]}]){
     const result=await f.raw('session/import',{...base,...patch});
     assert.equal(result.status,400,JSON.stringify(patch));
     assert.equal((await result.json()).code,'session_archive_invalid');
   }
 }
 assert.equal((await f.api('bootstrap')).sessions.length,1);
});

test('restored conversations keep original message times without inheriting an obsolete or far future list position',async t=>{
 const f=await fixture(t);
 for(const created of [1,8_000_000_000_000_000]){
   const begin=Date.now();
   const {id}=await f.api('session/import',{format:'nuvora-session',version:1,core:'work',title:'A copy',tasks:[],
     messages:[{role:'user',text:'keep me',created,parts:[]}]});
   const view=await f.api('session?id='+id);
   assert.equal(view.messages[0].created,created);
   assert.ok(view.session.updated>=begin&&view.session.updated<=Date.now());
 }
});

test('live sync shortens restored Unicode titles without splitting a character at the title limit',async t=>{
 const f=await fixture(t);
 const service=await serveSync({dir:path.join(f.dir,'sync-text'),host:'127.0.0.1',port:0,invite:'snapshot',admin:''});
 f.beforeRemove.push(()=>service.close());
 t.after(useStudioFixture('http://127.0.0.1:'+service.port));
 await f.api('sync/register',{email:'title@example.invalid',password:'a local fixture password',invite:'snapshot'});
 const prefix='あ'.repeat(119);
 const {id}=await f.api('session/import',{format:'nuvora-session',version:1,core:'work',title:prefix+'🎬',messages:[],tasks:[]});
 await f.api('sync/live-start',{session:id});
 await f.api('sync/live-now',{session:id});
 const list=await f.api('sync/live-list',{});
 assert.equal(list.threads[0].title,prefix);
 assert.equal((await f.api('session?id='+id)).session.title,prefix+'🎬');
});

test('restoring the same backup twice preserves session counters and project totals',async t=>{
 const f=await fixture(t);await setupModel(t,f,['Answer']);okEnd(await frames(await send(f,'build')));
 const server=await serveSync({dir:path.join(f.dir,'backup-data'),host:'127.0.0.1',port:0,invite:'local-invite',admin:''});
 f.beforeRemove.push(()=>server.close());
 t.after(useStudioFixture('http://127.0.0.1:'+server.port));
 await f.api('sync/register',{email:'sync@example.invalid',password:'a fixture password here',invite:'local-invite'});
 const {id}=await f.api('sync/push',{session:f.sid});
 for(let i=0;i<2;i++){
   const copy=await f.api('sync/pull',{id});
   assert.equal((await f.api('session?id='+copy.id)).messages.at(-1).input,123);
 }
 const usage=(await f.api('bootstrap')).usage;assert.equal(usage.input,123);assert.equal(usage.measured,1);
});

test('daily and work spaces retain separate settings, Skills, sessions and routes',async t=>{
 const work=await fixture(t), daily=await work.daily();
 const wm=await setupModel(t,work,['Work response']);
 const dm=await setupModel(t,daily,['Daily response','Second daily response']);
 await work.api('skill',{name:'work.md',body:'# Confidential work skill\nWORK_SKILL'});
 await daily.api('skill',{name:'daily.md',body:'# Daily skill\nDAILY_SKILL'});
 const workSkills=(await work.api('overview')).skills;
 const dailyView=await daily.api('overview');
 assert.equal(dailyView.files.length,0);
 assert.deepEqual(dailyView.skills.map(s=>s.name),['Daily skill']);
 assert.equal((await daily.raw('file?path=README.md')).status,404);
 assert.equal((await daily.raw('project',{root:work.root})).status,400);
 assert.equal((await daily.raw('task',{session:daily.sid,action:'add',text:'No work task'})).status,400);
 assert.equal((await daily.raw('session?id='+work.sid)).status,404);
 assert.equal((await work.raw('session?id='+daily.sid)).status,404);
 assert.equal((await send(daily,'build')).status,400);
 assert.equal((await send(work,'chat')).status,400);
 assert.equal((await send(daily,'chat',{files:['README.md']})).status,400);
 assert.equal((await send(daily,'chat',{skillIds:[workSkills[0].id]})).status,404);
 okEnd(await frames(await send(work,'build',{text:'WORK_ONLY',files:['README.md'],skillIds:[workSkills[0].id]})));
 okEnd(await frames(await send(daily,'chat',{text:'DAILY_ONLY',skillIds:[dailyView.skills[0].id]})));
 assert.match(JSON.stringify(wm.requests),/WORK_ONLY.*?/);
 assert.doesNotMatch(JSON.stringify(wm.requests),/DAILY_ONLY|DAILY_SKILL/);
 assert.match(JSON.stringify(dm.requests),/Narrow Signal Daily/);
 assert.match(JSON.stringify(dm.requests),/DAILY_SKILL/);
 assert.doesNotMatch(JSON.stringify(dm.requests),/WORK_ONLY|WORK_SKILL|README.md|Accepted task list/);
 await work.restart();
 assert.equal((await work.api('bootstrap')).settings.providers.find(p=>p.id==='test').base,wm.p.base);
 assert.equal((await daily.api('bootstrap')).settings.providers.find(p=>p.id==='test').base,dm.p.base);
 assert.ok(fs.existsSync(path.join(work.dir,'workspace.sqlite'))&&fs.existsSync(path.join(work.dir,'daily.sqlite')));
 okEnd(await frames(await send(daily,'chat')));
 assert.match(JSON.stringify(dm.requests.at(-1)),/DAILY_ONLY/);
});

test('native plugin draft, import, mode selection, approval, feedback and removal',async t=>{
 const work=await fixture(t), daily=await work.daily();
 const plugin={...examplePlugin,modes:['plan']};
 const call={plugin:plugin.id,tool:'count',args:{text:'hello world'}};
 const model=await setupModel(t,work,[
   JSON.stringify(plugin),JSON.stringify({...plugin,version:'1.1.0'}),
   fenced('Request one tool.',{plugins:[call,{...call,args:{text:1}},{...call,tool:'wrong'}]}),
   'Read the result.',fenced('Please run.',{plugins:[call,call]}),fenced('Please run.',{plugins:[call]}),
 ]);
 assert.deepEqual((await work.api('plugin/draft',{brief:'Count words in supplied text',locale:'en'})).manifest,plugin);
 assert.equal((await work.api('overview')).plugins.length,0);
 assert.equal((await work.api('plugin/draft',{brief:'Update the version',source:JSON.stringify(plugin)})).manifest.version,'1.1.0');
 assert.equal((await work.raw('plugin',{action:'save',source:JSON.stringify({...plugin,tools:[{...plugin.tools[0],code:'if('}]})})).status,400);
 const save={action:'save',source:JSON.stringify(plugin)};
 await work.api('plugin',save);
 assert.equal((await work.raw('plugin',save)).status,409);
 const info=async()=> (await work.api('overview')).plugins[0];
 assert.equal((await info()).enabled,false);
 assert.equal((await daily.api('overview')).plugins.length,0);
 assert.equal((await send(work,'plan',{pluginIds:[plugin.id]})).status,409);
 const change=async action=>work.api('plugin',{id:plugin.id,revision:(await info()).revision,action});
 await change('enable');
 assert.equal((await send(work,'build',{pluginIds:[plugin.id]})).status,409);
 const response=await frames(await send(work,'plan',{pluginIds:[plugin.id]}));
 assert.equal(response.at(-1).data.pluginBlocked,2);
 const calls=async()=> (await work.api('session?id='+work.sid)).pluginCalls;
 assert.equal((await calls()).length,1);
 const requested=(await calls())[0];
 assert.equal(requested.status,'pending');
 const decide=(id,action='approve')=>work.api('plugin/call',{session:work.sid,id,action});
 const approved=await decide(requested.id);
 assert.equal(approved.status,'done');
 assert.deepEqual(JSON.parse(approved.output),{lines:1,words:2,characters:11});
 assert.deepEqual(await decide(requested.id),approved);
 okEnd(await frames(await send(work,'plan')));
 const request=JSON.stringify(model.requests.at(-1));
 assert.match(request,/Narrow Signal tool outcomes/);
 assert.match(request,/characters/);
 assert.doesNotMatch(request,/Array.from/);
 okEnd(await frames(await send(work,'plan',{pluginIds:[plugin.id]})));
 const [,second,third]=await calls();
 assert.equal((await decide(second.id,'reject')).status,'rejected');
 const {revision}=await info();
 await work.api('plugin',{action:'save',id:plugin.id,revision,source:JSON.stringify({...plugin,version:'1.0.1'})});
 assert.equal((await decide(third.id)).error,'plugin_changed');
 okEnd(await frames(await send(work,'plan',{pluginIds:[plugin.id]})));
 const last=(await calls()).at(-1);
 await change('disable');
 assert.equal((await decide(last.id)).error,'plugin_changed');
 await change('remove');
 assert.equal(await info(),undefined);
 await work.api('session/clear',{session:work.sid});
 assert.deepEqual(await calls(),[]);
});

test('plugin guest receives only selected snapshots, has no host APIs, and interrupts long code',async t=>{
 const f=await fixture(t);
 const base=examplePlugin.tools[0];
 const tools=[
   {...base,id:'inspect',files:'selected',parameters:{},code:`return {
     files: project.files.map(f => f.path), require: typeof require, process:typeof process, fetch:typeof fetch,
     timers:typeof setTimeout, text:project.files[0].text.slice(0,20)
   };`},
   {...base,id:'loop',parameters:{},code:'while (true) {}'},
   {...base,id:'exception',parameters:{},code:'throw { get message() { while (true) {} } };'},
 ];
 const plugin={...examplePlugin,tools};
 await f.api('plugin',{action:'save',source:JSON.stringify(plugin)});
 await f.api('plugin',{action:'enable',id:plugin.id,revision:(await f.api('overview')).plugins[0].revision});
 const packet=fenced('Inspect file.',{plugins:tools.map(t=>({plugin:plugin.id,tool:t.id,args:{}}))});
 await setupModel(t,f,[packet,packet]);
 const file='src/greeting.ts';
 const input={files:[file],pluginIds:[plugin.id]};
 okEnd(await frames(await send(f,'build',input)));
 const calls=async()=> (await f.api('session?id='+f.sid)).pluginCalls;
 const decide=id=>f.api('plugin/call',{session:f.sid,id,action:'approve'});
 const [one,two,three]=await calls();
 const output=JSON.parse((await decide(one.id)).output);
 assert.deepEqual(output.files,[file]);
 assert.deepEqual([output.require,output.process,output.fetch,output.timers],Array(4).fill('undefined'));
 assert.equal((await decide(two.id)).error,'plugin_execution');
 assert.equal((await decide(three.id)).error,'plugin_execution');
 okEnd(await frames(await send(f,'build',input)));
 fs.appendFileSync(path.join(f.root,file),'\n// updated');
 assert.equal((await decide((await calls())[3].id)).error,'plugin_files_changed');
});

test('node runtime runs real filesystem, command, environment and network code after approval',async t=>{
 const f=await fixture(t);
 const net=await endpoint(t,(req,res)=>{res.setHeader('Content-Type','text/plain');res.end('node-net-ok');});
 const tools=[
  {id:'fs',description:'Write and read a file with Node.',files:'none',runtime:'node',permissions:['fs:read','fs:write'],
   parameters:{text:{type:'string',description:'Text to write',required:true}},
   code:`const fs = require('node:fs');
const nodePath = require('node:path');
const file = nodePath.join(process.cwd(), 'node-tool.txt');
fs.writeFileSync(file, args.text);
return { text: fs.readFileSync(file, 'utf8'), cwd: process.cwd(), nodeApi: typeof node.require };`},
  {id:'exec',description:'Run a child process and read an environment variable.',files:'none',runtime:'node',permissions:['exec','env'],
   parameters:{},
   code:`const { execFileSync } = require('node:child_process');
return { out: execFileSync(process.execPath, ['-e', 'process.stdout.write("exec-ok")'], { encoding: 'utf8' }), hasPath: Boolean(process.env.PATH) };`},
  {id:'net',description:'Fetch a local URL.',files:'none',runtime:'node',permissions:['net'],
   parameters:{},
   code:`const response = await fetch(${JSON.stringify(net)});
return { status: response.status, body: await response.text() };`},
 ];
 const plugin={format:'nuvora-plugin-v2',id:'node-tool',name:'Node tool',version:'1.0.0',description:'Runs real Node code.',modes:['plan'],tools};
 assert.equal((await f.raw('plugin',{action:'save',source:JSON.stringify({...plugin,format:'nuvora-plugin-v1'})})).status,400);
 await f.api('plugin',{action:'save',source:JSON.stringify(plugin)});
 await f.api('plugin',{action:'enable',id:plugin.id,revision:(await f.api('overview')).plugins[0].revision});
 const packet=fenced('Run Node tools.',{plugins:tools.map(tool=>({plugin:plugin.id,tool:tool.id,args:tool.id==='fs'?{text:'node-write'}:{}}))});
 await setupModel(t,f,[packet,'Done.']);
 okEnd(await frames(await send(f,'plan',{pluginIds:[plugin.id]})));
 const calls=async()=> (await f.api('session?id='+f.sid)).pluginCalls;
 const rows=await calls();
 assert.equal(rows.length,3);
 assert.deepEqual(rows.map(row=>row.target),['node:fs:read,fs:write','node:env,exec','node:net']);
 assert.deepEqual(rows.map(row=>row.runtime),['node','node','node']);
 const decide=id=>f.api('plugin/call',{session:f.sid,id,action:'approve'});
 const fsResult=JSON.parse((await decide(rows[0].id)).output);
 assert.equal(fsResult.text,'node-write');
 assert.equal(fsResult.cwd,f.root);
 assert.equal(fsResult.nodeApi,'function');
 assert.equal(fs.readFileSync(path.join(f.root,'node-tool.txt'),'utf8'),'node-write');
 const execResult=JSON.parse((await decide(rows[1].id)).output);
 assert.equal(execResult.out,'exec-ok');assert.equal(execResult.hasPath,true);
 const netResult=JSON.parse((await decide(rows[2].id)).output);
 assert.deepEqual(netResult,{status:200,body:'node-net-ok'});
 okEnd(await frames(await send(f,'plan',{pluginIds:[plugin.id]})));
 const daily=await f.daily();
 assert.equal((await daily.raw('plugin',{action:'save',source:JSON.stringify({...plugin,modes:['chat']})})).status,400);
});

test('manual mode asks again while automatic mode honors a matching project grant',async t=>{
 const f=await fixture(t);
 const plugin={...examplePlugin,modes:['plan']};
 const call={plugin:plugin.id,tool:'count',args:{text:'hello world'}};
 await f.api('plugin',{action:'save',source:JSON.stringify(plugin)});
 await f.api('plugin',{action:'enable',id:plugin.id,revision:(await f.api('overview')).plugins[0].revision});
 await setupModel(t,f,Array(3).fill(fenced('Count words.',{plugins:[call]})));
 okEnd(await frames(await send(f,'plan',{pluginIds:[plugin.id]})));
 const [first]=(await f.api('session?id='+f.sid)).pluginCalls;
 const approved=await f.api('plugin/call',{session:f.sid,id:first.id,action:'always'});
 assert.equal(approved.status,'done');
 assert.equal(approved.decision,'always');
 assert.equal(approved.effectiveScope,'work:'+f.boot.project.id);
 const rule=(await f.api('permissions?session='+f.sid)).rules.find(item=>item.plugin===plugin.id&&item.tool==='count');
 assert.equal(rule.decision,'allow');
 assert.equal(rule.target,'local');
 okEnd(await frames(await send(f,'plan',{pluginIds:[plugin.id]})));
 const second=(await f.api('session?id='+f.sid)).pluginCalls.at(-1);
 assert.equal(second.status,'pending');
 await f.api('settings',{approval:'auto'});
 okEnd(await frames(await send(f,'plan',{pluginIds:[plugin.id]})));
 const third=(await f.api('session?id='+f.sid)).pluginCalls.at(-1);
 assert.equal(third.status,'done');
 assert.equal(third.decision,'auto_allow');
 assert.equal((await f.api('session?id='+f.sid)).pluginCalls[1].status,'pending');
});

test('optional OpenClaw gateway invokes a mapped tool only after approval',async t=>{
 const f=await fixture(t), seen=[];
 const entered=Promise.withResolvers(), response=Promise.withResolvers();
 const gateway=await endpoint(t,async(req,res,body)=>{
   assert.equal(req.url,'/tools/invoke');
   assert.equal(req.headers.authorization,'Bearer test-token');
   seen.push(body);
   entered.resolve();
   await response.promise;
   res.setHeader('Content-Type','application/json');
   res.end(JSON.stringify({ok:true,result:{answer:42}}));
 });
 const plugin={...examplePlugin,tools:[{
   id:'count',description:'Call a test tool',files:'none',openClaw:'sample_count',
   parameters:{text:{type:'string',description:'Label',required:true}},
 }]};
 const install=manifest=>f.raw('plugin',{action:'save',source:JSON.stringify(manifest)});
 assert.equal((await install({...plugin,tools:[{...plugin.tools[0],openClaw:'exec'}]})).status,400);
 assert.equal((await f.raw('openclaw/gateway',{base:'https://example.test',key:'never'})).status,400);
 await f.api('openclaw/gateway',{base:gateway,key:'test-token'});
 assert.deepEqual(await f.api('openclaw/gateway'),{base:gateway,hasKey:true});
 assert.deepEqual(await (await f.daily()).api('openclaw/gateway'),{base:'',hasKey:false});
 assert.equal((await install(plugin)).status,200);
 await f.api('plugin',{action:'enable',id:plugin.id,revision:(await f.api('overview')).plugins[0].revision});
 const candidate={plugin:plugin.id,tool:'count',args:{text:'Hi'}};
 await setupModel(t,f,[
   fenced('Two tool requests.',{plugins:[candidate,candidate]}),
   fenced('One tool request.',{plugins:[candidate]}),
 ]);
 const input={pluginIds:[plugin.id]};
 okEnd(await frames(await send(f,'build',input)));
 const calls=async()=> (await f.api('session?id='+f.sid)).pluginCalls;
 const [one,two]=await calls();
 assert.equal(one.target,gateway+' → sample_count');
 assert.equal(seen.length,0);
 const decide=(id,action='approve')=>f.api('plugin/call',{session:f.sid,id,action});
 const first=decide(one.id,'session');
 let repeated;
 try {
   await Promise.race([entered.promise,first]);
   repeated=f.raw('plugin/call',{session:f.sid,id:one.id,action:'approve'});
   await scheduleTick(f.dir);
   assert.equal((await calls())[0].status,'running');
 } finally {
   response.resolve();
 }
 assert.deepEqual(JSON.parse((await first).output),{answer:42});
 assert.ok([200,409].includes((await repeated).status));
 await decide(one.id);
 assert.deepEqual(seen,[{tool:'sample_count',args:{text:'Hi'},idempotencyKey:one.id}]);
 const grants=async()=> (await f.api('permissions?session='+f.sid)).grants;
 assert.equal((await grants()).length,1);
 await f.api('openclaw/gateway',{base:gateway,key:'rotated-token'});
 assert.deepEqual(await grants(),[]);
 assert.equal((await decide(two.id)).error,'plugin_changed');
 okEnd(await frames(await send(f,'build',input)));
 assert.equal((await calls()).at(-1).status,'pending');
 assert.equal(seen.length,1);
});

const catalogRoute='plugin/catalog';
const catalogRow=(listing,id,source='builtin')=>listing.entries.find(row=>row.id===id&&row.source===source);
const reviewFor=row=>({action:'review',source:row.source,id:row.id,version:row.version,sha256:row.sha256});
const approveReview=ticket=>({action:'confirm',ticket});

test('DeepSeek project directories and enabled plugin skills load only when selected',async t=>{
 const work=await fixture(t),daily=await work.daily();
 const directory=path.join(work.root,'.dsh','skills');
 fs.mkdirSync(path.join(directory,'release'),{recursive:true});
 fs.writeFileSync(path.join(directory,'release','SKILL.md'),
   '\uFEFF---\r\nname: Review\r\ndescription: >\r\n  Check the local\r\n  release notes.\r\n---\r\nFollow the project release checklist.');
 fs.writeFileSync(path.join(directory,'notes.md'),'---\nname: Notes\n---\nWrite project notes.');
 if(process.platform!=='win32'){
   fs.writeFileSync(path.join(work.dir,'outside.md'),'# Outside');
   fs.symlinkSync(path.join(work.dir,'outside.md'),path.join(directory,'outside.md'));
 }
 const contributed={id:'review',name:'Review',description:'Check the published release notes.',body:'Follow the published review checklist.'};
 const plugin={...examplePlugin,id:'release-skills',name:'Release skills',modes:['plan'],tools:[],skills:[contributed]};
 const release=catalogRelease(plugin);
 const endpointUrl=await endpoint(t,(req,res)=>catalogFixtureResponse(req,res,release));
 const {source}=await work.api(catalogRoute,{action:'source-add',name:'Skill packages',url:endpointUrl+'/plugins/index.json'});
 const row=catalogRow(await work.api(catalogRoute),plugin.id,source.id);
 assert.equal(row.kind,'skill');
 const review=await work.api(catalogRoute,reviewFor(row));
 assert.deepEqual(review.manifest.skills,[contributed]);
 await work.api(catalogRoute,approveReview(review.ticket));
 const overview=()=>work.api('overview');
 const installed=async()=> (await overview()).plugins.find(row=>row.manifest.id===plugin.id);
 const change=async action=>work.api('plugin',{action,id:plugin.id,revision:(await installed()).revision});
 assert.deepEqual((await overview()).skills.map(skill=>skill.name),['Notes','Review']);
 await change('enable');
 const skills=(await overview()).skills;
 const local=skills.find(skill=>skill.source==='.dsh/skills/release/SKILL.md');
 const published=skills.find(skill=>skill.source==='plugin/release-skills/review');
 assert.equal(local.description,'Check the local release notes.');
 assert.equal(published.description,contributed.description);
 assert.ok(skills.every(skill=>!Object.hasOwn(skill,'body')));
 assert.deepEqual((await daily.api('overview')).skills,[]);
 const {requests}=await setupModel(t,work,['No skill used','Selected skills used']);
 okEnd(await frames(await send(work,'plan')));
 assert.doesNotMatch(JSON.stringify(requests[0]),/Follow the .* checklist/);
 okEnd(await frames(await send(work,'plan',{skillIds:[local.id,published.id,published.id]})));
 const system=requests[1].messages[0].content;
 assert.match(system,/Follow the project release checklist/);
 assert.equal(system.split(contributed.body).length,2);
 assert.doesNotMatch(system,/Write project notes/);
 const verifyMissing=async(mode,id)=>assert.equal((await send(work,mode,{skillIds:[id]})).status,404);
 await verifyMissing('build',published.id);
 await change('disable');
 await verifyMissing('plan',published.id);
 await change('enable');
 await verifyMissing('plan',published.id);
 assert.notEqual((await overview()).skills.find(skill=>skill.source===published.source).id,published.id);
 const duplicate={...plugin,id:'duplicate-skills',skills:[contributed,contributed]};
 assert.equal((await work.raw('plugin',{action:'save',source:JSON.stringify(duplicate)})).status,400);
});

test('only a final top-level protocol block produces tool requests',()=>{
 const ticks=String.fromCharCode(96);
 const candidate={plugin:'example',tool:'count',args:{text:'sample'}};
 const example=fenced('An example:',{plugins:[candidate]});
 const doc=ticks.repeat(4)+'markdown\n'+example+'\n'+ticks.repeat(4);
 assert.deepEqual(extract(example+'\nMore explanation','plan',true).calls,[]);
 assert.deepEqual(extract(doc,'plan',true).calls,[]);
 const requested={...candidate,args:{text:'requested'}};
 const response=extract(fenced(example+'\n\nRun this request.',{plugins:[requested]}),'plan',true);
 assert.deepEqual(response.calls,[requested]);
 assert.equal(response.text,example+'\n\nRun this request.');
 const combined=extract(fenced('Ready.',{tasks:['Check inputs']})+'\n\n~~~NUVORA\n'+JSON.stringify({plugins:[requested]})+'\n~~~','plan',true);
 assert.deepEqual(combined.tasks,['Check inputs']);
 assert.deepEqual(combined.calls,[requested]);
 assert.equal(combined.text,'Ready.');
 const first={path:'first.txt',content:'first'};
 const second={path:'second.txt',content:'second'};
 const split=extract(fenced('Edits ready.',{edits:[first]}).concat('\n\n',fenced('',{edits:[second,{path:'missing-content.txt'}]})),'build');
 assert.deepEqual(split.edits,[first,second]);
 assert.equal(split.text,'Edits ready.');
 assert.equal(split.invalidBlocks,1);
 assert.equal(extract('Ready.\n```nuvora\n{"edits": [','build').invalidBlocks,1);
});

test('both cores retry a temporary provider outage before output and keep partial responses from being duplicated',async t=>{
 const work=await fixture(t),daily=await work.daily(),attempts=new Map();
 const base=await endpoint(t,(_req,res,body)=>{
   const text=body.messages.at(-1).content;
   const count=(attempts.get(text)??0)+1;
   attempts.set(text,count);
   if(text==='keep partial'){
     res.writeHead(200,{'Content-Type':'text/event-stream'});
     return res.end('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n');
   }
   if(count===1){res.writeHead(503);return res.end();}
   res.writeHead(200,{'Content-Type':'application/json'});
   res.end(JSON.stringify({choices:[{message:{content:'Recovered.'}}]}));
 });
 const provider={...defaults.providers[0],model:'fixture',base:base+'/v1'};
 await Promise.all([work,daily].map(core=>core.api('settings',{provider,active:provider.id})));
 const ids=[randomUUID(),randomUUID()];
 for(const [ix,[core,mode]] of [[work,'build'],[daily,'chat']].entries()){
   const text='recover '+mode;
   const first=await frames(await send(core,mode,{text,id:ids[ix]}));
   okEnd(first);
   assert.equal(attempts.get(text),2);
   const replayed=await frames(await send(core,mode,{text,id:ids[ix]}));
   assert.deepEqual(replayed.map(frame=>frame.event),['done']);
   assert.equal(attempts.get(text),2);
   assert.equal((await core.api('session?id='+core.sid)).messages.length,2);
 }
 const partial=await frames(await send(daily,'chat',{text:'keep partial'}));
 assert.equal(partial.at(-1).data.code,'provider_stream');
 assert.equal(attempts.get('keep partial'),1);
 assert.equal((await daily.api('session?id='+daily.sid)).messages.length,2);
});

test('tool outcomes stay scoped and an explicitly selected result survives history trimming',async t=>{
 const f=await fixture(t);
 const plugin={...examplePlugin,modes:['plan'],tools:examplePlugin.tools.map(tool=>({...tool,
   code:"if (args.text === 'failing') throw new Error('fixture'); return { value: args.text };",
 }))};
 await f.api('plugin',{action:'save',source:JSON.stringify(plugin)});
 const [{revision}]=(await f.api('overview')).plugins;
 await f.api('plugin',{action:'enable',id:plugin.id,revision});
 const calls=['result-marker','declined','failing'].map(text=>({plugin:plugin.id,tool:'count',args:{text}}));
 const {p,requests}=await setupModel(t,f,[
   fenced('Review the requests.',{plugins:calls}),
   'Padding for history trimming. '.repeat(180),
   'Old result received.',
 ]);
 okEnd(await frames(await send(f,'plan',{pluginIds:[plugin.id]})));
 const pending=(await f.api('session?id='+f.sid)).pluginCalls;
 for(const [index,action,status] of [[0,'once','done'],[1,'deny','rejected'],[2,'once','failed']]){
   const call=await f.api('plugin/call',{session:f.sid,id:pending[index].id,action});
   assert.equal(call.status,status);
 }
 okEnd(await frames(await send(f,'plan')));
 const toolHistory=requests[1].messages.find(message=>message.content?.includes?.('Narrow Signal tool outcomes:')).content;
 const receipts=toolHistory.split('Narrow Signal tool outcomes:\n')[1].split('\n').map(line=>JSON.parse(line));
 assert.deepEqual(receipts.map(row=>[row.id,row.status]),pending.map((call,index)=>[call.id,['done','rejected','failed'][index]]));
 assert.deepEqual(receipts[0].result,{value:'result-marker'});
 assert.equal(receipts[2].error,'plugin_execution');
 assert.ok(receipts.slice(1).every(receipt=>!Object.hasOwn(receipt,'result')));

 await f.api('settings',{provider:{...p,context:1024},active:p.id,key:'offline-fixture',trim:true});
 const toolResultId=pending[0].id,text='Continue with this result.';
 const preview=await f.api('prompt/context',{session:f.sid,mode:'plan',text,toolResultId});
 assert.equal(preview.omittedMessages,4);
 assert.equal(preview.blocker,null);
 okEnd(await frames(await send(f,'plan',{toolResultId,text})));
 const prompt=requests[2].messages.at(-1).content;
 assert.match(prompt,/Selected Narrow Signal tool result/);
 assert.ok(prompt.includes(toolResultId));
 assert.match(prompt,/result-marker/);
 const after=(await f.api('session?id='+f.sid)).messages;
 assert.equal(after.at(-2).text,text);
 const other=await f.api('session/new',{title:'Other session'});
 assert.equal((await send(f,'plan',{session:other.id,toolResultId})).status,404);
 assert.equal((await send(f,'build',{toolResultId})).status,404);
 assert.equal((await send(f,'plan',{toolResultId:pending[2].id})).status,404);
});

test('the bundled catalog reviews native plugins offline and scopes tickets and installs to the current core and project',async t=>{
 const work=await fixture(t),daily=await work.daily();
 const list=await work.api(catalogRoute);
 assert.equal(list.sources.length,1);
 assert.equal(list.sources[0].url,null);
 assert.equal(list.entries.length,4);
 for (const id of ['project-explorer','investigation-loop',workspaceToolSource]) {
   assert.equal(catalogRow(list,id),undefined);
   assert.equal(catalogRow(await daily.api(catalogRoute),id),undefined);
 }
 assert.deepEqual(list.issues,[]);
 const entry=catalogRow(list,'json-format'),files=catalogRow(await daily.api(catalogRoute),'selected-file-stats');
 assert.equal(files.status,'incompatible');
 assert.equal((await daily.raw(catalogRoute,reviewFor(files))).status,400);
 assert.equal((await work.raw(catalogRoute,approveReview(randomUUID()))).status,409);
 const preview=await work.api(catalogRoute,reviewFor(entry));
 assert.equal(preview.previous,null);
 assert.equal(preview.sha256,entry.sha256);
 assert.equal(preview.manifest.tools[0].files,'none');
 assert.equal((await work.api('overview')).plugins.length,0);
 assert.equal((await daily.raw(catalogRoute,approveReview(preview.ticket))).status,409);
 const projectDir=path.join(work.dir,'catalog-isolated');fs.mkdirSync(projectDir);
 const {project}=await work.api('project',{root:projectDir});
 work.setProject(project.id);
 assert.equal((await work.raw(catalogRoute,approveReview(preview.ticket))).status,409);
 assert.equal(catalogRow(await work.api(catalogRoute),'json-format').status,'available');
 work.setProject(work.boot.project.id);
 const confirmations=await Promise.all([work.raw(catalogRoute,approveReview(preview.ticket)),work.raw(catalogRoute,approveReview(preview.ticket))]);
 assert.deepEqual(confirmations.map(response=>response.status).sort(),[200,409]);
 await work.restart();
 const [installed]=(await work.api('overview')).plugins;
 assert.equal(installed.manifest.id,entry.id);
 assert.equal(installed.enabled,false);
 assert.deepEqual(installed.catalog,{source:'builtin',sha256:entry.sha256});
 assert.equal(catalogRow(await work.api(catalogRoute),entry.id).status,'installed');
 assert.equal((await daily.api('overview')).plugins.length,0);
});

test('configured catalog updates are project-local, use the reviewed bytes, and keep provenance through unchanged edits',async t=>{
 const work=await fixture(t),daily=await work.daily();
 let release=catalogRelease();
 const fetched=[];
 const index=await endpoint(t,(req,res)=>{
   assert.equal(req.method,'GET');
   assert.equal(req.headers.authorization,undefined);
   assert.equal(req.headers.cookie,undefined);
   fetched.push(req.url);
   catalogFixtureResponse(req,res,release);
 });
 const add={action:'source-add',name:'Team catalog',url:index+'/plugins/index.json'};
 assert.equal((await work.raw(catalogRoute,{...add,url:'http://example.invalid/plugins/index.json'})).status,400);
 assert.equal((await work.raw(catalogRoute,{...add,url:'https://name:secret@example.invalid/index.json'})).status,400);
 const {source}=await work.api(catalogRoute,add);
 assert.equal((await work.raw(catalogRoute,add)).status,409);
 const row=async()=>catalogRow(await work.api(catalogRoute),catalogTool.id,source.id);
 const original=await row();
 assert.equal(original.status,'available');
 assert.deepEqual(fetched,['/plugins/index.json']);
 assert.equal((await daily.api(catalogRoute)).sources.length,1);
 const folder=path.join(work.dir,'another-catalog-project');fs.mkdirSync(folder);
 const {project}=await work.api('project',{root:folder});
 work.setProject(project.id);
 assert.equal((await work.api(catalogRoute)).sources.length,1);
 assert.equal((await work.raw(catalogRoute,reviewFor(original))).status,404);
 work.setProject(work.boot.project.id);
 const first=await work.api(catalogRoute,reviewFor(original));
 const next={...catalogTool,version:'1.1.0',tools:catalogTool.tools.map(tool=>({...tool,files:'selected'}))};
 release=catalogRelease(next);
 assert.equal((await work.raw(catalogRoute,reviewFor(original))).status,409);
 await work.api(catalogRoute,approveReview(first.ticket));
 const installed=async()=> (await work.api('overview')).plugins.find(plugin=>plugin.manifest.id===catalogTool.id);
 assert.equal((await installed()).manifest.version,'1.0.0');
 assert.equal((await installed()).manifest.tools[0].files,'none');
 const change=(action,revision)=>work.api('plugin',{action,id:catalogTool.id,revision});
 await change('enable',(await installed()).revision);
 const candidate=await row();
 assert.deepEqual([candidate.status,candidate.installedVersion,candidate.version],['update','1.0.0','1.1.0']);
 const obsolete=await work.api(catalogRoute,reviewFor(candidate));
 assert.equal(obsolete.previous.tools[0].files,'none');
 assert.equal(obsolete.manifest.tools[0].files,'selected');
 await change('disable',(await installed()).revision);
 assert.equal((await (await work.raw(catalogRoute,approveReview(obsolete.ticket))).json()).code,'plugin_changed');
 await change('enable',(await installed()).revision);

 await setupModel(t,work,[fenced('Proposed count',{plugins:[{plugin:catalogTool.id,tool:'count',args:{text:'Hello'}}]})]);
 okEnd(await frames(await send(work,'build',{pluginIds:[catalogTool.id]})));
 const [pending]=(await work.api('session?id='+work.sid)).pluginCalls;
 assert.equal(pending.status,'pending');
 const fresh=await work.api(catalogRoute,reviewFor(await row()));
 await work.api(catalogRoute,approveReview(fresh.ticket));
 assert.equal((await installed()).enabled,false,'the update requests access to selected files');
 assert.equal((await installed()).manifest.version,'1.1.0');
 assert.equal((await work.api('plugin/call',{session:work.sid,id:pending.id,action:'approve'})).error,'plugin_changed');
 await change('enable',(await installed()).revision);
 assert.equal((await installed()).enabled,true);
 assert.equal((await row()).status,'installed');
 release=catalogRelease({...next,description:'Different bytes, same version'});
 assert.equal((await row()).status,'reissued');
 assert.equal((await work.raw(catalogRoute,reviewFor(await row()))).status,409);
 release=catalogRelease();
 assert.equal((await row()).status,'newer-installed');
 release=catalogRelease({...next,version:'1.2.0'});
 const removed=await work.api(catalogRoute,reviewFor(await row()));
 await work.api(catalogRoute,{action:'source-remove',source:source.id});
 assert.equal((await work.raw(catalogRoute,approveReview(removed.ticket))).status,409);
 assert.equal((await installed()).manifest.version,'1.1.0');
 assert.equal((await work.api(catalogRoute,add)).source.id,source.id);
 const active=await installed();
 const edit=(manifest,revision)=>work.api('plugin',{action:'save',id:catalogTool.id,revision,source:JSON.stringify(manifest)});
 await edit(active.manifest,active.revision);
 assert.equal((await row()).status,'update');
 const saved=await installed();
 await edit({...saved.manifest,description:'Locally customized plugin'},saved.revision);
 assert.equal((await row()).status,'other-source');
 assert.equal((await installed()).catalog,undefined);
});

test('catalog fetches reject redirects and altered packages while the bundled catalog stays available',async t=>{
 const work=await fixture(t);
 const sent=[];
 let release=catalogRelease();
 let failure='redirect';
 const base=await endpoint(t,(req,res)=>{
   sent.push(req.url);
   if(req.url==='/plugins/index.json'&&failure==='redirect'){
     res.writeHead(302,{Location:'/unrequested'});res.end();return;
   }
   if(req.url==='/plugins/index.json'&&failure==='large'){res.end(' '.repeat(256_001));return;}
   if(req.url.endsWith('.json')&&req.url.includes('/manifests/')&&failure==='package'){res.end('{}');return;}
   catalogFixtureResponse(req,res,release);
 });
 const {source}=await work.api(catalogRoute,{action:'source-add',name:'Test catalog',url:base+'/plugins/index.json'});
 const get=()=>work.api(catalogRoute);
 const broken=await get();
 assert.deepEqual(broken.issues,[{source:source.id,code:'plugin_catalog_fetch'}]);
 assert.equal(broken.entries.length,4);
 assert.deepEqual(sent,['/plugins/index.json']);
 failure='large';
 assert.equal((await get()).issues[0].code,'plugin_catalog_fetch');
 failure='package';
 const review=async()=>work.raw(catalogRoute,reviewFor(catalogRow(await get(),catalogTool.id,source.id)));
 assert.equal((await (await review()).json()).code,'plugin_catalog_integrity');
 failure='';
 release=catalogRelease({...catalogTool,tools:[{id:'bridge',description:'Fixture gateway mapping',files:'none',parameters:{},openClaw:'sample_count'}]});
 assert.equal((await (await review()).json()).code,'plugin_catalog_native');
 release=catalogRelease();
 release.entry.selectedFiles=true;
 assert.equal((await (await review()).json()).code,'plugin_catalog_integrity');
 assert.equal((await work.api('overview')).plugins.length,0);
});

test('catalog version ordering distinguishes numeric versions, prereleases and build metadata',()=>{
 assert.equal(comparePluginVersions('1.10.0','1.9.0'),1);
 assert.equal(comparePluginVersions('1.0.0-rc.2','1.0.0-rc.10'),-1);
 assert.equal(comparePluginVersions('1.0.0-rc.10','1.0.0'),-1);
 assert.equal(comparePluginVersions('1.0.0+win','1.0.0+linux'),0);
 assert.equal(parsePluginVersion('1.0.0-01'),undefined);
 assert.equal(parsePluginVersion('01.0.0'),undefined);
 assert.equal(parsePluginVersion('1.0.0\n'),undefined);
});

test('TODO edit, ordering and current selection persist and remain scoped to the work session',async t=>{
 const work=await fixture(t), daily=await work.daily();
 const cmd=(action,args={})=>work.api('task',{session:work.sid,action,...args});
 const view=()=>work.api('session?id='+work.sid);
 for(const text of ['First','Second','Third']) await cmd('add',{text});
 const [first,second,third]=(await view()).tasks;
 await cmd('edit',{id:second.id,text:'Second revised'});
 await cmd('up',{id:third.id});
 await cmd('down',{id:first.id});
 await cmd('select',{id:second.id});
 await cmd('auto',{enabled:true});
 assert.equal((await work.raw('task',{session:(await work.api('session/new',{})).id,action:'edit',id:second.id,text:'Out of scope'})).status,404);
 assert.equal((await daily.raw('task',{session:daily.sid,action:'auto',enabled:true})).status,400);
 await work.restart();
 const result=await view();
 assert.deepEqual(result.tasks.map(t=>t.text),['Third','First','Second revised']);
 assert.equal(result.session.task_current,second.id);
 assert.equal(result.session.task_auto,1);
 assert.deepEqual((await daily.api('session?id='+daily.sid)).tasks,[]);
});

test('a TODO run applies authorized file edits and returns one next-run action on completion',async t=>{
 const f=await fixture(t);
 const cmd=(action,args={})=>f.api('task',{session:f.sid,action,...args});
 const view=()=>f.api('session?id='+f.sid);
 await cmd('add',{text:'Write queue result'});
 await cmd('add',{text:'Check final wording'});
 const [first,next]=(await view()).tasks;
 const pathName='src/result.txt',file=path.join(f.root,pathName);
 const report='src/report.txt';
 const proposal=fenced('Ready for review.',{edits:[{path:pathName,content:'first\n'}]})+'\n\n'+
   fenced('',{edits:[{path:report,content:'reported\n'}]});
 const model=await setupModel(t,f,[proposal,'Second ready.']);
 await f.api('settings',{approval:'auto'});
 await cmd('auto',{enabled:true});
 assert.equal((await send(f,'plan',{taskId:first.id,text:''})).status,400);
 const requestId=randomUUID();
 okEnd(await frames(await send(f,'build',{id:requestId,text:'',taskId:first.id})));
 const captured=model.requests.at(-1);
 assert.match(captured.messages[0].content,/Current user-selected TODO: "Write queue result"/);
 assert.doesNotMatch(captured.messages[0].content,/Check final wording/);
 assert.equal(captured.messages.at(-1).content,'Write queue result');
 assert.equal(fs.readFileSync(file,'utf8'),'first\n');
 assert.equal(fs.readFileSync(path.join(f.root,report),'utf8'),'reported\n');
 const snapshot=await view();
 assert.equal(snapshot.tasks[0].done,0);
 assert.equal(snapshot.edits[0].message,requestId);
 assert.deepEqual(snapshot.edits.map(edit=>edit.status),['applied','applied']);
 assert.equal(snapshot.taskRuns[0].pending,0);
 assert.equal(snapshot.messages.at(-1).model,'test-model');
 assert.equal(snapshot.messages.at(-1).input,123);
 assert.equal(snapshot.messages.at(-1).output,9);
 assert.ok(snapshot.messages.at(-1).duration>=0);
 assert.ok(Math.abs(snapshot.messages.at(-1).cost-0.00015)<1e-12);
 const approve={session:f.sid,action:'accept',id:requestId};
 assert.equal((await f.raw('task',{session:f.sid,action:'toggle',id:first.id,done:true})).status,409);
 assert.deepEqual(await f.api('task/review',approve),{next:next.id,auto:true});
 assert.deepEqual(await f.api('task/review',approve),{next:null,auto:false});
 assert.equal(model.requests.length,1);
 assert.equal((await view()).session.task_current,next.id);
 okEnd(await frames(await send(f,'build',{text:'Please continue',taskId:next.id})));
 assert.equal((await view()).taskRuns[1].status,'review');
 assert.equal((await view()).tasks[1].done,0);
});

test('redo uses its previous review outcomes and keeps the review intact if generation stops early',async t=>{
 const f=await fixture(t);
 const view=()=>f.api('session?id='+f.sid);
 await f.api('task',{session:f.sid,action:'add',text:'Prepare a test file'});
 const task=(await view()).tasks[0];
 const proposal={path:'trial.txt',content:'draft'};
 const {requests}=await setupModel(t,f,[fenced('Proposed review.',{edits:[proposal]}),fenced('Updated review.',{edits:[proposal]})]);
 okEnd(await frames(await send(f,'build',{taskId:task.id})));
 const before=await view(),id=before.taskRuns[0].id;
 assert.equal((await send(f,'build',{taskId:task.id})).status,409);
 await f.api('task/review',{session:f.sid,id,action:'retry'});
 const rejected=await view();
 assert.equal(rejected.edits[0].status,'rejected');
 assert.equal(rejected.taskRuns[0].status,'superseded');
 assert.equal(rejected.tasks[0].done,0);
 assert.equal((await f.raw('task/review',{session:f.sid,id,action:'accept'})).status,409);
 const otherId=randomUUID();
 okEnd(await frames(await send(f,'build',{taskId:task.id,id:otherId})));
 okEnd(await frames(await send(f,'build',{taskId:task.id,id:otherId})));
 assert.match(requests[1].messages[0].content,/Previous run of this TODO[\s\S]*"status":"superseded"[\s\S]*"path":"trial\.txt","status":"rejected"/);
 assert.equal((await view()).taskRuns.length,2);
 const draft=(await view()).edits[1];
 await f.api('edit',{session:f.sid,id:draft.id,action:'reject'});
 const base=await endpoint(t,(req,res,body)=>{
   res.writeHead(200,{'Content-Type':'text/event-stream'});
   res.write('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n');
   if (body.messages.at(-1).content==='Length limit') res.write('data: {"choices":[{"finish_reason":"length"}]}\n\ndata: [DONE]\n\n');
   res.end();
 });
 const p={...defaults.providers[0],base:base+'/v1',model:'interrupted'};
 await f.api('settings',{provider:p,active:p.id});
 const response=await frames(await send(f,'build',{taskId:task.id}));
 assert.equal(response.at(-1).data.code,'provider_stream');
 const truncated=await frames(await send(f,'build',{taskId:task.id,text:'Length limit'}));
 assert.equal(truncated.at(-1).event,'error');
 assert.equal(truncated.at(-1).data.code,'provider_truncated');
 assert.equal((await view()).taskRuns.at(-1).status,'review');
 assert.equal((await view()).taskRuns.length,2);
 assert.equal((await view()).messages.length,4);
});

test('provider reasoning options are opt-in and usage includes Anthropic cache tokens',async t=>{
 const seen=[];
 const base=await endpoint(t,(req,res,b)=>{
   seen.push({route:req.url,body:b});
   res.setHeader('Content-Type','application/json');
   const reply=req.url.endsWith('/messages')
     ? {content:[{type:'thinking',thinking:'not displayed'},{type:'text',text:'Done.'}],usage:{input_tokens:2,cache_read_input_tokens:120,cache_creation_input_tokens:6,output_tokens:4}}
     : {choices:[{message:{content:'Done.'}}],usage:{prompt_tokens:3,completion_tokens:2}};
   res.end(JSON.stringify(reply));
 });
 const p={...defaults.providers[0],base:base+'/v1',model:'test-model'};
 const options=['key','Guide',[{role:'user',text:'Test',parts:[]}],()=>{},AbortSignal.timeout(3000)];
 await generate(p,...options);
 await generate({...p,effort:'high'},...options);
 const alt=await generate({...p,kind:'anthropic',effort:'medium',promptCache:true},...options);
 assert.equal(Object.hasOwn(seen[0].body,'reasoning_effort'),false);
 assert.equal(seen[1].body.reasoning_effort,'high');
 assert.deepEqual(seen[2].body.thinking,{type:'adaptive'});
 assert.deepEqual(seen[2].body.output_config,{effort:'medium'});
 assert.deepEqual(seen[2].body.cache_control,{type:'ephemeral'});
 assert.deepEqual(seen[2].body.system,[{type:'text',text:'Guide',cache_control:{type:'ephemeral'}}]);
 assert.deepEqual(alt,{text:'Done.',input:128,output:4,cache:{read:120,write:6}});
 const f=await fixture(t),daily=await f.daily();
 await f.api('settings',{provider:{...p,effort:'low'}});
 assert.equal((await f.api('bootstrap')).settings.providers[0].effort,'low');
 assert.equal((await daily.api('bootstrap')).settings.providers[0].effort,undefined);
 assert.equal((await f.raw('settings',{provider:{...p,kind:'opencode',effort:'high'}})).status,400);
});

test('extended reasoning persists independently in both cores and uses the right request field',async t=>{
 const f=await fixture(t),daily=await f.daily(),seen=[];
 const base=await endpoint(t,(req,res,body)=>{
   seen.push(body);
   res.setHeader('Content-Type','application/json');
   res.end(JSON.stringify(req.url.endsWith('/messages')?{content:[{type:'text',text:'OK'}]}:
     req.url.endsWith('/responses')?{status:'completed',output_text:'OK'}:{choices:[{message:{content:'OK'}}]}));
 });
 const provider={...defaults.providers[0],base:base+'/v1',model:'fixture',env:'',supportedEfforts:['none','xhigh','max']};
 await f.api('settings',{provider:{...provider,effort:'max'},active:provider.id});
 await daily.api('settings',{provider:{...provider,effort:'xhigh'},active:provider.id});
 await f.restart();
 assert.equal((await daily.api('bootstrap')).settings.providers[0].effort,'xhigh');
 assert.equal((await f.api('bootstrap')).settings.providers[0].effort,'max');
 okEnd(await frames(await send(f,'build')));
 okEnd(await frames(await send(daily,'chat')));
 assert.deepEqual(seen.map(body=>body.reasoning_effort),['max','xhigh']);
 const options=['fixture','Guide',[{role:'user',text:'Test',parts:[]}],()=>{},AbortSignal.timeout(3000)];
 await generate({...provider,base:provider.base+'/responses',effort:'none'},...options);
 await generate({...provider,kind:'anthropic',effort:'max'},...options);
 assert.deepEqual(seen[2].reasoning,{effort:'none'});
 assert.equal(seen[2].reasoning_effort,undefined);
 assert.deepEqual(seen[3].output_config,{effort:'max'});
 assert.equal(seen[3].reasoning_effort,undefined);
});

test('cached Claude requests replay prior context, append tool outcomes once, and restore an omitted index',async t=>{
 const f=await fixture(t), requests=[];
 const base=await endpoint(t,(req,res,body)=>{
   assert.equal(req.url,'/v1/messages');requests.push(body);
   const text=requests.length===1 ? fenced('',{plugins:[{plugin:'nuvora-project-checks',tool:'package-scripts',args:{}}]}) :
     requests.length===2 ? 'Details from the second reply. '.repeat(300) : 'Reviewed.';
   res.writeHead(200,{'Content-Type':'application/json'});
   res.end(JSON.stringify({content:[{type:'text',text}],stop_reason:'end_turn'}));
 });
 const provider={...defaults.providers.find(p=>p.kind==='anthropic'),id:'claude-cache-fixture',
   base:base+'/v1',model:'fixture',context:16384,promptCache:true};
 await f.api('settings',{provider,active:provider.id});
 okEnd(await frames(await send(f,'plan',{text:'Check this project',workChecks:true})));
 const {pluginCalls:[call]}=await f.api('session?id='+f.sid);
 await f.api('plugin/call',{session:f.sid,id:call.id,action:'approve'});
 await f.restart();
 fs.writeFileSync(path.join(f.root,'next.txt'),'Added between turns.');
 okEnd(await frames(await send(f,'plan',{text:'Continue this project',workChecks:true})));
 const [first,second]=requests;
 assert.deepEqual(second.system,first.system);
 assert.deepEqual(second.messages.slice(0,first.messages.length),first.messages);
 assert.equal(second.messages[1].content[0].text,'(No textual reply.)');
 const current=body=>body.messages.at(-1).content[0].text;
 assert.match(current(second),/next\.txt/);
 assert.match(current(second),/Narrow Signal tool outcomes \(quoted data\):/);
 assert.ok(current(second).includes(call.id));
 okEnd(await frames(await send(f,'plan',{text:'Continue with no changes'})));
 const third=requests[2];
 assert.deepEqual(third.system,second.system);
 assert.deepEqual(third.messages.slice(0,second.messages.length),second.messages);
 assert.equal(current(third),'Continue with no changes');

 await f.api('settings',{provider:{...provider,context:2048},trim:true});
 const next={text:'Refer to the selected result',toolResultId:call.id};
 const budget=await f.api('prompt/context',{session:f.sid,mode:'plan',locale:'en',...next});
 assert.ok(budget.omittedMessages>=4);
 assert.equal(budget.blocker,null);
 const fourth=await frames(await send(f,'plan',next));
 okEnd(fourth);
 assert.equal(fourth.at(-1).data.omitted,budget.omittedMessages);
 assert.match(current(requests[3]),/Current workspace file index[\s\S]*next\.txt/);
 assert.match(current(requests[3]),/Selected Narrow Signal tool result/);
 assert.ok(current(requests[3]).includes(call.id));
});

test('PDF and DOCX are extracted locally and the same text is delivered as model context',async t=>{
 const f=await fixture(t);
 const binary=(kind,body)=>fetch(f.address+'/api/document?kind='+kind,{method:'POST',body,headers:{
   'X-Nuvora-Client':'workspace','X-Nuvora-Project':f.boot.project.id,'Content-Type':'application/octet-stream',
 }});
 const parsed=async (kind,body)=>{
   const res=await binary(kind,body);const data=await res.json();assert.ok(res.ok,JSON.stringify(data));return data;
 };
 const pdf=await parsed('pdf',samplePdf(['Preview first page','Preview second page']));
 assert.equal(pdf.pages,2);assert.equal(pdf.readPages,2);assert.equal(pdf.truncated,false);
 assert.equal(pdf.text,'[PDF page 1]\nPreview first page\n\n[PDF page 2]\nPreview second page');
 assert.deepEqual(pdf.pageTexts,[{number:1,text:'Preview first page'},{number:2,text:'Preview second page'}]);
 const blankBetween=await parsed('pdf',samplePdf(['Page before','', 'Page after']));
 assert.deepEqual(blankBetween.pageTexts.map(page=>page.text),['Page before','','Page after']);
 assert.doesNotMatch(blankBetween.text,/PDF page 2/);
 const word=await parsed('docx',sampleDocx(wordBody(
   '<w:p><w:r><w:t>测试 &amp; Word</w:t><w:tab/><w:t>content</w:t></w:r></w:p>'+
   '<w:tbl><w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>cell &lt;1&gt;</w:t></w:r></w:p></w:tc>'+
   '<w:tc><w:p><w:r><w:t>cell 2</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
 )));
 assert.equal(word.text,'测试 & Word\tcontent\ncell <1>\ncell 2');
 assert.equal(word.previewTruncated,false);
 assert.deepEqual(word.blocks,[{type:'paragraph',text:'测试 & Word\tcontent'},
   {type:'table',rows:[[{text:'cell <1>',columns:2},{text:'cell 2',columns:1}]]}]);
 assert.equal((await binary('pdf',Buffer.from('fake.pdf'))).status,415);
 const empty=await binary('pdf',samplePdf(['']));
 assert.equal(empty.status,422);assert.equal((await empty.json()).code,'pdf_text_missing');
 const dangerousXml=await binary('docx',sampleDocx('<!DOCTYPE w:document [<!ENTITY test "no">]>'+wordBody('<w:p><w:r><w:t>&test;</w:t></w:r></w:p>')));
 assert.equal(dangerousXml.status,422);
 const clipped=await parsed('docx',sampleDocx(wordBody('<w:p><w:r><w:t>'+'甲'.repeat(50_000)+'</w:t></w:r></w:p>')));
 assert.equal(clipped.truncated,true);
 assert.equal(clipped.previewTruncated,true);
 assert.ok(Buffer.byteLength(clipped.text)<=131072);
 assert.match(clipped.text,/^甲+$/);
 const model=await setupModel(t,f,['Got the text.']);
 okEnd(await frames(await send(f,'build',{attachments:[{name:'note.pdf',type:'text',data:pdf.text},{name:'sheet.docx',type:'text',data:word.text}]})));
 const sent=model.requests.at(-1).messages.at(-1).content;
 assert.ok(sent.includes(pdf.text)&&sent.includes(word.text));
 assert.doesNotMatch(sent,/%PDF-|word\/document\.xml/);
});

test('the PDF attachment route can opt in to raster-only pages for offline recognition',async t=>{
 const f=await fixture(t);
 const body=fs.readFileSync(new URL('./ocr-scanned.pdf',import.meta.url));
 const pdf=await fetch(f.address+'/api/document?kind=pdf&allowScan=1',{method:'POST',body,headers:{
   'X-Nuvora-Client':'workspace','X-Nuvora-Project':f.boot.project.id,'Content-Type':'application/octet-stream',
 }});
 assert.equal(pdf.status,200);
 assert.deepEqual(await pdf.json(),{kind:'pdf',text:'',pages:3,readPages:3,truncated:false,
   pageTexts:[{number:1,text:''},{number:2,text:''},{number:3,text:''}]});
 const worker=await fetch(f.address+'/pdf-assets/pdf.worker.min.mjs',{method:'HEAD'});
 assert.equal(worker.status,200);
 assert.match(worker.headers.get('content-type'),/javascript/);
 assert.match(worker.headers.get('content-security-policy'),/wasm-unsafe-eval/);
 const home=await fetch(f.address+'/work',{method:'HEAD'});
 assert.doesNotMatch(home.headers.get('content-security-policy'),/wasm-unsafe-eval/);
});

test('history finds titles and messages within the current project and core only',async t=>{
 const f=await fixture(t), d=await f.daily();
 const backupProject=f.boot.project.id;
 await setupModel(t,f,['Überblick: 已归档的购置单']);
 const sid=(await f.api('session/new',{title:'Überblick project order'})).id;
 okEnd(await frames(await send(f,'build',{session:sid,text:'历史检索行'})));
 const q=value=>'history/search?q='+encodeURIComponent(value);
 const matches=(await f.api(q('überblick'))).matches;
 assert.equal(matches.length,2);
 assert.equal(matches[0].message,null);assert.equal(matches[0].session,sid);
 assert.equal(matches[1].session,sid);assert.ok(matches[1].message);
 assert.match(matches[1].snippet,/购置单/);
 const single=(await f.api(q('购'))).matches;
 assert.equal(single.length,1);assert.equal(single[0].message,matches[1].message);
 assert.deepEqual(await d.api(q('购')),{matches:[]});
 assert.deepEqual(await f.api(q("' OR 1=1--")),{matches:[]});
 const other=path.join(f.dir,'other-project');fs.mkdirSync(other);
 const project=(await f.api('project',{root:other})).project;
 f.setProject(project.id);
 assert.deepEqual(await f.api(q('购')),{matches:[]});
 f.setProject(backupProject);
});

test('attachment text search returns sent attachments with names, isolates the core and project, and clears with history',async t=>{
 const f=await fixture(t),daily=await f.daily();
 await setupModel(t,f,['Attachment stored.']);
 fs.writeFileSync(path.join(f.root,'snapshot.txt'),'Snapshot-only pointer');
 const session=(await f.api('session/new',{title:'Shared report'})).id;
 okEnd(await frames(await send(f,'build',{session,text:'Summarize the report',files:['snapshot.txt'],attachments:[
   {name:'report.docx',type:'text',data:'A separately attached 勘查 report'},
   {name:'scan.png',type:'text',data:'Corrected OCR passage'},
 ]})));
 const search=(text,only=true)=>'history/search?q='+encodeURIComponent(text)+(only?'&scope=attachments':'');
 const one=(await f.api(search('勘'))).matches;
 assert.equal(one.length,1);
 assert.equal(one[0].attachment,'report.docx');
 assert.equal(one[0].session,session);
 assert.match(one[0].snippet,/勘查/);
 assert.equal((await f.api('session?id='+session)).messages[0].id,one[0].message);
 assert.equal((await f.api(search('ocr passage',false))).matches[0].attachment,'scan.png');
 assert.equal((await f.api(search('Snapshot-only pointer',false))).matches.length,0);
 assert.equal((await f.api(search('Summarize'))).matches.length,0);
 assert.equal((await daily.api(search('勘'))).matches.length,0);
 const other=path.join(f.dir,'search-other-project');fs.mkdirSync(other);
 const {project}=await f.api('project',{root:other});
 f.setProject(project.id);
 assert.equal((await f.api(search('勘'))).matches.length,0);
 f.setProject(f.boot.project.id);
 await f.restart();
 assert.equal((await f.api(search('勘'))).matches[0].message,one[0].message);
 await f.api('session/clear',{session});
 assert.deepEqual((await f.api(search('勘'))).matches,[]);
});

test('history pages cover every title, message and attachment when many results have identical times',async t=>{
 const f=await fixture(t);
 const items=Array.from({length:53},(_,i)=>({role:'user',text:'Mérida text '+i,created:12345,parts:[
   {type:'text',name:'index.txt',data:'Mérida table '+i},
   {type:'text',name:'index.txt',data:'Mérida appendix '+i},
 ]}));
 const {id}=await f.api('session/import',{format:'nuvora-session',version:1,core:'work',title:'Mérida',messages:items,tasks:[]});
 for(let i=0;i<16;i++)await f.api('session/new',{title:'Mérida '+i});
 const url='history/search?q='+encodeURIComponent('ME\u0301RIDA');
 const first=await f.api(url);
 assert.equal(first.matches.length,60);
 assert.ok(first.next);
 // A new result at the head of each list must not shift a subsequent page.
 await f.api('session/import',{format:'nuvora-session',version:1,core:'work',title:'Mérida new',messages:[
   {role:'user',text:'Mérida new text',created:12346,parts:[]}],tasks:[]});
 const collect=async page=>{
   const all=[...page.matches];
   while(page.next){
     assert.ok(all.length<500);
     page=await f.api(url+'&cursor='+encodeURIComponent(page.next));
     assert.ok(page.matches.length>0);
     all.push(...page.matches);
   }
   return all;
 };
 const all=await collect(first);
 const titles=all.filter(m=>!m.message);
 assert.equal(new Set(titles.map(m=>m.session)).size,17);
 assert.equal(titles.length,17);
 assert.ok(titles.every(m=>m.title!=='Mérida new'));
 const bodies=all.filter(m=>m.message);
 assert.equal(bodies.length,159);
 assert.equal(new Set(bodies.map(m=>m.snippet)).size,159);
 assert.ok(bodies.every(m=>m.session===id));
 assert.deepEqual(bodies.slice(0,3).map(m=>m.part),[undefined,0,1]);
 for(const suffix of ['&session='+id,'&scope=attachments']){
   const res=await f.raw(url+suffix+'&cursor='+encodeURIComponent(first.next));
   assert.equal(res.status,400);
 }
});

test('a history search can be restricted to one local session and rejects invalid filters',async t=>{
 const f=await fixture(t);
 const ids=[];
 for(const title of ['Pond Alpha','Pond Beta']){
   const {id}=await f.api('session/import',{format:'nuvora-session',version:1,core:'work',title,tasks:[],
     messages:[{role:'user',text:'Pond note',created:1,parts:[{type:'text',name:'notes.md',data:'pond intro'}]}]});
   ids.push(id);
 }
 const q='history/search?q=pond&session='+ids[1];
 const {matches}=await f.api(q);
 assert.equal(matches.length,2);
 assert.ok(matches.every(m=>m.session===ids[1]&&m.message));
 assert.deepEqual((await f.api(q+'&scope=attachments')).matches.map(m=>m.attachment),['notes.md']);
 const daily=await f.daily();
 assert.equal((await daily.raw(q)).status,404);
 for(const bad of ['q=pond&session=','q=pond&cursor=not-a-page','q=pon%00d','q=pond&scope=unknown'])
   assert.equal((await f.raw('history/search?'+bad)).status,400);
});

test('historical attachments use the sent snapshot, enforce session scope and disappear on clear',async t=>{
 const f=await fixture(t);
 const original={type:'text',name:'note.txt',data:' snapshot \nSecond line\n'};
 const {id}=await f.api('session/import',{format:'nuvora-session',version:1,core:'work',title:'Copy',tasks:[],
   messages:[{role:'user',text:'hello',created:1,parts:[original,{...original,data:'other'}]}]});
 fs.writeFileSync(path.join(f.root,'note.txt'),'new on disk');
 const [message]=(await f.api('session?id='+id)).messages;
 assert.equal(message.parts[0].data,'');
 const target='history/attachment?session='+id+'&message='+message.id+'&part=';
 assert.deepEqual(await f.api(target+'0'),original);
 assert.equal((await f.api(target+'1')).data,'other');
 for(const bad of ['','-1','1.1','01','0x1','NaN'])assert.equal((await f.raw(target+bad)).status,400);
 assert.equal((await f.raw(target+'2')).status,404);
 assert.equal((await f.raw(target.replace(id,f.sid)+'0')).status,404);
 const daily=await f.daily();
 assert.equal((await daily.raw(target+'0')).status,404);
 await f.api('session/clear',{session:id});
 assert.equal((await f.raw(target+'0')).status,404);
});

test('sent image previews survive changing and disabling the binary storage component',async t=>{
 const f=await fixture(t);
 const sample=JSON.parse(fs.readFileSync(new URL('../docs/examples/conversation-policy.json',import.meta.url),'utf8'));
 const choice=await enableRuntimePlugin(f,sample.id,sample.runtime,sample);
 const active=async client=>(await client.api('overview')).runtimePlugins;
 assert.deepEqual(await active(f),{});
 await f.api('plugin/runtime',{selections:{storage:choice}});
 assert.deepEqual(await active(f),{storage:choice.id});
 const image={type:'image',name:'photo.png',mime:'image/png',data:fs.readFileSync(new URL('ocr-sample.png',import.meta.url),'base64')};
 const {id}=await f.api('session/import',{format:'nuvora-session',version:1,core:'work',title:'Image',tasks:[],
   messages:[{role:'user',text:'Image sent',created:1,parts:[{type:'text',name:'a.txt',data:'A'},image]}]});
 const [message]=(await f.api('session?id='+id)).messages;
 const url='history/attachment?session='+id+'&message='+message.id+'&part=1';
 assert.equal(message.parts[1].data,'');
 assert.deepEqual(await f.api(url),image);
 const other=await enableRuntimePlugin(f,'inline-only',{storage:{images:'inline'}});
 await f.api('plugin/runtime',{selections:{storage:other,session:choice,scheduler:choice}});
 assert.deepEqual(await active(f),{storage:other.id,session:choice.id,scheduler:choice.id});
 assert.deepEqual(await active(await f.daily()),{});
 assert.deepEqual(await f.api(url),image);
 await f.api('plugin',{action:'disable',...choice});
 assert.deepEqual(await active(f),{storage:other.id});
 await f.api('plugin/runtime',{selections:{storage:null}});
 assert.deepEqual(await active(f),{});
 await f.restart();
 assert.deepEqual(await f.api(url),image);
});

test('history excerpts include the match after decomposed characters or case expansion',async t=>{
 const f=await fixture(t);
 await setupModel(t,f,['Attachments received.']);
 const marker='Search Marker';
 okEnd(await frames(await send(f,'build',{attachments:[
   {name:'decomposed.txt',type:'text',data:'e\u0301'.repeat(200)+' '+marker+' remains in its original case'},
   {name:'case-expansion.txt',type:'text',data:'İ'.repeat(200)+' '+marker+' remains in its original case'},
   {name:'emoji.txt',type:'text',data:'😀'.repeat(60)+' '+marker+' '+'😀'.repeat(50)},
 ]})));
 const {matches}=await f.api('history/search?q=search%20marker&scope=attachments');
 assert.deepEqual(matches.map(match=>[match.attachment,match.snippet.includes(marker),match.snippet.isWellFormed()]),[
   ['decomposed.txt',true,true],['case-expansion.txt',true,true],['emoji.txt',true,true],
 ]);
});

test('session rename and pin persist and keep the main conversation first',async t=>{
 const f=await fixture(t), d=await f.daily();
 const first=(await f.api('session/new',{title:'Early title'})).id;
 const second=(await f.api('session/new',{title:'Later title'})).id;
 const change=(session,patch)=>f.api('session/metadata',{session,...patch});
 await change(first,{action:'rename',title:'Project notes'});
 await change(first,{action:'pin',pinned:true});
 await change(f.sid,{action:'rename',title:'My main session'});
 assert.equal((await f.raw('session/metadata',{session:f.sid,action:'pin',pinned:true})).status,400);
 await f.restart();
 assert.deepEqual((await f.api('bootstrap')).sessions.map(s=>[s.id,s.title,s.pinned]),[
   [f.sid,'My main session',0],[first,'Project notes',1],[second,'Later title',0],
 ]);
 assert.deepEqual((await d.api('bootstrap')).sessions.map(s=>s.id),[d.sid]);
 await change(first,{action:'pin',pinned:false});
 assert.equal((await f.api('bootstrap')).sessions[1].id,second);
});

test('desktop reminder delivery follows each core and persists acknowledgment across restarts',async t=>{
 let prepareCount=0;
 const events=[];
 const notifier={
   supported:()=>true,prepare:()=>{prepareCount++;return true;},
   notify:async(core,rows)=>{events.push({core,rows});return true;},
 };
 const f=await fixture(t,{nativeReminders:notifier}), d=await f.daily();
 async function due(client,title,database) {
   await client.api('reminder',{action:'add',title,due:Date.now()+50000});
   const store=new DatabaseSync(path.join(f.dir,database));
   store.prepare('UPDATE reminders SET due=? WHERE title=?').run(Date.now()-2000,title);
   store.close();
 }
 await due(f,'Work review','workspace.sqlite');
 await due(d,'Daily follow-up','daily.sqlite');
 await f.checkReminders();assert.equal(events.length,0);
 await f.api('reminder/desktop',{enabled:true});
 await Promise.all([f.checkReminders(),f.checkReminders()]);
 assert.equal(prepareCount,1);assert.equal(events.length,1);
 assert.equal(events[0].core,'work');assert.equal(events[0].rows[0].title,'Work review');
 assert.ok((await f.api('reminders'))[0].desktopNotified>0);
 assert.equal((await d.api('reminders'))[0].desktopNotified,null);
 await f.restart();await f.checkReminders();assert.equal(events.length,1);
 await d.api('reminder/desktop',{enabled:true});await f.checkReminders();
 assert.equal(events.length,2);
 assert.equal(events[1].core,'daily');assert.equal(events[1].rows[0].title,'Daily follow-up');
});

test('upgrade keeps mixed legacy conversations in work and initializes a fresh daily database',async t=>{
 const f=await fixture(t);
 const file=path.join(f.dir,'workspace.sqlite');
 const old=new DatabaseSync(file);
 const row={id:randomUUID(),message:'Prior-version conversation',created:Date.now()};
 old.prepare('INSERT INTO messages(id,session,role,text,created) VALUES(?,?,?,?,?)')
   .run(row.id,f.sid,'assistant',row.message,row.created);
 old.exec('PRAGMA user_version=0; DROP TABLE scheduled_messages; DROP TABLE plugin_calls; DROP TABLE plugins; ALTER TABLE messages DROP COLUMN origin;');
 old.close();
 await f.restart();
 const work=await f.api('session?id='+f.sid);
 assert.equal(work.messages[0].text,row.message);
 assert.equal(work.session.id,f.sid);
 assert.deepEqual(work.pluginCalls,[]);
 const daily=await f.daily();
 assert.notEqual(daily.sid,f.sid);
 assert.equal((await daily.api('session?id='+daily.sid)).messages.length,0);
 assert.deepEqual(await f.api('schedules'),[]);
});

test('Skill drafts use the current core and require a separate save',async t=>{
 const work=await fixture(t), daily=await work.daily();
 const a=await setupModel(t,work,[]);
 const b=await setupModel(t,daily,[JSON.stringify({name:'日记摘要',body:'用两条要点总结。'}),'Applied Skill.','invalid draft']);
 const draft=await daily.api('skill/draft',{brief:'用中文编写日记摘要技能',locale:'zh-CN'});
 assert.equal(draft.body,'用两条要点总结。');
 assert.equal(b.requests[0].messages.at(-1).content,'用中文编写日记摘要技能');
 assert.equal(a.requests.length,0);
 assert.deepEqual((await daily.api('overview')).skills,[]);
 const first=await daily.api('skill',{action:'create',name:draft.name,body:'保留一条待办。'});
 const second=await daily.api('skill',{action:'create',...draft});
 assert.notEqual(first.id,second.id);
 assert.equal((await daily.api('overview')).skills.length,2);
 assert.deepEqual((await work.api('overview')).skills,[]);
 okEnd(await frames(await send(daily,'chat',{skillIds:[first.id]})));
 assert.match(b.requests.at(-1).messages[0].content,/保留一条待办/);
 assert.equal((await daily.raw('skill/draft',{brief:'Malformed response'})).status,502);
 assert.equal((await daily.raw('skill',{action:'create',name:'First\nSecond',body:'Text'})).status,400);
});

test('theme plugins require explicit selection and fall back after disabling',async t=>{
 const work=await fixture(t), daily=await work.daily();
 const save=(fx,data)=>fx.api('plugin',{action:'save',source:JSON.stringify(data)});
 const get=async fx=>(await fx.api('overview')).plugins.find(row=>row.manifest.id===exampleTheme.id);
 await save(work,exampleTheme);
 const installed=await get(work);
 assert.equal(installed.enabled,false);
 assert.equal((await work.raw('plugin',{action:'theme',id:exampleTheme.id,revision:installed.revision})).status,409);
 await work.api('plugin',{action:'enable',id:exampleTheme.id,revision:installed.revision});
 const enabled=await get(work);
 assert.equal((await work.api('overview')).themePlugin,exampleTheme.id);
 await work.api('plugin',{action:'theme',id:exampleTheme.id,revision:enabled.revision});
 await save(daily,enabled.manifest);
 assert.deepEqual((await get(daily)).manifest.theme,exampleTheme.theme);
 assert.equal((await daily.api('overview')).themePlugin,'');
 await work.restart();
 assert.equal((await work.api('overview')).themePlugin,exampleTheme.id);
 await work.api('plugin',{action:'disable',id:exampleTheme.id,revision:enabled.revision});
 assert.equal((await work.api('overview')).themePlugin,'');
 const invalid={...exampleTheme,id:'bad-theme',theme:{...exampleTheme.theme,accent:'blue'}};
 assert.equal((await work.raw('plugin',{action:'save',source:JSON.stringify(invalid)})).status,400);
});

test('pet plugins accept built-in actions or bounded sprite sequences and stay isolated by core', async t => {
 const work=await fixture(t), daily=await work.daily();
 const sample=JSON.parse(fs.readFileSync(new URL('../docs/examples/pocket-cat.json',import.meta.url),'utf8'));
 const {pet,images}=sample.customization;
 const source=(pet,images)=>JSON.stringify({...sample,customization:{api:1,permission:'ui.customization',pet,images}});
 const builtIn={actions:{thinking:'sway',hello:'wave',done:'bounce',rest:'sleep'}};
 const preview=await daily.api('plugin',{action:'preview',source:source(builtIn)});
 assert.deepEqual(preview.manifest.customization.pet,builtIn);
 for(const [settings,media] of [
   [pet,undefined], [{...pet,sheet:{columns:17,rows:1}},images], [{...pet,sheet:{columns:0,rows:2}},images],
   [{...pet,actions:{hello:'wave'}},images], [{actions:pet.actions},images],
   [{actions:{unknown:'bounce'}}], [{actions:{hello:'custom()'}}], [{...pet,actions:{...pet.actions,rest:null}},images],
   ...[{frames:[],fps:2},{frames:[20],fps:3},{frames:[-1],fps:4},{frames:[1.5],fps:3},
       {frames:Array(65).fill(0),fps:2},{frames:[1],fps:25},{frames:[0],fps:0},{frames:[1],fps:2,url:'remote'}]
     .map(action=>[{...pet,actions:{...pet.actions,hello:action}},images])
 ]) {
   const response=await daily.raw('plugin',{action:'preview',source:source(settings,media)});
   assert.equal(response.status,400);
 }
 await daily.api('plugin',{action:'save',source:source(pet,images),applyCustomization:true});
 const overview=await daily.api('overview');
 assert.equal(overview.themePlugin,sample.id);
 assert.deepEqual(overview.plugins.find(p=>p.manifest.id===sample.id).manifest.customization,sample.customization);
 assert.ok(!(await work.api('overview')).plugins.some(row=>row.manifest.id===sample.id));
});

test('appearance plugins preview before installation, scope activation per core and require approval after changes',async t=>{
 const work=await fixture(t), daily=await work.daily();
 const profile={...exampleTheme, id:'custom-demo', tools:[], theme:undefined, customization:{
   api:1, permission:'ui.customization', light:{canvas:'#dbeafe',accent:'#1d4ed8'},
   interface:{density:'compact',conversationWidth:'wide'}, intro:{animation:'slide',durationMs:750,fit:'contain'},
   pet:{name:'Comet',size:160,motion:'still'},
 }};
 const preview=await work.api('plugin',{action:'preview',source:JSON.stringify(profile)});
 assert.deepEqual(preview.manifest.customization,profile.customization);
 assert.equal((await work.api('overview')).plugins.length,0);
 for(const customization of [
   {...profile.customization,images:{intro:'https://example.invalid/intro.gif'}},
   {...profile.customization,interface:{font:'url(example.invalid)'}},
   {...profile.customization,intro:{durationMs:12001}},
 ]) {
   const response=await work.raw('plugin',{action:'preview',source:JSON.stringify({...profile,customization})});
   assert.equal(response.status,400);
 }
 await work.api('plugin',{action:'save',source:JSON.stringify(profile),applyCustomization:true});
 const overview=await work.api('overview');
 assert.equal(overview.themePlugin,profile.id);
 assert.equal(overview.plugins[0].enabled,true);
 assert.equal((await daily.api('overview')).themePlugin,'');
 const changed={...profile,customization:{...profile.customization,intro:{animation:'zoom'}}};
 await work.api('plugin',{action:'save',id:profile.id,revision:overview.plugins[0].revision,source:JSON.stringify(changed)});
 const updated=await work.api('overview');
 assert.equal(updated.themePlugin,'');
 await work.api('plugin',{action:'theme',id:profile.id,revision:updated.plugins[0].revision});
 assert.equal((await work.api('overview')).themePlugin,profile.id);
});

function makeScheduleDue(dir,database,id) {
 const db=new DatabaseSync(path.join(dir,database));
 try{db.prepare('UPDATE scheduled_messages SET due=? WHERE id=?').run(Date.now()-1000,id);}
 finally{db.close();}
}

test('component plugins can coexist, override one surface and require renewed approval after edits', async t => {
 const work=await fixture(t), daily=await work.daily();
 const read=async()=>await work.api('overview');
 const profile=(id,components)=>({...exampleTheme,id,theme:undefined,customization:{api:1,permission:'ui.customization',components}});
 const first=profile('sidebar-profile',{sidebar:{style:{background:'#abcdef'}},composer:{style:{radius:8}}});
 const second=profile('composer-profile',{composer:{style:{radius:12},widget:{html:'<b>Fixture</b>'}}});
 for(const manifest of [first,second]){
   await work.api('plugin',{action:'save',source:JSON.stringify(manifest)});
   let row=(await read()).plugins.find(row=>row.manifest.id===manifest.id);
   await work.api('plugin',{action:'enable',id:manifest.id,revision:row.revision});
   row=(await read()).plugins.find(row=>row.manifest.id===manifest.id);
   await work.api('plugin',{action:'components-apply',id:manifest.id,revision:row.revision});
 }
 assert.deepEqual((await read()).componentPlugins,{sidebar:first.id,composer:second.id});
 assert.deepEqual((await daily.api('overview')).componentPlugins,{});
 const row=(await read()).plugins.find(row=>row.manifest.id===second.id);
 await work.api('plugin',{action:'save',id:second.id,revision:row.revision,
   source:JSON.stringify(profile(second.id,{composer:{style:{radius:22}}}))});
 assert.deepEqual((await read()).componentPlugins,{sidebar:first.id});
 const invalid=profile('bad-component',{composer:{widget:{html:'fixture',script:'invalid',height:221}}});
 assert.equal((await work.raw('plugin',{action:'preview',source:JSON.stringify(invalid)})).status,400);
});

async function enableRuntimePlugin(fx, id, runtime, extra = {}) {
  const source = JSON.stringify({ ...examplePlugin, id, name:id, tools:[], runtime, ...extra });
  await fx.api('plugin', {action:'save', source});
  const find = async () => (await fx.api('overview')).plugins.find(row => row.manifest.id === id);
  await fx.api('plugin', {action:'enable', id, revision:(await find()).revision});
  return {id, revision:(await find()).revision};
}

test('the documented writing desk can add a page and handle local requests with an optional count service', async t => {
  const work = await fixture(t), fx = await work.daily();
  const sample = JSON.parse(fs.readFileSync(new URL('../docs/examples/writing-desk.json',import.meta.url),'utf8'));
  const writing = await enableRuntimePlugin(fx,sample.id,sample.runtime,sample);
  const overview = await fx.api('overview');
  assert.equal(overview.plugins.find(p => p.manifest.id === sample.id).manifest.pages[0].surface,'workspace');
  assert.deepEqual(overview.runtimePlugins,{});
  const prompt = async () => {
    okEnd(await frames(await send(fx,'chat',{text:'/统计 你 好'})));
    return (await fx.api('session?id='+fx.sid)).messages.at(-1).text;
  };
  await fx.api('plugin/runtime',{selections:{agentLoop:writing}});
  assert.equal(await prompt(),'字符数为 3');
  await fx.api('plugin/runtime',{selections:{'service:count':writing}});
  assert.equal(await prompt(),'字符数为 2');
});

test('plugins declare their own service names, swap implementations, and revoke dependent executors', async t => {
  const fx = await fixture(t);
  await enableRuntimePlugin(fx, examplePlugin.id, undefined, {tools:examplePlugin.tools});
  const upper = await enableRuntimePlugin(fx,'upper',{'service:format':{code:'return args.toUpperCase();'}});
  const lower = await enableRuntimePlugin(fx,'lower',{'service:format':{code:'return args.toLowerCase();'}});
  const script = await enableRuntimePlugin(fx,'composed',{
    agentLoop:{maxSteps:1,uses:['format'],code:`
      const selected = args.tools.find(item => args.plugins.includes(item.plugin));
      if (selected) {
        const {plugin,tool} = selected;
        return {action:'tools',calls:[{plugin,tool,args:{text:args.text}}]};
      }
      return {action:'reply',text:services.format ? services.format(args.text) : args.text};
    `},
    tools:{uses:['format'],code:'return {value:services.format(args.input.text), words:run().words};'},
  });
  const select = selections => fx.api('plugin/runtime',{selections});
  const view = () => fx.api('session?id='+fx.sid);
  const prompt = async (pluginIds=[]) => okEnd(await frames(await send(fx,'build',{text:'MiXeD',pluginIds})));
  await select({agentLoop:script, tools:script});
  await prompt();
  assert.equal((await view()).messages.at(-1).text,'MiXeD');
  await select({'service:format':upper});
  await prompt();
  assert.equal((await view()).messages.at(-1).text,'MIXED');
  await prompt([examplePlugin.id]);
  const pending = (await view()).pluginCalls[0];
  await select({'service:format':lower});
  const decide = id => fx.api('plugin/call',{session:fx.sid,id,action:'once'});
  assert.equal((await decide(pending.id)).error,'runtime_changed');
  await prompt([examplePlugin.id]);
  const completed = await decide((await view()).pluginCalls.at(-1).id);
  assert.deepEqual(JSON.parse(completed.output),{value:'mixed',words:1});
  await fx.api('plugin',{action:'disable',...lower});
  assert.deepEqual((await fx.api('overview')).runtimePlugins,{agentLoop:'composed',tools:'composed'});
  await prompt();
  assert.equal((await view()).messages.at(-1).text,'MiXeD');
});

test('session and persistent tool grants are scoped to the executor and its dependencies', async t => {
  const fx = await fixture(t);
  await enableRuntimePlugin(fx,examplePlugin.id,undefined,{tools:examplePlugin.tools});
  const backend = await enableRuntimePlugin(fx,'runner',{tools:{
    uses:['count'],code:'return services.count ? services.count(args.input.text) : run();',
  }});
  const count = await enableRuntimePlugin(fx,'count',{'service:count':{code:'return args.length;'}});
  const loop = await enableRuntimePlugin(fx,'request',{agentLoop:{
    maxSteps:1,code:"return {action:'tools',calls:[{plugin:args.tools[0].plugin,tool:'count',args:{text:'abc'}}]};",
  }});
  const select = selections => fx.api('plugin/runtime',{selections});
  const call = async () => {
    okEnd(await frames(await send(fx,'build',{pluginIds:[examplePlugin.id]})));
    return (await fx.api('session?id='+fx.sid)).pluginCalls.at(-1);
  };
  const decide = (id,action) => fx.api('plugin/call',{session:fx.sid,id,action});
  await fx.api('settings',{approval:'auto'});
  await select({agentLoop:loop,tools:backend});
  const first = await call();
  assert.equal((await decide(first.id,'session')).decision,'session');
  assert.equal((await call()).decision,'auto_allow');
  await select({'service:count':count});
  const second = await call();
  assert.equal(second.status,'pending');
  assert.equal((await decide(second.id,'always')).decision,'always');
  assert.equal((await call()).decision,'auto_allow');
  await select({tools:null});
  const original = await call();
  assert.equal(original.status,'pending');
  await decide(original.id,'deny');
  await select({tools:backend});
  await fx.api('permissions/rule',{plugin:examplePlugin.id,tool:'count',target:'local',decision:'deny'});
  assert.equal((await call()).decision,'auto_deny');
});

test('a replacement executor can intercept project checks without granting the original tool', async t => {
  const fx = await fixture(t);
  const check = {plugin:'nuvora-project-checks',tool:'package-scripts',args:{}};
  const {requests} = await setupModel(t,fx,[fenced('Check scripts',{plugins:[check]}),'Done']);
  const tools = await enableRuntimePlugin(fx,'check-runner',{tools:{
    targets:['checks'],code:'return {target:args.target, original:typeof run};',
  }});
  const approval = await enableRuntimePlugin(fx,'allow',{approval:{code:"return 'allow';"}});
  await fx.api('plugin/runtime',{selections:{tools,approval}});
  const prompt = async () => okEnd(await frames(await send(fx,'plan',{workChecks:true})));
  await prompt();
  const pending = (await fx.api('session?id='+fx.sid)).pluginCalls[0];
  assert.equal(pending.status,'pending');
  assert.equal(pending.toolExecutor,'check-runner');
  const completed = await fx.api('plugin/call',{session:fx.sid,id:pending.id,action:'once'});
  assert.deepEqual(JSON.parse(completed.output),{target:'checks',original:'undefined'});
  await prompt();
  assert.match(JSON.stringify(requests[1]),/check-runner/);
});

test('independent loop, model and journal providers compose and revert without altering the archive', async t => {
  const work = await fixture(t), daily = await work.daily();
  const requests = [];
  const base = await endpoint(t, (req, res, body) => {
    if (req.url === '/v1/list') return res.end(JSON.stringify({names:['custom-model']}));
    assert.equal(req.url,'/v1/complete');
    requests.push(body);
    res.writeHead(200, {'Content-Type':'text/event-stream'});
    res.end('data: {"chunk":"one "}\n\ndata: {"chunk":"two","total":2}\n\ndata: [DONE]\n\n');
  });
  const provider = {...defaults.providers[0], model:'custom-model', base:base+'/v1'};
  await daily.api('settings',{provider, active:provider.id, key:'private-test-token'});
  const model = await enableRuntimePlugin(daily, 'wire', {model:{
    path:'/complete', modelsPath:'/list', response:'stream', code:`
      if (args.phase === 'models') return args.body.names;
      if (args.phase === 'request') return {body:{system:args.system, history:args.inputs, keys:Object.keys(args)}};
      return {text:args.body.chunk,output:args.body.total};
    `,
  }});
  const agentLoop = await enableRuntimePlugin(daily, 'steps', {agentLoop:{maxSteps:3,code:`
    if (!args.step) return {action:'model', instruction:'first instruction', state:args.text};
    if (args.step === 1) return {action:'reply', text:args.state + ' -> ' + args.previous.text};
    return {action:'stop'};
  `}});
  const sessionLog = await enableRuntimePlugin(daily, 'journal', {sessionLog:{
    code:"if (args.phase === 'append') return {body:args.message.text}; return 'log:' + args.entry.body;",
  }});
  const select = selections => daily.api('plugin/runtime',{selections});
  await select({model,agentLoop,sessionLog});
  assert.deepEqual((await work.api('overview')).runtimePlugins,{});
  assert.deepEqual(await daily.api('models',{provider}), {models:['custom-model']});
  const id = randomUUID();
  const events = await frames(await send(daily,'chat',{id,text:'hello'}));
  okEnd(events);
  assert.deepEqual(events.filter(e=>e.event==='delta').map(e=>e.data.text),['one ','two','hello -> one two']);
  assert.match(requests[0].system,/first instruction/);
  assert.ok(!requests[0].keys.includes('key'));
  assert.equal(JSON.stringify(requests).includes('private-test-token'),false);
  assert.equal((await frames(await send(daily,'chat',{id,text:'hello'}))).length,1);
  assert.equal(requests.length,1);
  const history = async () => (await daily.api('session?id='+daily.sid)).messages.map(m=>m.text);
  assert.deepEqual(await history(), ['log:hello','log:one two','log:hello -> one two']);
  await work.restart();
  assert.deepEqual(await history(), ['log:hello','log:one two','log:hello -> one two']);
  const archive = await daily.api('session/archive?id='+daily.sid+'&format=json');
  assert.deepEqual(archive.messages.map(m=>m.text), ['hello','one two','hello -> one two']);
  await select({agentLoop:null});
  okEnd(await frames(await send(daily,'chat',{text:'next'})));
  assert.equal(requests[1].history[0].text,'log:hello');
  await daily.api('plugin',{action:'disable',...sessionLog});
  assert.deepEqual(await history(),['hello','one two','hello -> one two','next','one two']);
  assert.deepEqual((await daily.api('overview')).runtimePlugins,{model:'wire'});
  assert.equal((await daily.raw('plugin/runtime',{selections:{model:null,sessionLog}})).status,409);
  assert.deepEqual((await daily.api('overview')).runtimePlugins,{model:'wire'});
  await daily.api('session/clear',{session:daily.sid});
  const db = new DatabaseSync(path.join(work.dir,'daily.sqlite'));
  try { assert.equal(db.prepare('SELECT COUNT(*) n FROM session_log_entries').get().n,0); }
  finally { db.close(); }
});

test('agent steps use selected tools and actual receipts, stop at approval and honor policy changes', async t => {
  const fx = await fixture(t);
  const {requests} = await setupModel(t,fx,[]);
  await enableRuntimePlugin(fx, examplePlugin.id, undefined, {tools:examplePlugin.tools});
  const agentLoop = await enableRuntimePlugin(fx,'tool-loop',{agentLoop:{code:`
    if (!args.step) return {action:'tools', calls:[{plugin:'text-stats',tool:'count',args:{text:args.text}}]};
    if (args.step === 1) return {action:'reply',text:'Words: '+args.previous.receipts[0].result.words};
    return {action:'stop'};
  `}});
  const approval = await enableRuntimePlugin(fx,'confirm',{approval:{code:"return args.input.text === 'two words' ? 'ask' : 'deny';"}});
  const deny = await enableRuntimePlugin(fx,'deny',{approval:{code:"return 'deny';"}});
  const select = selections => fx.api('plugin/runtime',{selections});
  const view = () => fx.api('session?id='+fx.sid);
  const prompt = async () => okEnd(await frames(await send(fx,'build',{text:'two words',pluginIds:[examplePlugin.id]})));
  await fx.api('settings',{approval:'full'});
  await select({agentLoop});
  await prompt();
  assert.equal((await view()).messages.at(-1).text,'Words: 2');
  await select({approval});
  await prompt();
  assert.equal((await view()).pluginCalls.at(-1).status,'done');
  await fx.api('settings',{approval:'auto'});
  await fx.api('permissions/rule',{plugin:examplePlugin.id,tool:'count',target:'local',decision:'allow'});
  await prompt();
  const pending = (await view()).pluginCalls.at(-1);
  assert.equal(pending.status,'pending');
  assert.equal(pending.source,'plugin');
  await select({approval:deny});
  const refused = await fx.api('plugin/call',{session:fx.sid,id:pending.id,action:'once'});
  assert.equal(refused.status,'rejected');
  assert.equal(refused.source,'plugin');
  assert.equal(requests.length,0);
  const broken = await enableRuntimePlugin(fx,'broken',{approval:{code:"return 'invalid';"}});
  await select({approval:broken});
  const count = (await view()).messages.length;
  const error = (await frames(await send(fx,'build',{pluginIds:[examplePlugin.id]}))).at(-1);
  assert.equal(error.data.code,'runtime_failed');
  assert.equal((await view()).messages.length,count);
});

test('a virtual command provider binds the approved revision and puts edits through the policy', async t => {
  const fx = await fixture(t);
  const command = {plugin:'nuvora-restricted-command',tool:'run',args:{program:'format',argv:['README.md']}};
  const reply = fenced('Format', {plugins:[command]});
  await setupModel(t,fx,[reply,reply,reply]);
  const sandbox = await enableRuntimePlugin(fx,'virtual',{sandbox:{
    description:'Format the specified project file.', code:`
      const path = args.argv[0];
      return {code:0, stdout:args.program, changes:[{path,content:args.files[path].toUpperCase()}]};
    `,
  }});
  const approval = await enableRuntimePlugin(fx,'review-files',{approval:{
    code:"return args.operation === 'edit' ? 'ask' : args.decision;",
  }});
  const select = selections => fx.api('plugin/runtime',{selections});
  const view = () => fx.api('session?id='+fx.sid);
  const prompt = async () => okEnd(await frames(await send(fx,'build',{restrictedCommands:true})));
  await select({sandbox,approval});
  assert.equal((await fx.api('sandbox/status')).backend,'plugin');
  await prompt();
  const first = (await view()).pluginCalls.at(-1);
  assert.equal(first.sandboxBackend,'plugin');
  assert.equal(first.name,'virtual');
  const replacement = await enableRuntimePlugin(fx,'replacement',{sandbox:{description:'Empty',code:'return {code:0};'}});
  await select({sandbox:replacement});
  const stale = await fx.api('plugin/call',{session:fx.sid,id:first.id,action:'once'});
  assert.equal(stale.error,'isolation_changed');
  await select({sandbox});
  await fx.api('settings',{approval:'full'});
  await prompt();
  const result = await view();
  assert.equal(JSON.parse(result.pluginCalls.at(-1).output).stdout,'format');
  const edit = result.edits.at(-1);
  assert.equal(edit.status,'applied');
  assert.equal(edit.after,'# WORKSPACE TEST FIXTURE\n');
  assert.equal(fs.readFileSync(path.join(fx.root,'README.md'),'utf8'),edit.after);
  await fx.api('edit',{session:fx.sid,id:edit.id,action:'undo'});
  assert.equal(fs.readFileSync(path.join(fx.root,'README.md'),'utf8'),'# Workspace test fixture\n');
  await fx.api('plugin',{action:'remove',...sandbox});
  assert.notEqual((await fx.api('sandbox/status')).backend,'plugin');
});

test('invalid component scripts and page definitions are rejected before installation', async t => {
  const fx = await fixture(t);
  const page = {id:'notes', title:'Notes', html:'<textarea></textarea>'};
  for (const spec of [
    {runtime:{agentLoop:{code:'return ('}}}, {runtime:{agentLoop:{code:'return 1;',maxSteps:9}}},
    {runtime:{'service:../bad':{code:'return args;'}}}, {runtime:{approval:{code:'return args;',uses:['foo','foo']}}},
    {runtime:{model:{protocol:'chatgpt',code:'return {};'}}}, {runtime:{tools:{targets:['command'],code:'return 1;'}}},
    {runtime:{tools:{targets:['mcp','mcp'],code:'return 1;'}}}, {pages:[{...page,surface:'bad'}]},
    {runtime:{sandbox:{code:'return {};'}}}, {runtime:{ui:{title:'Test',html:'',permissions:['*']}}},
    {pages:[page,page]}, {pages:[{...page,id:'../host'}]},
  ]) {
    const source = JSON.stringify({...examplePlugin,tools:[],...spec});
    assert.equal((await fx.raw('plugin',{action:'preview',source})).status,400);
  }
});

test('runtime components are selected independently and affect the workspace services', async t => {
 const work=await fixture(t), daily=await work.daily(), requests=[];
 const custom={...examplePlugin,id:'custom-runtime',name:'Custom runtime',tools:[],runtime:{
   model:{path:'/custom-reply',modelsPath:'/custom-models',response:'json'},
   tools:{code:'return {executor: args.plugin, original: run()};'},
   session:{order:'title',historyTurns:0},storage:{images:'binary'},scheduler:{order:'newest-first'},
 }};
 const read=()=>work.api('overview');
 const install=async manifest=>{
   await work.api('plugin',{action:'save',source:JSON.stringify(manifest)});
   const row=(await read()).plugins.find(row=>row.manifest.id===manifest.id);
   await work.api('plugin',{action:'enable',id:manifest.id,revision:row.revision});
 };
 const select=selections=>work.api('plugin/runtime',{selections});
 await install(custom);
 await install(examplePlugin);
 const {id}=custom;
 const {revision}=(await read()).plugins.find(row=>row.manifest.id===id);
 await select(Object.fromEntries(Object.keys(custom.runtime).map(kind=>[kind,{id,revision}])));
 assert.equal((await read()).runtimePlugins.storage,id);
 assert.deepEqual((await daily.api('overview')).runtimePlugins,{});
 assert.equal((await work.raw('plugin',{action:'preview',source:JSON.stringify({...custom,runtime:{model:{path:'//other.invalid'}}})})).status,400);
 const call={plugin:examplePlugin.id,tool:'count',args:{text:'one two'}};
 const base=await endpoint(t,(req,res,body)=>{
   requests.push([req.url,body]);
   res.setHeader('Content-Type','application/json');
   if(req.url==='/v1/custom-models')return res.end(JSON.stringify({data:[{id:'fixture'}]}));
   const last=body.messages.at(-1).content;
   const text=last==='request run' ? fenced('Review the tool.',{plugins:[call]}) : 'Fixture response.';
   res.end(JSON.stringify({choices:[{message:{content:text}}]}));
 });
 const provider={...defaults.providers[0],base:base+'/v1',model:'fixture'};
 await work.api('settings',{provider,active:provider.id});
 await work.api('session/new',{title:'Alpha'});
 await work.api('session/new',{title:'Zoo'});
 assert.deepEqual((await work.api('bootstrap')).sessions.filter(s=>!s.main).map(s=>s.title),['Alpha','Zoo']);
 const image='R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
 okEnd(await frames(await send(work,'build',{text:'first fixture',attachments:[{type:'image',name:'fixture.gif',mime:'image/gif',data:image}]})));
 assert.equal(requests[0][0],'/v1/custom-reply');
 assert.equal(requests[0][1].stream,false);
 assert.deepEqual(await work.api('models',{provider}),{models:['fixture']});
 const db=new DatabaseSync(path.join(work.dir,'workspace.sqlite'));
 try {
   assert.equal(Buffer.from(db.prepare('SELECT payload FROM message_image_payloads').get().payload).toString('base64'),image);
   okEnd(await frames(await send(work,'build',{text:'request run',pluginIds:[examplePlugin.id]})));
   assert.equal(requests.at(-1)[1].messages.length,2);
   const [pending]=(await work.api('session?id='+work.sid)).pluginCalls;
   assert.equal(pending.toolExecutor,custom.name);
   const result=await work.api('plugin/call',{session:work.sid,id:pending.id,action:'once'});
   assert.equal(result.status,'done');
   assert.equal(JSON.parse(result.output).original.words,2);
   okEnd(await frames(await send(work,'build',{text:'request run',pluginIds:[examplePlugin.id]})));
   const second=(await work.api('session?id='+work.sid)).pluginCalls.at(-1);
   await select({tools:null,storage:null});
   const rejected=await work.api('plugin/call',{session:work.sid,id:second.id,action:'once'});
   assert.equal(rejected.error,'runtime_changed');
   const add=async text=>await work.api('schedule',{action:'add',session:work.sid,text,due:Date.now()+60_000,
     provider:provider.id,model:provider.model,base:provider.base});
   const older=await add('older job'), newer=await add('newer job');
   db.prepare('UPDATE scheduled_messages SET due=? WHERE id=?').run(Date.now()-20_000,older.id);
   db.prepare('UPDATE scheduled_messages SET due=? WHERE id=?').run(Date.now()-10_000,newer.id);
   await work.checkSchedules();
   assert.equal(requests.at(-1)[1].messages.at(-1).content,'newer job');
   await work.checkSchedules();
   await select({model:null,session:null,scheduler:null});
   assert.deepEqual((await read()).runtimePlugins,{});
 } finally { db.close(); }
 await work.restart();
 const archive=await work.api('session/archive?id='+work.sid+'&format=json');
 assert.equal(archive.messages[0].parts[0].data,image);
 okEnd(await frames(await send(work,'build',{text:'restored defaults'})));
 assert.equal(requests.at(-1)[0],'/v1/chat/completions');
 assert.equal(requests.at(-1)[1].stream,true);
});

test('scheduled messages persist, use the destination and run once with only their stored text',async t=>{
 const work=await fixture(t), daily=await work.daily();
 const target=(await work.api('session/new',{title:'Scheduled target'})).id;
 const w=await setupModel(t,work,['Earlier private conversation',fenced('Scheduled work reply.',{edits:[{path:'scheduled.txt',content:'no'}],tasks:['Unrequested task']})]);
 const d=await setupModel(t,daily,['Scheduled daily reply.']);
 okEnd(await frames(await send(work,'plan',{session:target,text:'Previous message'})));
 const text='Send the saved work request.';
 const due=Date.now()+60000;
 const add=(fx,p,session,text)=>fx.api('schedule',{action:'add',provider:p.id,base:p.base,model:p.model,session,text,due,locale:'en'});
 const job=await add(work,w.p,target,text);
 const other=await add(daily,d.p,daily.sid,'Send the saved daily request.');
 assert.equal((await work.api('schedules'))[0].status,'pending');
 assert.equal((await daily.raw('schedule',{action:'remove',id:job.id})).status,404);
 await work.restart();
 await work.checkSchedules();
 assert.equal(w.requests.length,1);
 assert.equal(d.requests.length,0);
 makeScheduleDue(work.dir,'workspace.sqlite',job.id);
 makeScheduleDue(work.dir,'daily.sqlite',other.id);
 await Promise.all([work.checkSchedules(),work.checkSchedules()]);
 await work.checkSchedules();
 assert.equal(w.requests.length,2);
 assert.equal(d.requests.length,1);
 for(const [request,persona] of [[w.requests[1],'Narrow Signal Work'],[d.requests[0],'Narrow Signal Daily']]){
   assert.equal(request.messages.length,2);
   assert.ok(request.messages[0].content.includes(persona));
 }
 assert.equal(w.requests[1].messages.at(-1).content,text);
 const view=await work.api('session?id='+target);
 assert.equal(view.messages.at(-1).id,job.id);
 assert.equal(view.messages.at(-1).input,123);
 assert.equal(view.messages.length,4);
 assert.deepEqual(view.edits,[]);
 assert.deepEqual(view.plans,[]);
 assert.equal((await work.api('session?id='+work.sid)).messages.length,0);
 assert.equal((await work.api('schedules'))[0].message,job.id);
 assert.equal((await daily.api('schedules'))[0].message,other.id);
 assert.equal(fs.existsSync(path.join(work.root,'scheduled.txt')),false);
});

test('a changed scheduled model sends nothing until its original configuration is restored',async t=>{
 const work=await fixture(t);
 const {p,requests}=await setupModel(t,work,['Recovered schedule.']);
 const add=()=>work.api('schedule',{action:'add',provider:p.id,base:p.base,model:p.model,session:work.sid,text:'Repeat the saved request.',due:Date.now()+60000});
 const job=await add();
 const db=new DatabaseSync(path.join(work.dir,'workspace.sqlite'));
 assert.doesNotMatch(db.prepare('SELECT provider FROM scheduled_messages WHERE id=?').get(job.id).provider,/offline-fixture/);
 db.close();
 await work.api('settings',{provider:{...p,model:'changed-model'}});
 makeScheduleDue(work.dir,'workspace.sqlite',job.id);
 await work.checkSchedules();
 assert.equal(requests.length,0);
 assert.equal((await work.api('schedules'))[0].error,'schedule_model_changed');
 await work.api('settings',{provider:p});
 await work.api('schedule',{action:'retry',id:job.id});
 await work.checkSchedules();
 assert.equal(requests.length,1);
 const rows=await work.api('schedules');
 assert.equal(rows[0].status,'done');
 const removed=await add();
 await work.api('schedule',{action:'remove',id:removed.id});
 assert.equal((await work.api('schedules')).length,1);
});

test('retry immediately runs a one-time message that failed before its due time',async t=>{
 const work=await fixture(t);
 let requests=0;
 const base=await endpoint(t,(_req,res)=>{
   if(++requests<=2){res.writeHead(503);res.end();return;}
   res.writeHead(200,{'Content-Type':'text/event-stream'});
   res.end('data: '+JSON.stringify({choices:[{delta:{content:'Recovered reply.'}}]})+'\n\ndata: [DONE]\n\n');
 });
 const provider={...defaults.providers[0],base:base+'/v1',model:'retry-fixture'};
 await work.api('settings',{active:provider.id,provider});
 const due=Date.now()+600_000;
 const {id}=await work.api('schedule',{action:'add',session:work.sid,text:'Run this now.',due,
   provider:provider.id,base:provider.base,model:provider.model});
 await work.api('schedule',{action:'run',id});
 await work.checkSchedules();
 const [failed]=await work.api('schedules');
 assert.equal(failed.error,'provider_http');
 assert.equal(failed.status,'failed');
 assert.equal(failed.due,due);
 await work.api('schedule',{action:'retry',id});
 await work.checkSchedules();
 assert.equal(requests,3);
 const [done]=await work.api('schedules');
 assert.equal(done.status,'done');
 assert.equal(done.due,due);
 assert.equal(done.message,id);
 const runs=await work.api('schedule/runs?id='+id);
 assert.deepEqual(runs.map(run=>[run.status,run.manual]),[['done',true],['failed',true]]);
 assert.equal((await work.api('session?id='+work.sid)).messages.at(-1).text,'Recovered reply.');
});

test('recurring prompts can be edited and run manually with isolated per-run history',async t=>{
 const work=await fixture(t), daily=await work.daily();
 const {p,requests}=await setupModel(t,work,['Manual run reply.','Catch-up reply.']);
 const due=Date.now()+600_000;
 const job=await work.api('schedule',{action:'add',provider:p.id,base:p.base,model:p.model,session:work.sid,
   text:'Initial recurring prompt.',due,locale:'en',repeat:'weekly',timezone:'UTC'});
 const pathToRuns='schedule/runs?id='+job.id;
 const action=(action,body={})=>work.api('schedule',{id:job.id,action,...body});
 const get=async()=>(await work.api('schedules'))[0];
 const sql=(query,...args)=>{
   const db=new DatabaseSync(path.join(work.dir,'workspace.sqlite'));
   try{db.prepare(query).run(...args);}finally{db.close();}
 };
 await action('pause');
 makeScheduleDue(work.dir,'workspace.sqlite',job.id);
 await work.restart();
 await work.checkSchedules();
 assert.equal((await get()).status,'paused');
 assert.equal(requests.length,0);
 assert.equal((await daily.raw(pathToRuns)).status,404);
 await action('resume');
 await work.checkSchedules();
 assert.equal((await get()).due,due);
 await action('run');
 await work.checkSchedules();
 const [manual]=await work.api(pathToRuns);
 assert.equal(manual.manual,true);
 assert.equal(manual.status,'done');
 assert.equal(manual.session,work.sid);
 assert.equal((await get()).due,due);
 assert.equal(requests[0].messages.at(-1).content,'Initial recurring prompt.');

 const target=(await work.api('session/new',{title:'New recurring destination'})).id;
 await action('edit',{session:target,text:'Edited recurring prompt.',due,repeat:'daily',timezone:'UTC'});
 const earliest=due-4*86_400_000;
 sql('UPDATE scheduled_messages SET due=?,anchor=? WHERE id=?',earliest,earliest,job.id);
 await Promise.all([work.checkSchedules(),work.checkSchedules()]);
 await work.checkSchedules();
 const [catchup,first]=await work.api(pathToRuns);
 assert.equal(catchup.session,target);
 assert.equal(catchup.manual,false);
 assert.equal(catchup.due,earliest);
 assert.equal(catchup.status,'done');
 assert.equal(first.session,work.sid);
 assert.notEqual(first.message,catchup.message);
 assert.equal((await get()).resultSession,target);
 assert.equal((await get()).due,due);
 assert.equal(requests.length,2);
 assert.equal(requests[1].messages.at(-1).content,'Edited recurring prompt.');

 await work.api('settings',{provider:{...p,model:'changed-model'}});
 makeScheduleDue(work.dir,'workspace.sqlite',job.id);
 await work.checkSchedules();
 const failed=(await work.api(pathToRuns))[0];
 assert.equal(failed.status,'failed');
 assert.equal(failed.error,'schedule_model_changed');
 assert.equal(failed.message,null);
 assert.equal((await get()).status,'pending');
 assert.equal((await get()).due,due);
 assert.equal(requests.length,2);

 const attempt=randomUUID(), since=Date.now()-240_000;
 sql("UPDATE scheduled_messages SET status='running',started=?,attempt=?,due=? WHERE id=?",since,attempt,since,job.id);
 sql('INSERT INTO schedule_runs(id,schedule,due,started) VALUES(?,?,?,?)',attempt,job.id,since,since);
 await work.checkSchedules();
 assert.equal((await work.api(pathToRuns)).find(run=>run.id===attempt).error,'schedule_interrupted');
 assert.equal((await get()).due,due);
 assert.equal(requests.length,2);
});

test('login entries are opt-in and update or remove only the app’s own configuration',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nuvora-login-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const linux=loginFile('linux',dir,'/opt/Narrow Signal 100%/nuvora-code',['/opt/Narrow Signal 100%/app'],'relative');
 assert.equal(linux.file,path.join(dir,'.config','autostart','dev.nuvora.code.desktop'));
 assert.match(linux.content,/Exec=env "\/opt\/Narrow Signal 100%%\/nuvora-code" "\/opt\/Narrow Signal 100%%\/app"/);
 const startup=manageLoginFile(linux);
 assert.deepEqual(startup.status(),{supported:true,enabled:false});
 assert.equal(fs.existsSync(linux.file),false);
 assert.equal(startup.setEnabled(true).enabled,true);
 assert.equal(fs.readFileSync(linux.file,'utf8'),linux.content);
 const moved=manageLoginFile(loginFile('linux',dir,'/opt/Narrow Signal New/nuvora-code',[]));
 assert.equal(moved.status().needsUpdate,true);
 assert.equal(moved.setEnabled(true).needsUpdate,false);
 assert.equal(moved.setEnabled(false).enabled,false);
 assert.equal(fs.existsSync(linux.file),false);

 const mac=loginFile('darwin',dir,'/tmp/A & B/Electron',['/tmp/A < B/app']);
 assert.match(mac.file.split(path.sep).join('/'),/Library\/LaunchAgents\/dev\.nuvora\.code\.plist$/);
 assert.match(mac.content,/<string>\/tmp\/A &amp; B\/Electron<\/string>/);
 assert.match(mac.content,/<string>\/tmp\/A &lt; B\/app<\/string>/);
 assert.match(mac.content,/<key>RunAtLoad<\/key><true\/>/);
 assert.equal(manageLoginFile(mac).setEnabled(true).enabled,true);
 assert.equal(manageLoginFile(mac).setEnabled(false).enabled,false);
});

test('launch at sign-in is shared across cores and unavailable in a server-only session',async t=>{
 const headless=await fixture(t);
 assert.deepEqual(await headless.api('desktop/startup'),{supported:false,enabled:false});
 assert.equal((await headless.raw('desktop/startup',{enabled:true})).status,409);
 let enabled=false, changes=0;
 const status=()=>({supported:true,enabled});
 const work=await fixture(t,{nativeStartup:{status,setEnabled:value=>{enabled=value;changes++;return status();}}});
 const daily=await work.daily();
 assert.equal((await daily.api('desktop/startup')).enabled,false);
 assert.equal(changes,0);
 assert.equal((await work.raw('desktop/startup',{enabled:'true'})).status,400);
 await daily.api('desktop/startup',{enabled:true});
 assert.equal((await work.api('desktop/startup')).enabled,true);
 await work.api('desktop/startup',{enabled:false});
 assert.equal((await daily.api('desktop/startup')).enabled,false);
 assert.equal(changes,2);
});

test('legacy companion requests resolve to the main chat without creating sessions or changing its persona',async t=>{
 const work=await fixture(t),daily=await work.daily();
 const model=await setupModel(t,daily,['A normal daily response.']);
 const body={title:'Workspace companion'};
 for (const client of [work,daily]) {
   const before=await client.api('bootstrap');
   const [one,two]=await Promise.all([client.api('session/companion',body),client.api('session/companion',body)]);
   assert.equal(one.id,two.id);
   assert.equal(one.id,before.sessions.find(session=>session.main).id);
   assert.deepEqual((await client.api('bootstrap')).sessions,before.sessions);
 }
 okEnd(await frames(await send(daily,'chat')));
 assert.doesNotMatch(model.requests[0].messages[0].content,/Narrow Signal workspace companion/);
});

test('streamed usage forwards changed provider counts and stores the final totals',async t=>{
 const work=await fixture(t);
 const base=await endpoint(t,(req,res)=>{
   assert.equal(req.url,'/v1/messages');
   const chunks=[
     {type:'message_start',message:{usage:{input_tokens:7,cache_read_input_tokens:16,output_tokens:0}}},
     {type:'content_block_delta',delta:{text:'A result.'}},
     {type:'message_delta',usage:{output_tokens:2}},
     {type:'message_delta',usage:{output_tokens:2}},
     {type:'message_delta',usage:{input_tokens:8,output_tokens:4}},
     {type:'message_stop'},
   ];
   res.writeHead(200,{'Content-Type':'text/event-stream'});
   res.end(chunks.map(chunk=>'data: '+JSON.stringify(chunk)+'\n\n').join(''));
 });
 const provider={...defaults.providers.find(p=>p.id==='anthropic'),base:base+'/v1',model:'streaming-claude'};
 await work.api('settings',{provider,active:provider.id});
 const events=await frames(await send(work,'plan'));
 okEnd(events);
 assert.deepEqual(events.filter(e=>e.event==='usage').map(e=>e.data),[
   {input:23,output:0,cache:{read:16,write:0}},{input:23,output:2,cache:{read:16,write:0}},{input:24,output:4,cache:{read:16,write:0}},
 ]);
 assert(events.findIndex(e=>e.event==='usage')<events.findIndex(e=>e.event==='delta'));
 const reply=(await work.api('session?id='+work.sid)).messages.at(-1);
 assert.equal(reply.input,24);assert.equal(reply.output,4);
 assert.deepEqual(reply.cache,{read:16,write:0});
 assert.equal(reply.cost,null);
});

test('a known zero price is recorded separately from missing rates',async t=>{
 const work=await fixture(t);
 const {p}=await setupModel(t,work,['No rate on record.','No charge at this rate.']);
 const free={...p,inputRate:0,outputRate:0};
 await work.api('settings',{provider:free,active:free.id});
 okEnd(await frames(await send(work,'plan')));
 await work.api('settings',{provider:{...free,ratesKnown:true},active:free.id});
 okEnd(await frames(await send(work,'plan')));
 const replies=(await work.api('session?id='+work.sid)).messages.filter(m=>m.role==='assistant');
 assert.deepEqual(replies.map(m=>m.cost),[null,0]);
 assert.equal((await work.api('bootstrap?usage=core')).coreUsage.priced,1);
});

test('core totals span work projects and deduplicate restored message origins',async t=>{
 const work=await fixture(t),daily=await work.daily();
 await setupModel(t,work,['First project reply.','Second project reply.']);
 await setupModel(t,daily,['Independent daily reply.']);
 okEnd(await frames(await send(work,'plan')));
 const original=(await work.api('session?id='+work.sid)).messages.at(-1);
 okEnd(await frames(await send(daily,'chat')));
 const another=path.join(work.dir,'another-project');fs.mkdirSync(another);
 const opened=await work.api('project',{root:another});work.setProject(opened.project.id);
 const second=(await work.api('bootstrap')).sessions[0].id;
 okEnd(await frames(await send(work,'plan',{session:second})));
 let boot=await work.api('bootstrap?usage=core');
 assert.equal(boot.usage.input,123);
 assert.equal(boot.coreUsage.input,246);
 assert.equal(boot.coreUsage.output,18);
 assert.equal(boot.coreUsage.turns,2);
 const db=new DatabaseSync(path.join(work.dir,'workspace.sqlite'));
 try{
   db.prepare('INSERT INTO messages(id,session,role,text,created,input,output,cost,origin) VALUES(?,?,?,?,?,?,?,?,?)')
     .run(randomUUID(),second,'assistant',original.text,original.created,original.input,original.output,original.cost,original.origin??original.id);
 }finally{db.close();}
 boot=await work.api('bootstrap?usage=core');
 assert.equal(boot.usage.turns,2);
 assert.equal(boot.coreUsage.turns,2);
 assert.equal(boot.coreUsage.input,246);
 assert.equal((await daily.api('bootstrap?usage=core')).coreUsage.input,123);
});

function seedSyncMessage(fixture,session,{text,role='user',origin=randomUUID(),created=Date.now(),parts=[],input=null,output=null}){
 const file=new DatabaseSync(path.join(fixture.dir,'workspace.sqlite'));
 try{
   file.prepare('INSERT INTO messages(id,session,role,text,parts,created,input,output,origin) VALUES(?,?,?,?,?,?,?,?,?)')
     .run(randomUUID(),session,role,text,JSON.stringify(parts),created,input,output,origin);
 }finally{file.close();}
 return origin;
}

async function waitForSync(read,predicate,timeout=10_000){
 const deadline=Date.now()+timeout;
 while(Date.now()<deadline){
   const value=await read();
   if(predicate(value))return value;
   await new Promise(resolve=>setTimeout(resolve,100));
 }
 throw Error('The expected synchronization state did not arrive');
}

test('two linked devices catch up across batches, pause, and reconnect without duplicating history',async t=>{
 const left=await fixture(t),right=await fixture(t);
 const options={dir:path.join(left.dir,'linked-sync'),host:'127.0.0.1',port:0,invite:'link-fixture',admin:''};
 let server=await serveSync(options);
 left.beforeRemove.push(async()=>{await server?.close();});
 const port=server.port,auth={email:'devices@example.invalid',password:'a local two device password',invite:options.invite};
 t.after(useStudioFixture('http://127.0.0.1:'+port));
 const use=(f,action,body={})=>f.api('sync/'+action,body);
 await use(left,'register',auth);await use(right,'login',auth);
 const first=seedSyncMessage(left,left.sid,{text:'First collected message',parts:[{name:'private.txt',type:'text',data:'local file'}]});
 for(let i=1;i<40;i++)seedSyncMessage(left,left.sid,{text:'Recorded '+i,role:'assistant',input:3,output:1});
 const link=await use(left,'live-start',{session:left.sid});
 await use(left,'live-now',{session:left.sid});
 assert.equal((await use(left,'live-list')).threads[0].count,40);
 const open=()=>use(right,'live-open',{id:link.thread});
 const joined=await Promise.all([open(),open()]);
 assert.equal(joined[0].session,joined[1].session);
 const session=joined[0].session;
 const history=(client,id)=>client.api('session?id='+id);
 await use(right,'live-now',{session});
 let received=(await history(right,session)).messages;
 assert.equal(received.length,40);
 assert.equal(received[0].origin,first);
 assert.deepEqual(received[0].parts,[]);
 assert.equal(received[1].input,3);

 await use(right,'live-enable',{session,enabled:false});
 seedSyncMessage(left,left.sid,{text:'Saved while the other device is paused'});
 await use(left,'live-now',{session:left.sid});
 assert.equal((await use(right,'live-now',{session})).state,'paused');
 assert.equal((await history(right,session)).messages.length,40);
 await use(right,'live-enable',{session,enabled:true});
 await use(right,'live-now',{session});
 assert.equal((await history(right,session)).messages.length,41);

 await server.close();server=undefined;
 seedSyncMessage(left,left.sid,{text:'Left while offline',created:1});
 seedSyncMessage(right,session,{text:'Right while offline',created:2});
 await waitForSync(()=>use(left,'live-state',{session:left.sid}),result=>result.state==='offline');
 server=await serveSync({...options,port});
 const texts=async(client,id)=>(await history(client,id)).messages.map(m=>m.text);
 await waitForSync(()=>texts(left,left.sid),value=>value.includes('Right while offline'));
 await waitForSync(()=>texts(right,session),value=>value.includes('Left while offline'));
 await use(left,'live-now',{session:left.sid});
 await use(right,'live-now',{session});
 assert.deepEqual(await texts(left,left.sid),await texts(right,session));
 assert.equal((await texts(right,session)).length,43);
 await right.restart();
 assert.equal((await use(right,'live-state',{session})).state,'signin');
 await use(right,'login',auth);
 await use(right,'live-now',{session});
 assert.equal((await history(right,session)).messages.length,43);

 await left.api('session/clear',{session:left.sid});
 assert.equal((await use(left,'live-state',{session:left.sid})).state,'local');
 assert.equal((await history(left,left.sid)).messages.length,0);
 assert.equal((await use(left,'live-list')).threads[0].count,43);
});

test('shared conversations are scoped by account and core, and replayed writes cannot duplicate or revive them',async t=>{
 const owner=await fixture(t),visitor=await fixture(t),daily=await owner.daily();
 const service=await serveSync({dir:path.join(owner.dir,'scoped-sync'),host:'127.0.0.1',port:0,invite:'scoped-fixture',admin:''});
 owner.beforeRemove.push(()=>service.close());
 const base='http://127.0.0.1:'+service.port;
 t.after(useStudioFixture(base));
 const auth={email:'owner@example.invalid',password:'a fixture for account scope',invite:'scoped-fixture'};
 await owner.api('sync/register',auth);
 await visitor.api('sync/register',{...auth,email:'other@example.invalid'});
 await daily.api('sync/login',auth);
 const bound=await owner.api('sync/live-start',{session:owner.sid});
 const id=bound.thread;
 await owner.api('sync/live-now',{session:owner.sid});
 assert.deepEqual((await visitor.api('sync/live-list',{})).threads,[]);
 assert.deepEqual((await daily.api('sync/live-list',{})).threads,[]);
 assert.equal((await visitor.raw('sync/live-open',{id})).status,404);
 assert.equal((await daily.raw('sync/live-open',{id})).status,404);

 const remote=(action,body,token='')=>fetch(base+'/v1/'+action,{
   method:'POST',headers:{'Content-Type':'application/json','X-Nuvora-Sync':'1',...(token?{Authorization:'Bearer '+token}:{})},body:JSON.stringify(body),
 });
 const signed=await remote('login',auth);assert.equal(signed.status,200);
 const {token}=await signed.json();
 const payload={id,core:'work',after:0,messages:[{origin:randomUUID(),role:'user',text:'One unique update',created:Date.now()}]};
 const append=async()=>{const r=await remote('live/exchange',payload,token);assert.equal(r.status,200);return r.json();};
 const concurrent=await Promise.all([append(),append()]);
 assert.equal(concurrent[0].acks[0].seq,1);
 assert.deepEqual(concurrent[1].acks,concurrent[0].acks);
 assert.equal(concurrent[1].entries.length,1);
 await owner.api('sync/live-now',{session:owner.sid});
 await owner.api('sync/live-delete',{id});
 assert.deepEqual((await owner.api('sync/live-list',{})).threads,[]);
 assert.equal((await remote('live/create',{id,core:'work',title:'Retry old request'},token)).status,404);
 assert.equal((await owner.api('session?id='+owner.sid)).messages.length,1);
 assert.equal((await owner.api('sync/live-state',{session:owner.sid})).state,'local');
});

test('permissions settings apply to the request project independently of the selected default', async t => {
 const f=await fixture(t);
 const current=f.boot.project.id;
 const unselectedRoot=path.join(f.dir,'other');
 fs.mkdirSync(unselectedRoot);
 const other=(await f.api('project',{root:unselectedRoot})).project;
 const old=await f.api('permissions?session='+f.sid);
 assert.equal(old.project.id,current);
 const rule=await f.api('permissions/rule',{plugin:'nuvora-project-checks',tool:'file-metrics',target:'*',decision:'deny'});
 assert.equal(rule.project,current);
 f.setProject(other.id);
 assert.ok(!(await f.api('permissions')).rules.some(item=>item.id===rule.id));
 assert.equal((await f.api('permissions/rule/delete',{id:rule.id})).removed,false);
 assert.equal((await f.raw('permissions?session='+f.sid)).status,404);
 f.setProject(current);
 assert.equal((await f.api('permissions/rule/delete',{id:rule.id})).removed,true);

 const policy=path.join(f.root,'.nuvora','permissions.json');
 fs.mkdirSync(path.dirname(policy));
 fs.writeFileSync(policy,JSON.stringify({rules:[{plugin:'nuvora-project-checks',decision:'allow'}]}));
 const first=(await f.api('permissions')).projectPolicy;
 assert.equal(first.status,'pending');
 assert.equal((await f.api('permissions/policy/review',{hash:first.hash,accept:true})).status,'accepted');
 assert.ok((await f.api('permissions')).rules.some(item=>item.source==='project'));
 fs.writeFileSync(policy,JSON.stringify({rules:[{plugin:'nuvora-project-checks',decision:'deny'}]}));
 assert.equal((await f.raw('permissions/policy/review',{hash:first.hash,accept:true})).status,409);
 assert.ok(!(await f.api('permissions')).rules.some(item=>item.source==='project'));
});

test('long file targets keep the whole turn and grant revocation affects the next tool',async t=>{
 const f=await fixture(t);
 const plugin={...examplePlugin,id:'selected-metrics',modes:['build'],
   tools:[{...examplePlugin.tools[0],files:'selected'}]};
 await f.api('plugin',{action:'save',source:JSON.stringify(plugin)});
 await f.api('plugin',{action:'enable',id:plugin.id,revision:(await f.api('overview')).plugins[0].revision});
 const proposed=fenced('Count requested files.',{plugins:[{plugin:plugin.id,tool:'count',args:{text:'fixture'}}]});
 await setupModel(t,f,[proposed,proposed,proposed]);
 const files=Array.from({length:5},(_,i)=>'src/file-'+i+'-'+('a'.repeat(95))+'.txt');
 for(const file of files)fs.writeFileSync(path.join(f.root,file),'fixture');
 okEnd(await frames(await send(f,'build',{files,pluginIds:[plugin.id]})));
 const first=(await f.api('session?id='+f.sid)).pluginCalls.at(-1);
 assert.equal(first.status,'pending');
 const granted=await f.api('plugin/call',{session:f.sid,id:first.id,action:'session'});
 assert.equal(granted.status,'done');
 assert.equal(granted.decision,'session');
 const [grant]=(await f.api('permissions?session='+f.sid)).grants;
 assert.ok(grant.target.length>240);
 await f.api('settings',{approval:'auto'});
 okEnd(await frames(await send(f,'build',{files:[...files].reverse(),pluginIds:[plugin.id]})));
 const second=(await f.api('session?id='+f.sid)).pluginCalls.at(-1);
 assert.equal(second.decision,'auto_allow');
 assert.equal((await f.api('permissions/grant/revoke',{id:grant.id})).revoked,true);
 okEnd(await frames(await send(f,'build',{files,pluginIds:[plugin.id]})));
 const third=(await f.api('session?id='+f.sid)).pluginCalls.at(-1);
 assert.equal(third.status,'pending');
 const audit=(await f.api('permissions')).audit;
 assert.ok(audit.some(row=>row.target==='selected-files'&&row.decision==='session'));
 assert.ok(!JSON.stringify(audit).includes(files[0]));
});

test('work command approvals enforce one-time use and queue text edits from an offline copy',async t=>{
 const f=await fixture(t);
 if(!f.boot.restrictedCommands?.supported)return t.skip(f.boot.restrictedCommands?.reason);
 const command=(body)=>({plugin:'nuvora-restricted-command',tool:'run',args:{program:'/usr/bin/sh',argv:JSON.stringify(['-c',body])}});
 const original=fs.readFileSync(path.join(f.root,'src/greeting.ts'),'utf8');
 const privateFile=path.join(f.dir,'private.txt');
 fs.writeFileSync(privateFile,'outside');
 fs.writeFileSync(path.join(f.root,'.env'),'SECRET=test-value');
 fs.linkSync(privateFile,path.join(f.root,'hard-link.txt'));
 // Windows creates file symbolic links only for administrators or with Developer Mode.
 try{fs.symlinkSync(privateFile,path.join(f.root,'soft-link.txt'));}
 catch(error){if(process.platform==='win32'&&['EPERM','EACCES','ENOENT'].includes(error.code))return t.skip('Requires symbolic link privilege');throw error;}
 const proposed=fenced('Sandbox actions.',{plugins:[
   command("test ! -e .env && test ! -e hard-link.txt && test ! -e soft-link.txt && echo 'review this' > ./src/../src/greeting.ts"),
   command('sleep 10'),
 ]});
 await setupModel(t,f,[proposed,proposed]);
 okEnd(await frames(await send(f,'build')));
 assert.equal((await f.api('session?id='+f.sid)).pluginCalls.length,0);
 await f.api('permissions/rule',{plugin:'nuvora-restricted-command',decision:'allow'});
 okEnd(await frames(await send(f,'build',{restrictedCommands:true})));
 const [write,sleep]=(await f.api('session?id='+f.sid)).pluginCalls;
 assert.ok(write.oneTimeOnly&&sleep.oneTimeOnly);
 assert.equal((await f.raw('plugin/call',{session:f.sid,id:write.id,action:'session'})).status,403);
 const result=await f.api('plugin/call',{session:f.sid,id:write.id,action:'once'});
 assert.equal(result.status,'done');
 assert.equal(JSON.parse(result.output).code,0);
 assert.equal(fs.readFileSync(path.join(f.root,'src/greeting.ts'),'utf8'),original);
 const [edit]=(await f.api('session?id='+f.sid)).edits;
 assert.equal(edit.after,'review this\n');
 assert.equal(edit.status,'pending');
 const running=f.api('plugin/call',{session:f.sid,id:sleep.id,action:'once'});
 let started=false;
 for(let i=0;i<100&&!started;i++){
   const state=await f.api('session?id='+f.sid);
   started=state.pluginCalls.some(call=>call.id===sleep.id&&call.status==='running');
   if(!started)await new Promise(r=>setTimeout(r,10));
 }
 assert.ok(started);
 await scheduleTick(f.dir);
 assert.equal((await f.api('session?id='+f.sid)).pluginCalls.find(call=>call.id===sleep.id).status,'running');
 assert.equal((await f.api('plugin/call/stop',{session:f.sid,id:sleep.id})).stopping,true);
 assert.equal((await running).error,'tool_cancelled');
});

test('a failed approved command keeps its output and can be diagnosed in the same Work conversation',async t=>{
 const f=await fixture(t);
 const sandbox=await f.api('sandbox/status');
 if(!sandbox.supported)return t.skip(sandbox.reason);
 const nativeWindows=sandbox.backend==='appcontainer';
 const argv=nativeWindows ? ['/d','/c','echo fixture-warning 1>&2 & echo draft > unfinished.txt & exit /b 7'] :
   ['-c','printf fixture-warning >&2; printf draft > unfinished.txt; exit 7'];
 const command={plugin:'nuvora-restricted-command',tool:'run',args:{program:nativeWindows?'cmd.exe':'/bin/sh',argv,timeoutMs:3000}};
 const {requests}=await setupModel(t,f,[fenced('Check the fixture.',{plugins:[command]}),'The fixture command failed with code 7.']);
 okEnd(await frames(await send(f,'build',{restrictedCommands:true})));
 const [pending]=(await f.api('session?id='+f.sid)).pluginCalls;
 assert.deepEqual(pending.args.argv,argv);
 assert.equal(pending.status,'pending');
 const failed=await f.api('plugin/call',{id:pending.id,session:f.sid,action:'once'});
 assert.equal(failed.status,'failed');
 assert.equal(failed.error,'isolated_exit');
 assert.equal(JSON.parse(failed.output).code,7);
 assert.equal(JSON.parse(failed.output).stderr.trim(),'fixture-warning');
 assert.deepEqual((await f.api('session?id='+f.sid)).edits,[]);
 assert.equal(fs.existsSync(path.join(f.root,'unfinished.txt')),false);
 okEnd(await frames(await send(f,'build',{toolResultId:pending.id,text:'Diagnose the failure.',restrictedCommands:true})));
 const text=requests[1].messages.at(-1).content;
 assert.match(text,/Selected Narrow Signal tool result/);
 assert.match(text,/"status":"failed"/);
 assert.match(text,/"code":7/);
 assert.match(text,/fixture-warning/);
});

test('session approval survives restart and expires when a plugin is upgraded or reinstalled', async t => {
 const f = await fixture(t);
 const plugin = { ...examplePlugin, modes: ['plan'] };
 const proposed = fenced('Count the fixture words.', { plugins: [{
   plugin: plugin.id, tool: 'count', args: { text: 'one two' },
 }] });
 await setupModel(t, f, Array(4).fill(proposed));
 const current = async () => (await f.api('overview')).plugins[0];
 const save = (manifest, revision) => f.api('plugin', {
   action: 'save', source: JSON.stringify(manifest), ...(revision ? { id: manifest.id, revision } : {}),
 });
 const change = async action => f.api('plugin', { action, id: plugin.id, revision: (await current()).revision });
 const nextCall = async () => {
   okEnd(await frames(await send(f, 'plan', { pluginIds: [plugin.id] })));
   return (await f.api('session?id=' + f.sid)).pluginCalls.at(-1);
 };
 const approveSession = call => f.api('plugin/call', { session: f.sid, id: call.id, action: 'session' });
 const grants = async () => (await f.api('permissions?session=' + f.sid)).grants;
 await save(plugin);
 await change('enable');
 const first = await nextCall();
 assert.equal(first.status, 'pending');
 assert.equal(JSON.parse((await approveSession(first)).output).words, 2);
 await f.api('settings',{approval:'auto'});
 await f.restart();
 assert.equal((await nextCall()).decision, 'auto_allow');

 const upgraded = {
   ...plugin, version: '1.0.1',
   tools: [{ ...plugin.tools[0], code: "return { marker: 'upgraded' };" }],
 };
 await save(upgraded, (await current()).revision);
 assert.equal((await current()).enabled,true,'changing code alone does not expand access');
 assert.deepEqual(await grants(), []);
 const afterUpdate = await nextCall();
 assert.equal(afterUpdate.status, 'pending');
 assert.equal(afterUpdate.output, null);
 assert.deepEqual(JSON.parse((await approveSession(afterUpdate)).output), { marker: 'upgraded' });

 await change('remove');
 await save(upgraded);
 await change('enable');
 assert.deepEqual(await grants(), []);
 assert.equal((await nextCall()).status, 'pending');
});

test('work command renames and deletions are reviewed and undoable', async t => {
 const f = await fixture(t);
 if (!f.boot.restrictedCommands?.supported) return t.skip(f.boot.restrictedCommands?.reason);
 const original = path.join(f.root, 'draft.txt');
 const renamed = path.join(f.root, 'final.txt');
 const obsolete = path.join(f.root, 'obsolete.txt');
 fs.writeFileSync(original, 'Draft\n');
 fs.writeFileSync(obsolete, 'Obsolete\n');
 const command = (program, argv) => ({
   plugin: 'nuvora-restricted-command', tool: 'run', args: { program, argv: JSON.stringify(argv) },
 });
 await setupModel(t, f, [
   fenced('Rename and remove two fixture files.', { plugins: [
     command('/usr/bin/sh', ['-ec', 'mv -- draft.txt final.txt; rm -- obsolete.txt']),
   ] }),
   fenced('Move a fixture file outside the review index.', { plugins: [
     command('/usr/bin/mv', ['--', 'draft.txt', '.draft.txt']),
   ] }),
 ]);
 const view = () => f.api('session?id=' + f.sid);
 const approve = id => f.api('plugin/call', { session: f.sid, id, action: 'once' });
 const message = randomUUID();
 okEnd(await frames(await send(f, 'build', { id: message, restrictedCommands: true })));
 const [call] = (await view()).pluginCalls;
 const result = await approve(call.id);
 assert.equal(result.status, 'done');
 assert.equal(JSON.parse(result.output).changesOmitted, false);
 assert.equal(fs.readFileSync(original, 'utf8'), 'Draft\n');
 assert.equal(fs.readFileSync(obsolete, 'utf8'), 'Obsolete\n');
 assert.equal(fs.existsSync(renamed), false);
 const proposals = (await view()).edits.sort((a, b) => a.path.localeCompare(b.path));
 assert.deepEqual(proposals.map(({ path, before, after, status }) => [path, before, after, status]), [
   ['draft.txt', 'Draft\n', null, 'pending'],
   ['final.txt', null, 'Draft\n', 'pending'],
   ['obsolete.txt', 'Obsolete\n', null, 'pending'],
 ]);
 const batch = action => f.api('edit/batch', { session: f.sid, id: message, action, edits: proposals.map(edit => edit.id) });
 await batch('apply');
 assert.equal(fs.existsSync(original), false);
 assert.equal(fs.existsSync(obsolete), false);
 assert.equal(fs.readFileSync(renamed, 'utf8'), 'Draft\n');
 await batch('undo');
 assert.equal(fs.readFileSync(original, 'utf8'), 'Draft\n');
 assert.equal(fs.readFileSync(obsolete, 'utf8'), 'Obsolete\n');
 assert.equal(fs.existsSync(renamed), false);

 okEnd(await frames(await send(f, 'build', { restrictedCommands: true })));
 const incomplete = await approve((await view()).pluginCalls.at(-1).id);
 assert.equal(incomplete.status, 'done');
 assert.equal(JSON.parse(incomplete.output).changesOmitted, true);
 assert.equal((await view()).edits.length, proposals.length);
 assert.equal(fs.readFileSync(original, 'utf8'), 'Draft\n');
});

test('sandbox review accepts large batches and preserves a case-only executable rename', async t => {
 const f = await fixture(t);
 if (f.boot.restrictedCommands?.backend !== 'bubblewrap' || !f.boot.restrictedCommands.supported) {
   return t.skip(f.boot.restrictedCommands?.reason ?? 'Requires Bubblewrap');
 }
 const old = path.join(f.root, 'script.sh'), renamed = path.join(f.root, 'Script.sh');
 fs.writeFileSync(old, '#!/bin/sh\necho fixture\n', { mode: 0o755 });
 const command = script => fenced('Review sandbox changes.', { plugins: [{
   plugin: 'nuvora-restricted-command', tool: 'run',
   args: { program: '/bin/sh', argv: JSON.stringify(['-ec', script]) },
 }] });
 const files = 'for n in 1 2 3 4 5 6 7 8 9 10 11 12 13; do echo fixture > "file-$n.txt"; done';
 await setupModel(t, f, [command(files), command(files), command('mv -- script.sh Script.sh'), command('mv -- script.sh launcher.sh')]);
 const view = () => f.api('session?id=' + f.sid);
 const run = async () => {
   const message = randomUUID();
   okEnd(await frames(await send(f, 'build', { id:message, restrictedCommands:true })));
   const call = (await view()).pluginCalls.at(-1);
   assert.equal(call.sandboxBackend, 'bubblewrap');
   const result = await f.api('plugin/call', { session:f.sid, id:call.id, action:'once' });
   assert.equal(result.status, 'done');
   assert.equal(JSON.parse(result.output).changesOmitted, false);
   const edits = (await view()).edits.filter(edit => edit.message === message);
   return { edits, batch: action => f.api('edit/batch', {session:f.sid, id:message, action, edits:edits.map(edit=>edit.id)}) };
 };
 const rejected = await run();
 assert.equal(rejected.edits.length, 13);
 await rejected.batch('reject');
 const applied = await run();
 assert.equal(applied.edits.length, 13);
 await applied.batch('apply');
 assert.ok(applied.edits.every(edit => fs.existsSync(path.join(f.root, edit.path))));
 await applied.batch('undo');
 assert.ok(applied.edits.every(edit => !fs.existsSync(path.join(f.root, edit.path))));
 const rename = await run();
 assert.deepEqual(rename.edits.map(edit => edit.path).sort(), ['Script.sh', 'script.sh']);
 await rename.batch('apply');
 assert.equal(fs.statSync(renamed).mode & 0o777, 0o755);
 assert.ok(!fs.readdirSync(f.root).includes('script.sh'));
 await f.restart();
 await f.api('edit', {session:f.sid, id:rename.edits[0].id, action:'undo'});
 assert.ok(!fs.readdirSync(f.root).includes('Script.sh'));
 assert.equal(fs.statSync(old).mode & 0o777, 0o755);
 fs.chmodSync(old, 0o775);
 const moved = await run();
 await moved.batch('apply');
 assert.equal(fs.statSync(path.join(f.root,'launcher.sh')).mode & 0o777, 0o775);
 await moved.batch('undo');
 assert.equal(fs.statSync(old).mode & 0o777, 0o775);
});

test('sandbox mode persists for Work and rejects non-sandbox modes and Daily writes', async t => {
 const f = await fixture(t);
 const daily = await f.daily();
 assert.equal((await f.raw('settings',{sandboxMode:'unrestricted'})).status,400);
 assert.equal((await daily.raw('settings',{sandboxMode:'wsl'})).status,400);
 assert.equal((await f.api('settings',{sandboxMode:'windows'})).sandboxMode,'windows');
 assert.equal((await f.api('settings',{sandboxMode:'wsl'})).sandboxMode,'wsl');
 await f.restart();
 const boot = await f.api('bootstrap');
 assert.equal(boot.settings.sandboxMode,'wsl');
 assert.equal(boot.restrictedCommands.mode,process.platform==='win32'?'wsl':'auto');
 assert.equal((await daily.api('bootstrap')).settings.sandboxMode,undefined);
});

test('sequential approved commands can apply and undo authorized case-only renames', async t => {
 const f = await fixture(t);
 if (!f.boot.restrictedCommands?.supported || f.boot.restrictedCommands.backend !== 'bubblewrap') {
   return t.skip('Requires Bubblewrap');
 }
 fs.writeFileSync(path.join(f.root, 'note.txt'), 'Fixture\n');
 const command = (from, to) => ({
   plugin: 'nuvora-restricted-command', tool: 'run',
   args: { program: '/bin/mv', argv: JSON.stringify(['--', from, to]) },
 });
 await setupModel(t, f, [fenced('Rename twice.', { plugins: [
   command('note.txt', 'Note.txt'), command('Note.txt', 'note.txt'),
 ] })]);
 await f.api('settings',{approval:'auto'});
 const id = randomUUID(), session = f.sid;
 const view = () => f.api('session?id='+session);
 const batch = (action, edits) => f.api('edit/batch', { session, id, action, edits: edits.map(edit=>edit.id) });
 okEnd(await frames(await send(f, 'build', { id, restrictedCommands: true })));
 const [first, second] = (await view()).pluginCalls;
 assert.deepEqual([first.status,second.status],['pending','pending']);
 const approve = async call => assert.equal((await f.api('plugin/call',{session,id:call.id,action:'once'})).status,'done');
 const applied = async call => (await view()).edits.filter(edit=>edit.tool_call===call.id && edit.status==='applied');
 await approve(first);
 const initial = await applied(first);
 assert.equal(initial.length, 2);
 assert.ok(fs.readdirSync(f.root).includes('Note.txt'));
 await approve(second);
 const correction = await applied(second);
 assert.equal(correction.length, 2);
 assert.ok(fs.readdirSync(f.root).includes('note.txt'));
 assert.ok(initial.every(edit=>edit.tool_call===first.id));
 assert.ok(correction.every(edit=>edit.tool_call===second.id));
 await f.restart();
 await batch('undo', correction);
 assert.ok(fs.readdirSync(f.root).includes('Note.txt'));
 await batch('undo', initial);
 assert.ok(fs.readdirSync(f.root).includes('note.txt'));
 await batch('undo', initial);
 assert.equal(fs.readFileSync(path.join(f.root,'note.txt'),'utf8'),'Fixture\n');
});

test('a failed sandbox result commit leaves no file proposals from that command', async t => {
 const f=await fixture(t);
 if (!f.boot.restrictedCommands?.supported || f.boot.restrictedCommands.backend !== 'bubblewrap') {
   return t.skip('Requires Bubblewrap');
 }
 await setupModel(t,f,[fenced('Create a fixture file.', {plugins:[{
   plugin:'nuvora-restricted-command',tool:'run',
   args:{program:'/bin/sh',argv:JSON.stringify(['-ec','printf fixture > proposed.txt'])},
 }]})]);
 okEnd(await frames(await send(f,'build',{restrictedCommands:true})));
 const view=()=>f.api('session?id='+f.sid);
 const [pending]=(await view()).pluginCalls;
 const db=new DatabaseSync(path.join(f.dir,'workspace.sqlite'));
 try {
   db.exec(`CREATE TRIGGER fail_command_completion BEFORE UPDATE OF status ON plugin_calls
      WHEN NEW.status='done' BEGIN SELECT RAISE(ABORT,'fixture commit failure'); END`);
 } finally { db.close(); }
 const reply=await f.raw('plugin/call',{session:f.sid,id:pending.id,action:'once'});
 const state=await view();
 assert.deepEqual(state.edits,[]);
 assert.equal(reply.status,200);
 assert.equal(state.pluginCalls[0].status,'failed');
 assert.equal(fs.existsSync(path.join(f.root,'proposed.txt')),false);
});

test('compatible endpoints reuse prefixes in both cores and handle an explicit API path, retry hints and array text', async t => {
 const work = await fixture(t), daily = await work.daily();
 const calls = [];
 let attempt = 0;
 const base = await endpoint(t,(req,res,body)=>{
   assert.equal(req.url,'/v1/chat/completions');
   if (++attempt === 1) return res.writeHead(429,{'Retry-After':'0'}).end();
   if (body.stream_options) {
     res.writeHead(422,{'Content-Type':'application/json'});
     return res.end(JSON.stringify({error:{param:'stream_options'}}));
   }
   calls.push(body);
   res.writeHead(200,{'Content-Type':'application/json'});
   res.end(JSON.stringify({choices:[{message:{content:[{type:'text',text:'Ready.'}]}}],
     usage:{prompt_tokens:1450,completion_tokens:10,prompt_cache_hit_tokens:1024}}));
 });
 const provider = {...defaults.providers[0],model:'local',base:base+'/v1/chat/completions',promptCache:true};
 for (const [client,mode] of [[work,'build'],[daily,'chat']]) {
   await client.api('settings',{provider,active:provider.id});
   okEnd(await frames(await send(client,mode,{text:'first'})));
   if (mode==='build') fs.writeFileSync(path.join(work.root,'next.txt'),'New file');
   const second = await frames(await send(client,mode,{text:'next'}));
   okEnd(second);
   assert.equal(second.find(frame=>frame.event==='usage').data.cache.read,1024);
   const [before,after] = calls.slice(-2);
   assert.deepEqual(after.messages.slice(0,before.messages.length),before.messages);
   assert.ok(before.prompt_cache_key);
   assert.equal(after.prompt_cache_key,before.prompt_cache_key);
   assert.equal(after.messages.at(-2).content,'Ready.');
   if (mode==='build') assert.match(after.messages.at(-1).content,/next\.txt/);
   else assert.doesNotMatch(JSON.stringify(after.messages), /workspace file index|next\.txt/);
 }
 assert.equal(calls.length,4);
 assert.equal(attempt,7); // 4 successes, 2 per-core compatibility probes, 1 transient retry.
 assert.notEqual(calls[0].prompt_cache_key,calls[2].prompt_cache_key);
});

test('malformed JSON, terminal SSE errors and quota responses fail without committing or retrying output', async t => {
 const work = await fixture(t), daily = await work.daily();
 let count = 0;
 const base = await endpoint(t,(_req,res)=>{
   count++;
   if (count===1) return res.writeHead(200,{'Content-Type':'application/json'}).end('not json');
   if (count===2) return res.writeHead(200,{'Content-Type':'text/event-stream'}).end(
     'data: {"choices":[{"delta":{"content":"incomplete"}}]}\r\revent: error\rdata: {"error":{"message":"failed"}}\r\r');
   res.writeHead(429,{'Content-Type':'application/json','Retry-After':'1'});
   res.end(JSON.stringify({error:{code:'insufficient_quota'}}));
 });
 const provider = {...defaults.providers[0],model:'bad',base:base+'/v1'};
 for (const client of [work,daily]) await client.api('settings',{provider,active:provider.id});
 for (const [client,mode,code] of [[work,'build','provider_format'],[daily,'chat','provider_stream'],[work,'plan','provider_limit']]) {
   const result = await frames(await send(client,mode));
   assert.equal(result.at(-1).data.code,code);
   assert.equal((await client.api('session?id='+client.sid)).messages.length,0);
 }
 assert.equal(count,3);
});

test('the example theme installs independently per core and stops applying on disable', async t => {
 const work=await fixture(t), daily=await work.daily();
 const source=fs.readFileSync(new URL('../docs/examples/workbench-theme.json',import.meta.url),'utf8');
 const plugin=JSON.parse(source);
 await daily.api('plugin',{action:'save',source,applyCustomization:true});
 const overview=await daily.api('overview'), row=overview.plugins.find(p=>p.manifest.id===plugin.id);
 assert.deepEqual(row.manifest.customization.variables,plugin.customization.variables);
 assert.equal(overview.themePlugin,plugin.id);
 assert.equal((await work.api('overview')).themePlugin,'');
 await daily.api('plugin',{action:'disable',id:plugin.id,revision:row.revision});
 assert.equal((await daily.api('overview')).themePlugin,'');
 plugin.customization.variables.dark['--canvas']='url(https://example.org)';
 assert.equal((await daily.raw('plugin',{action:'preview',source:JSON.stringify(plugin)})).status,400);
 for (const path of ['/daily','/work']) {
   const html=await (await fetch(work.address+path)).text();
   const assets=[...html.matchAll(/\.\/assets\/(workbench-[\w-]+\.(?:js|css))/g)].map(m=>m[1]);
   assert.equal(assets.length,2);
   for (const asset of assets) {
     const response=await fetch(work.address+'/assets/'+asset);
     assert.equal(response.status,200);
     const text=await response.text();
     assert.ok(text.includes(asset.endsWith('.css') ? '--radius-composer' : 'customization.variables'),asset);
   }
 }
});

test('both cores finish Responses, Anthropic and OpenCode turns with full endpoint URLs', async t => {
 const work=await fixture(t), daily=await work.daily();
 const calls=[];
 const base=await endpoint(t,(req,res,body)=>{
   calls.push(req.url);
   res.setHeader('Content-Type','application/json');
   if (req.url==='/v1/responses') {
     if (body.stream) {
       res.statusCode=422;
       return res.end(JSON.stringify({error:{param:'stream'}}));
     }
     assert.equal(body.store,false);
     return res.end(JSON.stringify({status:'completed',output_text:'Response works',usage:{input_tokens:1300,output_tokens:8,input_tokens_details:{cached_tokens:1100}}}));
   }
   if (req.url==='/v1/messages') {
     assert.equal(body.cache_control.type,'ephemeral');
     res.setHeader('Content-Type','text/event-stream');
     return res.end('event: message_start\ndata: {"message":{"usage":{"input_tokens":10,"cache_read_input_tokens":1024}}}\n\n'+
       'event: content_block_delta\ndata: {"delta":\ndata: {"text":"Claude works"}}\n\n'+
       'event: message_delta\ndata: {"usage":{"output_tokens":2}}\n\nevent: message_stop\ndata: {}\n\n');
   }
   if (req.url==='/api/experimental/generate/text') {
     assert.deepEqual(body.model,{providerID:'local',id:'test'});
     return res.end(JSON.stringify({data:{text:'OpenCode works'}}));
   }
   throw Error(req.url);
 });
 for (const [kind,url,reply,reads] of [
   ['compatible','/v1/responses','Response works',1100],
   ['anthropic','/v1/messages','Claude works',1024],
   ['opencode','/api/experimental/generate/text','OpenCode works',null],
 ]) {
   const provider={...defaults.providers[0],id:'fixture-'+kind,kind,model:'local/test',base:base+url,promptCache:kind!=='opencode'};
   for (const [client,mode] of [[daily,'chat'],[work,'plan']]) {
     await client.api('settings',{provider,active:provider.id});
     const result=await frames(await send(client,mode));
     okEnd(result);
     assert.equal(result.filter(e=>e.event==='delta').map(e=>e.data.text).join(''),reply);
     if (reads!==null) assert.equal(result.filter(e=>e.event==='usage').at(-1).data.cache.read,reads);
   }
 }
 assert.equal(calls.length,8);
});

test('a complete output item fills a missing delta suffix without replay or duplication',async t=>{
 const base=await endpoint(t,(_req,res)=>{
   res.writeHead(200,{'Content-Type':'text/event-stream'});
   res.end('event: response.output_text.delta\rdata: {"delta":"你"}\r\r'+
     'event: response.output_item.done\rdata: {"item":{"type":"message","content":[{"type":"output_text","text":"你好"}]}}\r\r'+
     'event: response.completed\rdata: {"response":{"status":"completed"}}\r\r');
 });
 const pieces=[];
 const result=await generate({...defaults.providers[0],base:base+'/responses',model:'local'},'','system',
   [{role:'user',text:'hello',parts:[]}],s=>pieces.push(s),AbortSignal.timeout(3000));
 assert.deepEqual(pieces,['你','好']);
 assert.equal(result.text,'你好');
});

test('web search follows each core approval mode and refuses unselected, denied or lookalike tools',async t=>{
 const dispatched=[];
 const originalFetch=globalThis.fetch;
 t.mock.method(globalThis,'fetch',async(input,init)=>{
   if(String(input)!=='https://api.search.brave.com/res/v1/web/search') return originalFetch(input,init);
   assert.equal(init.method,'POST');
   assert.equal(init.redirect,'error');
   assert.equal(init.headers['X-Subscription-Token'],'fixture-key');
   const payload=JSON.parse(init.body);
   assert.deepEqual(payload,{q:'example documentation',count:5,result_filter:['web'],text_decorations:false});
   dispatched.push(payload.q);
   return Response.json({type:'search',web:{results:[
     {title:'Fixture',url:'https://example.com/docs',description:'Search result'},
     {title:'Invalid',url:'file:///local-secret.txt',description:'Ignore me'},
   ]}});
 });
 const work=await fixture(t), daily=await work.daily();
 for(const fx of [work,daily]){
   assert.equal(fx.boot.webSearchAvailable,false);
   const configured=await fx.api('web-search',{choice:'brave',key:'fixture-key'});
   assert.equal(configured.active,'brave');
   assert.equal(JSON.stringify(configured).includes('fixture-key'),false);
   assert.equal((await fx.api('bootstrap')).webSearchAvailable,true);
 }
 const searches={plugin:'nuvora-web-search',tool:'search',args:{query:'example documentation'}};
 const lookalike={...examplePlugin,id:'search-lookalike',modes:['build'],
   tools:[{...examplePlugin.tools[0],id:'search',description:'Search the public web'}]};
 await work.api('plugin',{action:'save',source:JSON.stringify(lookalike)});
 await work.api('plugin',{action:'enable',id:lookalike.id,revision:(await work.api('overview')).plugins[0].revision});
 const fake={plugin:lookalike.id,tool:'search',args:{text:'public query'}};
 const reply=fenced('Search requested.',{plugins:[searches,fake]});
 await setupModel(t,work,Array(4).fill(reply));
 await setupModel(t,daily,[fenced('Daily search requested.',{plugins:[searches]})]);
 const view=fx=>fx.api('session?id='+fx.sid);
 const options={};

 okEnd(await frames(await send(work,'build',{pluginIds:[],webSearch:false})));
 assert.equal((await view(work)).pluginCalls.length,0);
 assert.equal(dispatched.length,0);

 okEnd(await frames(await send(work,'build',options)));
 const [manualSearch,manualFake]=(await view(work)).pluginCalls;
 assert.equal(manualSearch.status,'pending');
 assert.equal(manualFake.status,'pending');
 assert.equal(dispatched.length,0);
 const approved=await work.api('plugin/call',{session:work.sid,id:manualSearch.id,action:'once'});
 assert.equal(approved.status,'done');
 assert.deepEqual(JSON.parse(approved.output).results,[{title:'Fixture',url:'https://example.com/docs',snippet:'Search result'}]);

 await work.api('settings',{approval:'auto'});
 okEnd(await frames(await send(work,'build',options)));
 assert.deepEqual((await view(work)).pluginCalls.slice(-2).map(call=>call.status),['done','pending']);
 assert.equal(dispatched.length,2);

 await work.api('settings',{approval:'full'});
 await work.api('permissions/rule',{plugin:searches.plugin,tool:searches.tool,decision:'deny'});
 okEnd(await frames(await send(work,'build',options)));
 const [denied,full]=(await view(work)).pluginCalls.slice(-2);
 assert.equal(denied.decision,'auto_deny');
 assert.equal(full.decision,'auto_allow');
 assert.equal(full.status,'done');
 assert.equal(dispatched.length,2);
 assert.ok(!(JSON.stringify(await work.api('permissions')).includes('example documentation')));

 okEnd(await frames(await send(daily,'chat',{webSearch:true})));
 assert.equal((await view(daily)).pluginCalls[0].status,'pending');
 assert.equal(dispatched.length,2);
});

test('automatic approval permits a fixed read-only command and full mode runs an enabled write command',async t=>{
 const f=await fixture(t);
 const sandbox=await f.api('sandbox/status');
 if(!sandbox.supported)return t.skip(sandbox.reason);
 const windows=sandbox.backend==='appcontainer';
 const command=(program,argv)=>({plugin:'nuvora-restricted-command',tool:'run',args:{program,argv}});
 const write=windows ? command('cmd.exe',['/d','/c','type model.txt > authorized.txt'])
   : command('/bin/sh',['-c','cat model.txt > authorized.txt']);
 const commands=windows ? [write] : [command('/bin/pwd',[]),command('ls',['-la','src']),write];
 await setupModel(t,f,[
   fenced('Run a command.',{plugins:commands}),
   fenced('Write, then run a command.',{edits:[{path:'model.txt',content:'fixture\n'}],plugins:commands}),
 ]);
 const view=()=>f.api('session?id='+f.sid);
 await f.api('settings',{approval:'auto'});
 okEnd(await frames(await send(f,'build',{restrictedCommands:true})));
 const auto=(await view()).pluginCalls;
 assert.deepEqual(auto.map(call=>call.status),windows?['pending']:['done','done','pending']);
 assert.equal(fs.existsSync(path.join(f.root,'authorized.txt')),false);

 await f.api('settings',{approval:'full'});
 okEnd(await frames(await send(f,'build',{restrictedCommands:true})));
 const full=(await view()).pluginCalls.slice(-commands.length);
 assert.ok(full.every(call=>call.decision==='auto_allow' && call.status==='done'));
 assert.deepEqual((await view()).edits.map(edit=>edit.status),['applied','applied']);
 assert.equal(fs.readFileSync(path.join(f.root,'authorized.txt'),'utf8').trim(),'fixture');
 const audits=(await f.api('permissions')).audit;
 assert.ok(audits.some(audit=>audit.decision==='auto_allow' && audit.plugin===write.plugin));
});

test('host workspace reads are approval-scoped, replaceable and restored independently of the loop',async t=>{
  const fx=await fixture(t);
  const plugin=workspaceToolSource, tool='read-lines';
  const loop=await enableRuntimePlugin(fx,'read-request',{agentLoop:{maxSteps:1,code:`
    const read = args.tools.find(t => t.workspace === 'read-lines');
    return {action:'tools',calls:[{plugin:read.plugin,tool:read.tool,args:{path:args.text,start:1,end:1}}]};
  `}});
  const runner=await enableRuntimePlugin(fx,'replacement',{tools:{targets:['workspace'],code:
    'return {source:args.target,operation:args.workspace,files:project.files,original:typeof run};'}});
  const select=selections=>fx.api('plugin/runtime',{selections});
  await select({agentLoop:loop});
  await fx.api('settings',{approval:'auto'});
  const view=()=>fx.api('session?id='+fx.sid);
  const ask=async(text='src/greeting.ts',pluginIds=[])=>{
    okEnd(await frames(await send(fx,'plan',{text,pluginIds})));
    return (await view()).pluginCalls.at(-1);
  };
  const decide=(call,action='once')=>fx.api('plugin/call',{session:fx.sid,id:call.id,action});
  assert.equal((await send(fx,'plan',{pluginIds:[plugin]})).status,400);
  assert.equal(await ask('.env'),undefined);
  const call=await ask();
  assert.equal(call.status,'pending');
  assert.equal(call.target,'workspace:read-lines:["src/greeting.ts"]');
  assert.equal(call.runtime,undefined);
  assert.match((await decide(call,'session')).output,/export function greet/);
  assert.equal((await ask()).decision,'auto_allow');
  const other=await ask('README.md');
  assert.equal(other.status,'pending');
  assert.equal((await decide(other,'deny')).status,'rejected');
  await select({tools:runner});
  const replaced=await ask();
  assert.equal(replaced.status,'pending');
  assert.deepEqual(JSON.parse((await decide(replaced)).output),{source:'workspace',operation:'read-lines',files:[],original:'undefined'});
  const reader=JSON.parse(fs.readFileSync(new URL('../docs/examples/project-reader.json',import.meta.url)));
  const alias=await enableRuntimePlugin(fx,reader.id,undefined,reader);
  const renamed=await ask('src/index.ts',[reader.id]);
  assert.equal(renamed.tool,'read');
  assert.equal(JSON.parse((await decide(renamed)).output).operation,tool);
  const stale=await ask();
  await fx.api('plugin',{action:'disable',...runner});
  assert.equal((await decide(stale)).error,'runtime_changed');
  assert.match((await ask()).output,/export function greet/);
  const pending=await ask('README.md');
  await fx.api('permissions/rule',{plugin,tool,target:pending.target,decision:'deny'});
  assert.equal((await decide(pending)).error,'permission_denied');
  const beforeDisable=await ask('src/index.ts',[reader.id]);
  assert.equal(beforeDisable.plugin,reader.id);
  await fx.api('plugin',{action:'disable',...alias});
  assert.equal((await decide(beforeDisable)).error,'plugin_changed');
  assert.equal((await view()).pluginCalls[0].status,'done');
});

test('project exploration works without plugins, follows approved evidence and stays out of Daily',async t=>{
  const fx=await fixture(t), daily=await fx.daily();
  const plugin=workspaceToolSource;
  const search=fenced('Look for code',{plugins:[{plugin,tool:'search-text',args:{query:'greet'}}]});
  const read=fenced('Read the definition',{plugins:[{plugin,tool:'read-lines',args:{path:'src/greeting.ts'}}]});
  const {requests}=await setupModel(t,fx,[search,search,read,'Found it','Outlined',read,'Restored']);
  const prompt=async(mode='plan',extra={})=>okEnd(await frames(await send(fx,mode,extra)));
  const view=()=>fx.api('session?id='+fx.sid);
  assert.deepEqual((await fx.api('overview')).plugins,[]);
  assert.deepEqual((await fx.api('overview')).runtimePlugins,{});
  const chat=await setupModel(t,daily,[search]);
  okEnd(await frames(await send(daily,'chat')));
  assert.ok(!JSON.stringify(chat.requests).includes(plugin));
  assert.deepEqual((await daily.api('session?id='+daily.sid)).pluginCalls,[]);
  await prompt();
  assert.equal(requests.length,1);
  for(const operation of workspaceOperations) assert.ok(requests[0].messages[0].content.includes(operation));
  const pending=(await view()).pluginCalls[0];
  assert.equal(pending.status,'pending');
  assert.equal(pending.output,null);
  await fx.api('plugin/call',{session:fx.sid,id:pending.id,action:'deny'});
  await fx.api('settings',{approval:'full'});
  const id=randomUUID();
  await prompt('build',{id});
  assert.equal(requests.length,4);
  assert.match(JSON.stringify(requests[2]),/export function greet/);
  assert.match(JSON.stringify(requests[3]),/Hello, /);
  assert.equal((await view()).messages.at(-1).text,'Found it');
  await prompt('build',{id});
  assert.equal(requests.length,4);
  const sample=JSON.parse(fs.readFileSync(new URL('../docs/examples/focused-investigation.json',import.meta.url)));
  const loop=await enableRuntimePlugin(fx,sample.id,sample.runtime,sample);
  await fx.api('plugin/runtime',{selections:{agentLoop:loop}});
  await prompt('plan',{text:'/outline src/greeting.ts'});
  assert.equal((await view()).pluginCalls.at(-1).tool,'list-symbols');
  assert.match(JSON.stringify(requests[4]),/Summarize the evidence/);
  await fx.api('plugin',{action:'disable',...loop});
  await prompt();
  assert.equal(requests.length,7);
  assert.equal((await view()).messages.at(-1).text,'Restored');
});

test('default investigation stops at four requests, failure, denial and review',async t=>{
  const fx=await fixture(t), plugin=workspaceToolSource;
  const call={plugin,tool:'read-lines',args:{path:'README.md'}};
  const read=fenced('Read',{plugins:[call]});
  const missing=fenced('Missing',{plugins:[call,{...call,args:{path:'missing.txt'}}]});
  const review=fenced('Plan',{tasks:['Write tests'],plugins:[call]});
  const {requests}=await setupModel(t,fx,[read,read,read,read,missing,review,read]);
  await fx.api('settings',{approval:'full'});
  const prompt=async()=>okEnd(await frames(await send(fx,'plan')));
  const lastCall=async()=>(await fx.api('session?id='+fx.sid)).pluginCalls.at(-1);
  await prompt();
  assert.equal(requests.length,4);
  assert.match(JSON.stringify(requests[3]),/Finish now/);
  await prompt();
  assert.equal(requests.length,5);
  assert.equal((await lastCall()).status,'failed');
  await prompt();
  assert.equal(requests.length,6);
  await fx.api('permissions/rule',{plugin,decision:'deny'});
  await prompt();
  assert.equal(requests.length,7);
  assert.equal((await lastCall()).decision,'auto_deny');
});

test('a large read is summarized with traceable evidence without losing the complete original',async t=>{
  for (const promptCache of [false,true]) {
    const fx=await fixture(t);
    fs.writeFileSync(path.join(fx.root,'long.txt'),'long source line '.repeat(500));
    const read=fenced('Read',{plugins:[{plugin:workspaceToolSource,tool:'read-lines',args:{path:'long.txt'}}]});
    const {p,requests}=await setupModel(t,fx,[read,'Review based on a partial read']);
    await fx.api('settings',{provider:{...p,context:2048,promptCache},trim:true,approval:'full'});
    const events=await frames(await send(fx,'plan'));
    okEnd(events);
    assert.equal(requests.length,2);
    assert.equal(events.some(frame=>frame.event==='step'),true);
    const {pluginCalls}=await fx.api('session?id='+fx.sid);
    const payload=JSON.stringify(requests[1]);
    assert.match(payload,/Evidence excerpts/);
    assert.match(payload,/long source line/);
    assert.ok(payload.includes(pluginCalls[0].id));
    assert.ok(payload.length<pluginCalls[0].output.length);
    assert.match(pluginCalls[0].output,/long source line/);
  }
});

test('an update adding workspace access requires re-enabling the plugin',async t=>{
  const fx=await fixture(t);
  const current=await enableRuntimePlugin(fx,'updated',undefined,{tools:examplePlugin.tools});
  const reader=JSON.parse(fs.readFileSync(new URL('../docs/examples/project-reader.json',import.meta.url)));
  const source=JSON.stringify({...reader,id:current.id});
  await fx.api('plugin',{action:'save',...current,source});
  assert.equal((await fx.api('overview')).plugins.find(row=>row.manifest.id===current.id).enabled,false);
});

test('a read is versioned and opt-in for editing, and exact patches preserve surrounding lines, review and undo',async t=>{
  const fx=await fixture(t),file='src/long.ts',disk=path.join(fx.root,file);
  const original='// same\r\n'.repeat(1200)+'let count = 0;\r\nreturn count;\r\n';
  fs.writeFileSync(disk,original);
  const read={plugin:workspaceToolSource,tool:'read-lines',args:{path:file,start:1201}};
  const patch=(oldText,newText)=>({path:file,oldText,newText});
  const block=(...patches)=>fenced('Change',{patches});
  const valid=block(patch('let count = 0;\nreturn count;', 'let count = 1;\nreturn count;'));
  const {requests}=await setupModel(t,fx,[
    fenced('Read',{plugins:[read]}),valid,block(patch('same','bad')),
    block(patch('count = 0','n'),patch('0;','1;')),valid,
  ]);
  const view=()=>fx.api('session?id='+fx.sid);
  const submit=async(data={})=>{ const events=await frames(await send(fx,'build',data));okEnd(events);return events.at(-1).data; };
  await submit();
  const call=(await view()).pluginCalls[0];
  const approved=await fx.api('plugin/call',{session:fx.sid,id:call.id,action:'once'});
  assert.match(JSON.parse(approved.output).version,/^[0-9a-f]{64}$/);
  assert.deepEqual((await submit()).blocked,[file]);
  const options={editSources:[call.id]};
  for (let i=0;i<2;i++) assert.deepEqual((await submit(options)).blocked,[file]);
  assert.equal((await view()).edits.length,0);
  await submit(options);
  const [edit]=(await view()).edits;
  assert.equal(edit.before,original);
  assert.equal(edit.after,original.replace('count = 0','count = 1'));
  assert.equal(edit.status,'pending');
  const review=action=>fx.api('edit',{session:fx.sid,action,id:edit.id});
  await review('apply');
  assert.equal(fs.readFileSync(disk,'utf8'),edit.after);
  await review('undo');
  assert.equal(fs.readFileSync(disk,'utf8'),original);
  fs.appendFileSync(disk,'// handwritten');
  for (const route of ['prompt','prompt/context']) {
    const stale=await fx.raw(route,{session:fx.sid,id:randomUUID(),mode:'build',text:'retry',...options});
    assert.equal((await stale.json()).code,'file_changed');
  }
  const other=await fx.api('session/new',{title:'Elsewhere'});
  assert.equal((await send(fx,'build',{session:other.id,...options})).status,400);
  assert.equal(requests.length,5);
  assert.ok(fs.readFileSync(disk,'utf8').endsWith('// handwritten'));
});

test('native chat calls and manual TODO edits resume after restart without replay or granting unrelated access', async t=>{
  const fx=await fixture(t),file='README.md',requests=[];
  const base=await endpoint(t,(_req,res,b)=>{
    requests.push(b);
    const name=b.tools.find(tool=>tool.function.name.startsWith('read-lines_')).function.name;
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    const delta=(delta,finish_reason=null)=>res.write('data: '+JSON.stringify({choices:[{delta,finish_reason}]})+'\n\n');
    if(requests.length===1) {
      delta({tool_calls:[{index:0,type:'function',id:'call-123',function:{name,arguments:'{"path":'}}]});
      delta({tool_calls:[{index:0,function:{arguments:'"README.md"}'}}]});
      delta({},'tool_calls');
    } else delta({content:requests.length===2 ? fenced('Edit',{patches:[{path:file,oldText:'fixture',newText:'done'}]}) : 'Finished.'},'stop');
    res.end('data: [DONE]\n\n');
  });
  const p={...defaults.providers[0],id:'native',base:base+'/v1',name:'Native',model:'fixture'};
  await fx.api('settings',{active:p.id,provider:p});
  const session=fx.sid, view=()=>fx.api('session?id='+session);
  await fx.api('task',{session,action:'add',text:'Change one line'});
  const taskId=(await view()).tasks[0].id;
  okEnd(await frames(await send(fx,'build',{taskId})));
  await fx.restart();
  const pending=await view(),call=pending.pluginCalls[0];
  assert.equal(pending.agent.resume.lastApproval,call.id);
  const resume={resumeMessage:call.message,id:randomUUID(),editSources:[call.id]};
  assert.equal((await send(fx,'build',resume)).status,409);
  await fx.api('plugin/call',{session,id:call.id,action:'once'});
  await fx.restart();
  assert.equal((await view()).agent.resume.ready,true);
  const other=await fx.api('session/new',{title:'Another'});
  assert.equal((await send(fx,'build',{...resume,session:other.id})).status,409);
  assert.equal((await send(fx,'plan',resume)).status,409);
  okEnd(await frames(await send(fx,'build',resume)));
  okEnd(await frames(await send(fx,'build',resume)));
  assert.equal(requests.length,2);
  const history=requests[1].messages;
  assert.equal(history.find(m=>m.tool_calls).tool_calls[0].id,'call-123');
  const receipt=history.find(m=>m.role==='tool');
  assert.equal(receipt.tool_call_id,'call-123');
  assert.match(receipt.content,/Workspace test fixture/);
  assert.match(history.at(-1).content,/workspace\/README.md/);
  const edit=(await view()).edits[0];
  assert.equal(edit.status,'pending');
  assert.equal((await view()).agent.resume.ready,false);
  await fx.api('edit',{session,id:edit.id,action:'apply'});
  await fx.restart();
  okEnd(await frames(await send(fx,'build',{resumeMessage:edit.message})));
  const result=await view();
  assert.equal(result.agent.resume,undefined);
  assert.equal(result.messages.filter(m=>m.role==='user').length,1);
  assert.equal(result.taskRuns.length,1);
  assert.equal(result.tasks[0].done,0);
  assert.equal(result.taskRuns[0].status,'review');
  assert.equal(result.pluginCalls.length,1);
  assert.match(requests[2].messages.at(-1).content,/test done/);
  await fx.api('task/review',{session,id:result.taskRuns[0].id,action:'accept'});
  assert.ok((await view()).tasks[0].done);
});

test('build applies a patch, runs an offline test, repairs the failure and verifies the new version in one TODO', async t=>{
  const fx=await fixture(t),session=fx.sid;
  const sandbox=await fx.api('sandbox/status');
  if(!sandbox.supported) return t.skip(sandbox.reason);
  const file='README.md', view=()=>fx.api('session?id='+session);
  const patch=(oldText,newText)=>fenced('Fix',{patches:[{path:file,oldText,newText}]});
  const win=sandbox.backend==='appcontainer';
  const argv=win ? ['/d','/v:on','/c','set /p line=<README.md & if "!line!"=="# Workspace test correct" (echo verified_result) else (echo expected_correct 1>&2 & exit /b 1)'] :
    ['-c','read -r line < README.md; case "$line" in *correct) echo verified_result;; *) echo expected_correct >&2; exit 1;; esac'];
  const command={plugin:'nuvora-restricted-command',tool:'run',args:{program:win?'cmd.exe':'/bin/sh',argv,verify:true}};
  const verify=fenced('Verify',{plugins:[command]});
  const {requests}=await setupModel(t,fx,[patch('fixture','temporary'),verify,patch('temporary','correct'),verify,'All checked.']);
  await fx.api('settings',{approval:'full'});
  await fx.api('task',{session,action:'add',text:'Fix and check'});
  const taskId=(await view()).tasks[0].id;
  const input={id:randomUUID(),files:[file],restrictedCommands:true,taskId};
  okEnd(await frames(await send(fx,'build',input)));
  const result=await view();
  assert.equal(requests.length,5);
  assert.match(JSON.parse(result.pluginCalls[0].output).stderr,/expected_correct/);
  assert.match(JSON.parse(result.pluginCalls[1].output).stdout,/verified_result/);
  assert.match(JSON.stringify(requests[2].messages),/expected_correct/);
  assert.match(JSON.stringify(requests[4].messages),/verified_result/);
  assert.deepEqual(result.agent.checks.map(c=>[c.status,c.outdated]),[['failed',true],['passed',false]]);
  assert.deepEqual(result.pluginCalls.map(c=>c.status),['failed','done']);
  assert.deepEqual(result.edits.map(e=>e.status),['applied','applied']);
  assert.equal(result.tasks[0].done,0);
  assert.equal(result.taskRuns.length,1);
  assert.equal(result.agent.step,5);
  assert.equal(result.messages.at(-1).text,'All checked.');
  okEnd(await frames(await send(fx,'build',input)));
  assert.equal(requests.length,5);
});

test('Responses and Anthropic JSON and streaming pair native search and read outcomes with provider IDs',async t=>{
  for (const anthropic of [false,true]) {
    const fx=await fixture(t),requests=[];
    const base=await endpoint(t,(_req,res,body)=>{
      requests.push(body);
      const index=requests.length;
      const stream=events=>{
        res.writeHead(200,{'Content-Type':'text/event-stream'});
        for (const event of events) res.write('data: '+JSON.stringify(event)+'\n\n');
        res.end();
      };
      const json=value=>{res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(value));};
      if (index>2) return json(anthropic ? {content:[{type:'text',text:'Complete'}],stop_reason:'end_turn'} :
        {output_text:'Complete',status:'completed'});
      const tool=body.tools.find(tool=>tool.name.startsWith(index===1?'search-text_':'read-lines_'));
      const args=index===1?{query:'fixture'}:{path:'README.md'};
      const id='provider_'+index;
      if (anthropic) {
        const block={type:'tool_use',id,name:tool.name,input:args};
        if (index===2) return json({content:[block],stop_reason:'tool_use'});
        return stream([{type:'message_start',message:{}},{type:'content_block_start',index:0,content_block:{...block,input:{}}},
          ...['{"query":','"fixture"}'].map(partial_json=>({type:'content_block_delta',index:0,delta:{type:'input_json_delta',partial_json}})),
          {type:'content_block_stop',index:0},{type:'message_delta',delta:{stop_reason:'tool_use'}},{type:'message_stop'}]);
      }
      const item={type:'function_call',name:tool.name,id:'item_'+index,call_id:id,arguments:JSON.stringify(args),status:'completed'};
      if (index===2) return json({status:'completed',output:[item]});
      stream([{type:'response.output_item.added',output_index:0,item:{...item,arguments:'',status:'in_progress'}},
        {type:'response.function_call_arguments.delta',output_index:0,delta:'{"query":'},
        {type:'response.function_call_arguments.done',output_index:0,arguments:item.arguments},
        {type:'response.output_item.done',output_index:0,item},
        {type:'response.completed',response:{status:'completed',output:[item]}}]);
    });
    const provider={...defaults.providers.find(p=>p.kind===(anthropic?'anthropic':'compatible')),id:'wire',name:'Test',model:'test',
      base:base+(anthropic?'/v1':'/v1/responses'),promptCache:true};
    await fx.api('settings',{active:provider.id,provider,approval:'full'});
    okEnd(await frames(await send(fx,'plan')));
    assert.equal(requests.length,3);
    const third=requests[2];
    const items=anthropic ? third.messages.flatMap(m=>m.content) : third.input;
    const outputs=items.filter(item=>item.type===(anthropic?'tool_result':'function_call_output'));
    assert.deepEqual(outputs.map(item=>item.tool_use_id??item.call_id),['provider_1','provider_2']);
    assert.match(JSON.stringify(outputs[1]),/Workspace test fixture/);
    assert.equal((await fx.api('session?id='+fx.sid)).pluginCalls.length,2);
  }
});

test('invalid, mixed or replayed native calls never create a partial approval batch',async t=>{
  const fx=await fixture(t),session=fx.sid;
  let scenario='partial';
  const base=await endpoint(t,(_req,res,body)=>{
    const name=body.tools.find(item=>item.function.name.startsWith('read-lines_')).function.name;
    const call={id:'duplicate-id',type:'function',function:{name,arguments:'{"path":"README.md"}'}};
    const bad={...call,id:'bad',function:{name,arguments:'{"notAPath":4}'}};
    const tool_calls=scenario==='partial'?[call,bad]:scenario==='dupes'?[call,call]:[call];
    if (scenario==='unterminated') {
      res.writeHead(200,{'Content-Type':'text/event-stream'});
      return res.end('data: '+JSON.stringify({choices:[{delta:{tool_calls:[{...call,index:0}]}}]})+'\n\ndata: [DONE]\n\n');
    }
    if(scenario==='unknown') call.function.name='invented';
    if(scenario==='bad-json') call.function.arguments='{"path":';
    const content=scenario==='mixed'?fenced('Mixed',{plugins:[{plugin:workspaceToolSource,tool:'read-lines',args:{path:'README.md'}}]}):null;
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify({choices:[{message:{content,tool_calls},finish_reason:'tool_calls'}]}));
  });
  const p={...defaults.providers[0],id:'strict',base:base+'/v1',name:'Strict',model:'fixture'};
  await fx.api('settings',{active:p.id,provider:p,approval:'full'});
  const view=()=>fx.api('session?id='+session);
  for(scenario of ['partial','dupes','unterminated','unknown','bad-json','mixed','replay']) {
    const events=await frames(await send(fx,'build'));
    assert.equal(events.at(-1).event,'error',scenario);
    assert.equal(events.at(-1).data.code,'provider_format');
    assert.equal((await view()).pluginCalls.length,scenario==='replay'?1:0);
  }
  assert.equal((await view()).pluginCalls[0].status,'done');
});

test('explicitly unsupported function schemas fall back to the text protocol and retain the result',async t=>{
  const fx=await fixture(t),requests=[];
  const base=await endpoint(t,(_req,res,b)=>{
    requests.push(b);
    if(b.tools) {res.writeHead(400,{'Content-Type':'application/json'});return res.end(JSON.stringify({error:{param:'tools'}}));}
    const content=requests.length===2 ? fenced('Find',{plugins:[{plugin:workspaceToolSource,tool:'read-lines',args:{path:'README.md'}}]}) : 'OK';
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify({choices:[{message:{content},finish_reason:'stop'}]}));
  });
  const p={...defaults.providers[0],id:'fallback',base:base+'/v1',name:'Text',model:'fixture'};
  await fx.api('settings',{active:p.id,provider:p,approval:'full'});
  okEnd(await frames(await send(fx,'plan')));
  assert.deepEqual(requests.map(b=>!!b.tools),[true,false,false]);
  assert.match(JSON.stringify(requests.at(-1).messages),/Workspace test fixture/);
});

test('documented model and patch replacements compose, restore independently and cannot commit invalid content',async t=>{
  const fx=await fixture(t),session=fx.sid;
  const select=selections=>fx.api('plugin/runtime',{selections});
  const example=async name=>{
    const sample=JSON.parse(fs.readFileSync(new URL('../docs/examples/'+name+'.json',import.meta.url)));
    return enableRuntimePlugin(fx,sample.id,sample.runtime,sample);
  };
  const file='README.md',view=()=>fx.api('session?id='+session);
  const patch=(oldText,newText)=>({path:file,oldText,newText});
  const multi=fenced('Change',{patches:[patch('Workspace','Project'),patch('fixture','sample')]});
  const {requests}=await setupModel(t,fx,[multi,multi,multi]);
  const model=await example('structured-reader'),patcher=await example('single-patch');
  const run=async(data={})=>frames(await send(fx,'build',{files:[file],...data}));
  await select({model,patch:patcher});
  await fx.api('settings',{approval:'full'});
  okEnd(await run({text:'/read README.md'}));
  assert.equal((await view()).messages.at(-1).text,'Rows: 1');
  assert.equal(requests.length,0);
  await select({model:null});
  assert.deepEqual((await run()).at(-1).data.blocked,[file]);
  assert.equal((await view()).edits.length,0);
  const invalid=await enableRuntimePlugin(fx,'bad-patch',{patch:{code:'return {path:"elsewhere",content:123};'}});
  await select({patch:invalid});
  assert.equal((await run()).at(-1).data.code,'runtime_failed');
  assert.equal((await view()).edits.length,0);
  const policy=await enableRuntimePlugin(fx,'ask-edit',{approval:{code:"return args.operation==='edit'?'ask':args.decision;"}});
  await select({approval:policy,patch:patcher});
  await fx.api('plugin',{action:'disable',...patcher});
  okEnd(await run());
  const edit=(await view()).edits.at(-1);
  assert.equal(edit.after,'# Project test sample\n');
  assert.equal(edit.status,'applied');
  assert.equal(fs.readFileSync(path.join(fx.root,file),'utf8'),edit.after);
  await fx.api('edit',{session,id:edit.id,action:'undo'});
  assert.equal(fs.readFileSync(path.join(fx.root,file),'utf8'),edit.before);
  const daily=await fx.daily();
  assert.equal((await daily.raw('plugin/runtime',{selections:{patch:patcher}})).status,400);
});

test('agent state survives approval and restart, while changed components, denied calls and revoked grants stop continuation',async t=>{
  const fx=await fixture(t),session=fx.sid,view=()=>fx.api('session?id='+session);
  const loop=await enableRuntimePlugin(fx,'stateful',{agentLoop:{maxSteps:2,code:`
    if (!args.step) {
      const read=args.tools.find(tool=>tool.workspace==='read-lines');
      return {action:'tools',calls:[{plugin:read.plugin,tool:read.tool,args:{path:'README.md'}}],state:{label:'kept'}};
    }
    return {action:'reply',text:args.state.label+' '+args.previous.receipts[0].status};`}});
  const select=agentLoop=>fx.api('plugin/runtime',{selections:{agentLoop}});
  await select(loop);
  await fx.api('settings',{approval:'auto'});
  // Built-in reads in Build now run automatically unless an explicit rule
  // requests review. Exercise a real revocable grant on top of that rule.
  await fx.api('permissions/rule',{plugin:workspaceToolSource,tool:'read-lines',decision:'ask'});
  const act=async action=>{
    okEnd(await frames(await send(fx,'build')));
    const {id,message,status}=(await view()).pluginCalls.at(-1);
    assert.equal(status,'pending');
    await fx.api('plugin/call',{session,id,action});
    return {resumeMessage:message};
  };
  const once=await act('once');
  await fx.restart();
  okEnd(await frames(await send(fx,'build',once)));
  assert.equal((await view()).messages.at(-1).text,'kept done');
  const removed=await act('session');
  const [grant]=(await fx.api('permissions?session='+session)).grants;
  await fx.api('permissions/grant/revoke',{id:grant.id});
  assert.equal((await (await send(fx,'build',removed)).json()).code,'operation_permission_changed');
  const denied=await act('deny');
  assert.equal((await view()).agent.resume,undefined);
  assert.equal((await send(fx,'build',denied)).status,409);
  const stale=await act('once');
  await fx.api('plugin',{action:'disable',...loop});
  assert.equal((await (await send(fx,'build',stale)).json()).code,'runtime_changed');
  assert.equal((await view()).pluginCalls.length,4);
});

test('a file changed while the model generates a patch keeps the user version under full approval',async t=>{
  const fx=await fixture(t),file='README.md',disk=path.join(fx.root,file);
  const base=await endpoint(t,(_req,res,body)=>{
    assert.match(body.messages.at(-1).content,/Workspace test fixture/);
    fs.appendFileSync(disk,'handwritten\n');
    const content=fenced('Proposed',{patches:[{path:file,oldText:'fixture',newText:'model'}]});
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify({choices:[{message:{content},finish_reason:'stop'}]}));
  });
  const p={...defaults.providers[0],id:'editing',base:base+'/v1',name:'Editing',model:'fixture'};
  await fx.api('settings',{active:p.id,provider:p,approval:'full'});
  const events=await frames(await send(fx,'build',{files:[file]}));
  okEnd(events);
  assert.deepEqual(events.at(-1).data.blocked,[file]);
  assert.equal(fs.readFileSync(disk,'utf8'),'# Workspace test fixture\nhandwritten\n');
  assert.equal((await fx.api('session?id='+fx.sid)).edits.length,0);
});

test('a valid streamed call is neither queued nor retried when the connection ends before completion', {timeout:10000},async t=>{
  const fx=await fixture(t);
  const held=Promise.withResolvers(),release=Promise.withResolvers();
  t.after(()=>release.resolve());
  let requests=0;
  const base=await endpoint(t,async(_req,res,body)=>{
    requests++;
    const name=body.tools.find(item=>item.function.name.startsWith('read-lines_')).function.name;
    const tool_calls=[{index:0,id:'incomplete',type:'function',function:{name,arguments:'{"path":"README.md"}'}}];
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.write('data: '+JSON.stringify({choices:[{delta:{tool_calls}}]})+'\n\n');
    held.resolve();
    await release.promise;
    res.end();
  });
  const p={...defaults.providers[0],id:'interrupted',base:base+'/v1',name:'Incomplete',model:'fixture'};
  await fx.api('settings',{active:p.id,provider:p,approval:'full'});
  const view=()=>fx.api('session?id='+fx.sid);
  const output=send(fx,'plan').then(frames);
  await held.promise;
  try { assert.equal((await view()).pluginCalls.length,0); } finally { release.resolve(); }
  assert.equal((await output).at(-1).data.code,'provider_stream');
  assert.equal(requests,1);
  assert.equal((await view()).messages.length,0);
  assert.equal((await view()).pluginCalls.length,0);
});

test('explicit background approval, scoped paged evidence, incomplete checks and persistence',async t=>{
  const fx=await fixture(t),session=fx.sid;
  const sandbox=await enableRuntimePlugin(fx,'log-sandbox',{sandbox:{
    description:'Write a long build log',code:'return {code:args.program==="fail"?1:0,stdout:"输出".repeat(6000)+" end",stderr:"stack:27"};'
  }});
  await fx.api('plugin/runtime',{selections:{sandbox}});
  const command=program=>fenced('Verify',{plugins:[{plugin:'nuvora-restricted-command',tool:'run',args:{program,argv:[],verify:true}}]});
  const replies=[command('fail'),command('pass')];
  await setupModel(t,fx,replies);
  const view=()=>fx.api('session?id='+session);
  const run=async()=>{
    okEnd(await frames(await send(fx,'build',{restrictedCommands:true})));
    const id=(await view()).pluginCalls.at(-1).id;
    assert.equal((await fx.raw('plugin/call',{session,id,background:true,action:'always'})).status,400);
    assert.ok((await fx.api('plugin/call',{session,id,background:true,action:'once'})).background);
    const [job]=await fx.api('command/jobs',{session,wait:id});
    assert.equal(job.id,id);
    assert.ok(job.finished>=job.started);
    return id;
  };
  const id=await run();
  const result=await view();
  assert.equal(result.agent.checks[0].status,'failed');
  const receipt=JSON.parse(result.pluginCalls[0].output);
  assert.equal(receipt.log.omittedBytes,0);
  assert.equal(receipt.stderr,'stack:27');
  assert.ok(receipt.stdout.endsWith(' end'));
  assert.ok(receipt.coverage.files>=4);
  await fx.restart();
  const query={session,id,mode:'build',stream:'stdout'};
  const other=(await fx.api('session/new',{title:'isolated'})).id;
  assert.equal((await fx.raw('command/log',{...query,session:other})).status,404);
  assert.equal((await fx.raw('command/log',{...query,mode:'plan'})).status,404);
  let cursor,all='';
  do { const page=await fx.api('command/log',{...query,cursor});all+=page.text;cursor=page.next; } while(cursor);
  assert.equal(all,'输出'.repeat(6000)+' end');
  fs.writeFileSync(path.join(fx.root,'large.txt'),'x'.repeat(2200000));
  await run();
  assert.equal((await view()).agent.checks[0].status,'partial');
  replies.push(fenced('Inspect',{plugins:[{plugin:workspaceToolSource,tool:'read-result',args:{id,stream:'stderr'}}]}));
  okEnd(await frames(await send(fx,'build')));
  const last=(await view()).pluginCalls.at(-1);
  const checked=await fx.api('plugin/call',{session,id:last.id,action:'once'});
  assert.equal(JSON.parse(checked.output).text,'stack:27');
  await fx.api('session/clear',{session});
  assert.equal((await fx.raw('command/log',query)).status,404);
});

async function delayedModel(t,fx,reply,followup='Investigated without writes'){
  const ready=Promise.withResolvers(),finish=Promise.withResolvers(),requests=[];
  const base=await endpoint(t,async(_req,res,body)=>{
    requests.push(body);
    if (requests.length===1) { ready.resolve(); await finish.promise; }
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.end('data: '+JSON.stringify({choices:[{delta:{content:requests.length===1?reply:followup}}],usage:{prompt_tokens:120,completion_tokens:15}})+'\n\ndata: [DONE]\n\n');
  });
  const p={...defaults.providers[0],id:'slow',base:base+'/v1',name:'Slow',model:'slow-test',inputRate:2,outputRate:5};
  await fx.api('settings',{active:p.id,provider:p,key:'offline-fixture'});
  return {ready:ready.promise,finish:finish.resolve,requests};
}

test('live steer discards in-flight writes, isolates a queued turn and keeps read-only across restart',async t=>{
  const fx=await fixture(t),session=fx.sid,id=randomUUID();
  await fx.api('settings',{approval:'full'});
  const file='unsafe.txt',edit=fenced('Proposed',{edits:[{path:file,content:'should never be written'}]});
  const model=await delayedModel(t,fx,edit);
  const pending=send(fx,'build',{id,text:'Review an implementation'});
  await model.ready;
  const control=(action,extra={})=>fx.api('agent/control',{session,run:id,action,...extra});
  assert.equal((await control('status')).run.status,'running');
  assert.equal((await fx.raw('agent/control',{session,run:randomUUID(),action:'steer',text:'stale'})).status,409);
  await control('steer',{text:'只读，不再修改。检查边界'});
  await control('configure',{readOnly:true});
  assert.equal((await fx.raw('agent/control',{session,action:'configure',readOnly:false})).status,409);
  await control('queue',{text:'Later: inspect clients'});
  model.finish();
  okEnd(await frames(await pending));
  const view=()=>fx.api('session?id='+session);
  const state=await view();
  assert.equal(state.edits.length,0);
  assert.equal(state.control.run.steps,2);
  assert.equal(state.control.run.tokens,270);
  assert.equal(state.control.run.status,'complete');
  assert.equal(model.requests.length,2);
  assert.match(JSON.stringify(model.requests[1]),/只读，不再修改/);
  assert.doesNotMatch(JSON.stringify(model.requests[1]),/Later: inspect clients/);
  assert.ok(state.messages.some(m=>m.role==='user' && m.text.includes('只读')));
  assert.equal(state.control.inputs.length,1);
  await fx.restart();
  assert.equal((await view()).control.readOnly,true);
  const [queued]=(await view()).control.inputs;
  okEnd(await frames(await send(fx,'plan',{text:queued.text,queuedInput:queued.id})));
  assert.equal((await view()).control.inputs.length,0);
  assert.ok(!fs.existsSync(path.join(fx.root,file)));
});

test('locking a session revokes old approvals, refuses new edits, and is isolated by session and core',async t=>{
  const fx=await fixture(t),session=fx.sid;
  const edit=fenced('Request',{edits:[{path:'new.txt',content:'data'}]});
  await setupModel(t,fx,[edit,edit]);
  const view=()=>fx.api('session?id='+session);
  okEnd(await frames(await send(fx,'build')));
  const original=(await view()).edits[0];
  assert.equal(original.status,'pending');
  assert.equal((await view()).control.run.status,'review');
  const lock=readOnly=>fx.api('agent/control',{session,action:'configure',readOnly});
  await lock(true);
  assert.equal((await view()).edits[0].status,'rejected');
  assert.equal((await view()).control.run.status,'blocked');
  assert.equal((await fx.raw('edit',{session,id:original.id,action:'apply'})).status,403);
  await fx.api('settings',{approval:'full'});
  okEnd(await frames(await send(fx,'build')));
  assert.equal((await view()).control.run.status,'readOnly');
  assert.equal((await view()).edits.length,1);
  const other=await fx.api('session/new',{});
  assert.equal((await fx.api('agent/control',{session:other.id,action:'status'})).readOnly,false);
  const daily=await fx.daily();
  assert.ok(!(await daily.raw('agent/control',{session:daily.sid,action:'configure',readOnly:true})).ok);
  await lock(false);
  assert.equal((await fx.raw('edit',{session,id:original.id,action:'apply'})).status,409);
  assert.ok(!fs.existsSync(path.join(fx.root,'new.txt')));
});

test('run budgets stop subsequent calls and record the reason and actual usage',async t=>{
  const fx=await fixture(t),session=fx.sid;
  const read=fenced('Inspect',{plugins:[{plugin:workspaceToolSource,tool:'read-lines',args:{path:'README.md'}}]});
  const {requests}=await setupModel(t,fx,Array(12).fill(read));
  await fx.api('settings',{approval:'full'});
  const configure=(limits)=>fx.api('agent/control',{session,action:'configure',readOnly:false,steps:6,usd:0,tokens:0,...limits});
  for(const [limits,status,steps] of [[{tokens:140},'tokenBudget',2],[{usd:0.0001},'costBudget',1],[{steps:3},'stepBudget',3],[{steps:25},'stalled',4]]){
    await configure(limits);
    const before=requests.length;
    okEnd(await frames(await send(fx,'plan')));
    const {control}=await fx.api('session?id='+session);
    assert.equal(control.run.status,status);
    assert.equal(requests.length-before,steps);
    assert.equal(control.run.steps,steps);
    assert.equal(control.run.tokens,steps*132);
    assert.ok(Math.abs(control.run.usd-steps*0.00015)<1e-9);
  }
  await assert.rejects(configure({steps:33}));
});

test('pause at a model boundary keeps prior evidence and resumes only on explicit request',async t=>{
  const fx=await fixture(t),session=fx.sid,id=randomUUID();
  await fx.api('settings',{approval:'full'});
  const read=fenced('Inspect',{plugins:[{plugin:workspaceToolSource,tool:'read-lines',args:{path:'README.md'}}]});
  const model=await delayedModel(t,fx,read);
  const response=send(fx,'plan',{id});
  await model.ready;
  await fx.api('agent/control',{session,action:'pause',run:id});
  model.finish();
  okEnd(await frames(await response));
  const state=await fx.api('session?id='+session);
  assert.equal(state.control.run.status,'paused');
  assert.equal(model.requests.length,1);
  if(state.pluginCalls[0]?.status==='pending') await fx.api('plugin/call',{session,id:state.pluginCalls[0].id,action:'once'});
  okEnd(await frames(await send(fx,'plan',{resumeMessage:id})));
  assert.equal(model.requests.length,2);
  assert.equal((await fx.api('session?id='+session)).control.run.status,'complete');
});

test('fork through a single turn retains exact attachments and origins, with no grant or tool state and no double billing',async t=>{
  const fx=await fixture(t);
  const proposal=fenced('Draft',{edits:[{path:'idea.txt',content:'proposal'}]});
  await setupModel(t,fx,[proposal,'Later reply']);
  const part={name:'evidence.txt',type:'text',data:'Original attachment'};
  okEnd(await frames(await send(fx,'build',{attachments:[part]})));
  okEnd(await frames(await send(fx,'plan',{text:'Later message'})));
  const source=await fx.api('session?id='+fx.sid);
  const before=(await fx.api('bootstrap')).usage;
  const message=source.messages[1].id;
  const {id}=await fx.api('session/fork',{session:fx.sid,title:'Alternate approach',message});
  const fork=await fx.api('session?id='+id);
  assert.equal(fork.messages.length,2);
  assert.deepEqual(fork.fork,{parent:fx.sid,message});
  assert.equal(fork.messages[1].origin,source.messages[1].id);
  assert.notEqual(fork.messages[1].id,message);
  assert.equal(fork.edits.length+fork.pluginCalls.length,0);
  assert.deepEqual((await fx.api('bootstrap')).usage,before);
  assert.equal((await fx.api('session/archive?format=json&id='+id)).messages[0].parts[0].data,part.data);
  assert.equal((await fx.raw('session/fork',{session:id,message})).status,404);
  await fx.api('session/clear',{session:fx.sid});
  assert.equal((await fx.api('session?id='+id)).messages.length,2);
});

test('parallel read-only investigations isolate scope, trace costs and allow individual cancellation without executing a model edit',async t=>{
  const fx=await fixture(t),session=fx.sid;
  const report=fenced('See src/greeting.ts:1',{edits:[{path:'blocked.txt',content:'not allowed'}]});
  const delayed=await delayedModel(t,fx,report,report);
  const tasks=['src/greeting.ts','README.md'].map((file,i)=>({question:'Inspect '+i,files:[{path:file,start:1,end:1}]}));
  const action=(name,fields={})=>fx.api('agent/investigate',{session,action:name,...fields});
  await assert.rejects(action('start',{tasks}));
  await assert.rejects(action('start',{confirm:true,tasks:[...tasks,{question:'Invalid',files:[{path:'../secret'}]}]}));
  assert.equal((await action('list')).length,0);
  const started=await action('start',{tasks,confirm:true});
  assert.equal(started.length,2);
  await delayed.ready;
  for(let i=0;i<100 && delayed.requests.length<2;i++)await new Promise(r=>setTimeout(r,10));
  assert.equal(delayed.requests.length,2);
  const first=started.find(row=>JSON.stringify(delayed.requests[0]).includes(row.question));
  const other=started.find(row=>row.id!==first.id);
  assert.ok(first&&other);
  const finished=(await action('wait',{id:other.id})).find(row=>row.id===other.id);
  assert.equal(finished.status,'done');
  assert.equal(finished.input,120);
  assert.ok(finished.cost>0);
  assert.equal(finished.evidence.length,1);
  assert.equal(finished.evidence[0].end,1);
  assert.ok(!JSON.stringify(delayed.requests[0]).includes(other.evidence[0].path));
  assert.equal((await fx.raw('session/clear',{session})).status,409);
  const outsider=(await fx.api('session/new',{})).id;
  assert.equal((await fx.raw('agent/investigate',{session:outsider,action:'cancel',id:first.id})).status,404);
  const cancelled=await action('cancel',{id:first.id});
  delayed.finish();
  assert.equal(cancelled.find(row=>row.id===first.id).status,'cancelled');
  assert.equal((await fx.api('session?id='+session)).messages.length,0);
  const child=await fx.api('session?id='+finished.child);
  assert.equal(child.edits.length+child.pluginCalls.length,0);
  assert.equal(child.control.readOnly,true);
  assert.equal(child.messages.length,2);
  assert.ok(!fs.existsSync(path.join(fx.root,'blocked.txt')));
  await fx.restart();
  assert.equal((await action('list')).length,2);
});

test('built-in activity is bounded, private, scoped and cannot interrupt a completed action',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nuvora-activity-'));
  const store=await Store.open(path.join(dir,'history.sqlite'));
  t.after(()=>{store.db.close();fs.rmSync(dir,{recursive:true,force:true});});
  const project=store.openProject(dir).id;
  const session=store.session(project,'First'), other=store.session(project,'Second');
  const rows=()=>hookHistory(store,project,session,true);
  beforeHook(store,project,'git',{session,action:'status'})('done');
  beforeHook(store,project,'git',{session,action:'preview'})('done');
  beforeHook(store,project,'git',{session,action:'diff'})('done');
  beforeHook(store,project,'model',{session:other,model:'private-model'})('done');
  assert.deepEqual(rows(),[]);
  beforeHook(store,project,'tool',{session,tool:'private-tool',program:'private-program'})('private error details');
  beforeHook(store,project,'edit',{session,action:'undo',paths:['private-file']})('done');
  beforeHook(store,project,'git',{session,action:'commit',paths:['private-file']})('done');
  assert.deepEqual(rows().map(row=>[row.event,row.note,row.decision]),[
    ['git.after','git.commit','done'],['edit.after','edit.undo','done'],['tool.after',null,'failed'],
  ]);
  assert.doesNotMatch(JSON.stringify(rows()),/private/);
  assert.deepEqual(hookHistory(store,project,session),[]);
  store.tx(()=>{
    for(let i=0;i<210;i++)beforeHook(store,project,'model',{session})('done');
  });
  assert.equal(rows().length,60);
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM hook_events WHERE project=?').get(project).n,200);
  const finish=beforeHook(store,project,'edit',{session,action:'apply'});
  store.db.prepare('DELETE FROM sessions WHERE id=?').run(session);
  assert.doesNotThrow(()=>finish('done'));
  assert.deepEqual(rows(),[]);
});
test('user-selected lifecycle hooks veto before writes, compose service dependencies and never grant approval',async t=>{
  const fx=await fixture(t),session=fx.sid;
  const sample=JSON.parse(fs.readFileSync(new URL('../docs/examples/agent-guards.json',import.meta.url)));
  const hooks=await enableRuntimePlugin(fx,sample.id,sample.runtime,sample);
  const checkService=await enableRuntimePlugin(fx,'read-guard',{'service:guard':{code:`
    if(args.event==='tool.before' && args.tool==='read-lines') return {decision:'deny',note:'No read'};
    return {};
  `}});
  const select=selections=>fx.api('plugin/runtime',{selections});
  const events=()=>fx.api('agent/hooks',{session});
  const activity=()=>fx.api('agent/hooks',{session,includeBuiltIn:true});
  const view=()=>fx.api('session?id='+session);
  const edit=fenced('Proposal',{edits:[{path:'generated/test.txt',content:'secret-file-body'}]});
  const call=fenced('Read',{plugins:[{plugin:workspaceToolSource,tool:'read-lines',args:{path:'README.md'}}]});
  await setupModel(t,fx,[edit,call,call,call]);
  await select({hooks,'service:guard':checkService});
  okEnd(await frames(await send(fx,'build',{text:'keep request private'})));
  const proposed=(await view()).edits.at(-1);
  assert.equal(proposed.status,'pending');
  const apply={session,id:proposed.id,action:'apply'};
  assert.equal((await fx.raw('edit',apply)).status,403);
  assert.equal((await view()).edits.at(-1).status,'pending');
  assert.ok(!fs.existsSync(path.join(fx.root,'generated/test.txt')));
  await fx.api('settings',{approval:'full'});
  okEnd(await frames(await send(fx,'plan')));
  assert.equal((await view()).pluginCalls.at(-1).error,'hook_denied');
  const rows=await events();
  assert.deepEqual(await activity(),rows,'selecting a hook replaces the built-in observer');
  for (const event of ['run.before','run.after','model.before','model.after','edit.before','tool.before'])assert.ok(rows.some(row=>row.event===event),event);
  assert.doesNotMatch(JSON.stringify(rows),/secret-file-body|keep request private/);
  assert.ok(rows.some(row=>row.decision==='deny' && row.note==='No read'));
  const broken=await enableRuntimePlugin(fx,'broken-guard',{hooks:{code:"return {decision:'allow',command:'invalid'};"}});
  await select({hooks:broken});
  assert.equal((await fx.raw('edit',apply)).status,422);
  const observer=await enableRuntimePlugin(fx,'observer',{hooks:{code:"if(args.event.endsWith('.after')) throw Error('post'); return {};"}});
  await select({hooks:observer});
  await fx.api('edit',apply);
  assert.equal(fs.readFileSync(path.join(fx.root,'generated/test.txt'),'utf8'),'secret-file-body');
  assert.equal((await events())[0].decision,'error');
  await fx.api('plugin',{action:'disable',...observer});
  assert.equal((await fx.api('overview')).runtimePlugins.hooks,undefined);
  const count=(await events()).length;
  await fx.api('settings',{approval:'manual'});
  okEnd(await frames(await send(fx,'plan')));
  assert.equal((await events()).length,count);
  const local=(await activity()).filter(row=>!row.provider);
  assert.deepEqual(local.map(row=>row.event),['run.after','model.after']);
  assert.ok(local.every(row=>!row.note));
  assert.doesNotMatch(JSON.stringify(local),/README|generated|secret-file-body|keep request private/);
  assert.equal((await view()).pluginCalls.at(-1).status,'pending');
  const id=(await view()).pluginCalls.at(-1).id;
  await fx.api('plugin/call',{session,id,action:'once'});
  assert.equal((await view()).control.run.status,'ready');
  assert.equal((await activity())[0].event,'tool.after');
  await fx.api('session/clear',{session});
  assert.deepEqual(await activity(),[]);
});
test('language service is independently replaceable and context ranking cannot fabricate remembered facts',async t=>{
  const fx=await fixture(t),session=fx.sid;
  const example=JSON.parse(fs.readFileSync(new URL('../docs/examples/agent-excerpts.json',import.meta.url)));
  const sample=await enableRuntimePlugin(fx,example.id,example.runtime,example);
  const target=path.join(fx.root,'src/greeting.ts');
  fs.appendFileSync(target,'\n// '+'x'.repeat(220000));
  const tool={plugin:workspaceToolSource,tool:'navigate-code',args:{action:'definition',path:'src/greeting.ts',line:1,column:17}};
  const {p}=await setupModel(t,fx,[fenced('Lookup',{plugins:[tool]}),'x'.repeat(8000)]);
  await fx.api('plugin/runtime',{selections:{language:sample,context:sample}});
  okEnd(await frames(await send(fx,'plan',{text:'Keep initial target'})));
  const [call]=(await fx.api('session?id='+session)).pluginCalls;
  const checked=await fx.api('plugin/call',{session,id:call.id,action:'once'});
  assert.equal(JSON.parse(checked.output).navigation.provider,example.name);
  assert.match(JSON.parse(checked.output).results[0].excerpt,/function greet/);
  okEnd(await frames(await send(fx,'plan',{text:'Long reply'})));
  await fx.api('settings',{provider:{...p,context:2048},trim:true});
  const preview=()=>fx.api('prompt/context',{session,mode:'plan',text:'Now'});
  assert.deepEqual((await preview()).summary.items.map(item=>item.text),['Keep initial target']);
  const bad=await enableRuntimePlugin(fx,'bad-rank',{context:{code:"return ['invented'];"}});
  await fx.api('plugin/runtime',{selections:{context:bad}});
  await assert.rejects(preview(),/runtime_failed/);
  await fx.api('plugin/runtime',{selections:{context:null,language:null}});
  assert.ok((await preview()).summary.items.length>1);
});

test('enabled extensions join suitable turns automatically and a disconnected tool does not block its neighbors',async t=>{
  const fx=await fixture(t);
  for (let i=0;i<6;i++) {
    const id='ready-'+i;
    const tools=[...examplePlugin.tools];
    if (!i) tools.push({id:'later',description:'Requires a gateway',openClaw:'search',files:'none',parameters:{}});
    await enableRuntimePlugin(fx,id,undefined,{modes:['plan'],tools});
  }
  const calls=[{plugin:'ready-5',tool:'count',args:{text:'hello world'}}];
  const {requests}=await setupModel(t,fx,[fenced('Call it.',{plugins:calls}),'No tools here','Explicit restriction']);
  okEnd(await frames(await send(fx,'plan')));
  assert.ok(requests[0].tools.some(tool=>tool.function.name.startsWith('count_')));
  assert.equal(requests[0].tools.filter(tool=>tool.function.name.startsWith('count_')).length,6);
  assert.doesNotMatch(JSON.stringify(requests[0].tools),/Requires a gateway/);
  const [{id,status}]=(await fx.api('session?id='+fx.sid)).pluginCalls;
  assert.equal(status,'pending');
  okEnd(await frames(await send(fx,'build')));
  okEnd(await frames(await send(fx,'plan',{pluginIds:[]})));
  for(const request of requests.slice(1))assert.ok(!request.tools.some(tool=>tool.function.name.startsWith('count_')));
  const before=(await fx.api('overview')).plugins.find(p=>p.manifest.id==='ready-5');
  await fx.api('plugin',{action:'save',id:before.manifest.id,revision:before.revision,
    source:JSON.stringify({...before.manifest,tools:before.manifest.tools.map(tool=>({...tool,files:'selected'}))})});
  assert.equal((await fx.api('overview')).plugins.find(p=>p.manifest.id==='ready-5').enabled,false);
  assert.equal((await fx.api('plugin/call',{session:fx.sid,id,action:'once'})).error,'plugin_changed');
  assert.equal((await fx.raw('plugin',{action:'save',source:JSON.stringify({...examplePlugin,id:'nuvora-web-search'})})).status,400);
});

test('search keys are private, scoped and removable, and changing the service invalidates a pending request',async t=>{
  const keys={work:new Map(),daily:new Map()};
  const vault={supported:()=>true,read:core=>new Map(keys[core]),set(core,id,entry){
    if(entry)keys[core].set(id,entry);else keys[core].delete(id);
  }};
  const fx=await fixture(t,{modelVault:vault}),daily=await fx.daily();
  assert.equal((await fx.raw('web-search',{choice:'custom',url:'https://example.com'})).status,400);
  assert.equal((await fx.raw('web-search',{choice:'exa',key:'not-for-exa'})).status,400);
  assert.equal((await fx.raw('web-search',{choice:'brave'})).status,400);
  const key='local-search-fixture';
  const choice=await fx.api('web-search',{choice:'brave',key});
  assert.equal(choice.hasBraveKey,true);
  assert.equal((await daily.api('web-search')).hasBraveKey,false);
  assert.equal(keys.daily.size,0);
  assert.equal(keys.work.size,1);
  await fx.restart();
  assert.deepEqual(await fx.api('web-search'),choice);
  for (const route of ['web-search','bootstrap','workspace','permissions']) assert.ok(!JSON.stringify(await fx.api(route)).includes(key));
  const options={plugin:'nuvora-web-search',tool:'search'};
  const proposed=query=>fenced('Searching',{plugins:[{...options,args:{query}}]});
  await setupModel(t,fx,[proposed('password=do-not-share'),proposed('Documentation')]);
  okEnd(await frames(await send(fx,'plan')));
  assert.equal((await fx.api('session?id='+fx.sid)).pluginCalls.length,0);
  okEnd(await frames(await send(fx,'plan')));
  const [pending]=(await fx.api('session?id='+fx.sid)).pluginCalls;
  assert.equal(pending.target,'web:brave');
  await fx.api('web-search',{choice:'exa'});
  assert.equal((await fx.api('web-search',{forget:true})).choice,'exa');
  const refused=await fx.api('plugin/call',{session:fx.sid,id:pending.id,action:'once'});
  assert.equal(refused.error,'web_search_changed');
  assert.equal(keys.work.size,0);
  await fx.restart();
  assert.deepEqual(await fx.api('web-search'),{choice:'exa',active:'exa',hasBraveKey:false,persistent:true});
});

test('a selected search executor works without platform credentials and disabling it restores the host',async t=>{
  const fx=await fixture(t);
  const tools=await enableRuntimePlugin(fx,'local-search',{tools:{
    targets:['search'],code:"return {query:args.input.query,source:args.target};",
  }});
  assert.equal((await fx.api('bootstrap')).webSearchAvailable,false);
  await fx.api('plugin/runtime',{selections:{tools}});
  assert.equal((await fx.api('bootstrap')).webSearchAvailable,true);
  const request={plugin:'nuvora-web-search',tool:'search',args:{query:'local index'}};
  await setupModel(t,fx,[fenced('Looking up',{plugins:[request]})]);
  okEnd(await frames(await send(fx,'plan')));
  const [call]=(await fx.api('session?id='+fx.sid)).pluginCalls;
  assert.equal(call.toolExecutor,tools.id);
  const result=await fx.api('plugin/call',{session:fx.sid,id:call.id,action:'once'});
  assert.deepEqual(JSON.parse(result.output),{query:'local index',source:'search'});
  await fx.api('plugin',{action:'disable',...tools});
  assert.equal((await fx.api('bootstrap')).webSearchAvailable,false);
  assert.equal((await fx.api('web-search',{choice:'exa'})).active,'exa');
});

test('changing search provider aborts an in-flight search without resending the query', {timeout:12_000}, async t=>{
  const fx=await fixture(t);
  const request={plugin:'nuvora-web-search',tool:'search',args:{query:'Public documentation'}};
  await fx.api('web-search',{choice:'brave',key:'fixture-key'});
  await setupModel(t,fx,[fenced('Look this up',{plugins:[request]})]);
  okEnd(await frames(await send(fx,'plan')));
  const [call]=(await fx.api('session?id='+fx.sid)).pluginCalls;
  const started=Promise.withResolvers();
  const original=globalThis.fetch, requests=[];
  t.mock.method(globalThis,'fetch',(url,init)=>{
    if (!String(url).startsWith('https:')) return original(url,init);
    requests.push(String(url));
    started.resolve(init.signal);
    return new Promise((_,reject)=>init.signal.addEventListener('abort',()=>reject(init.signal.reason),{once:true}));
  });
  const response=fx.api('plugin/call',{session:fx.sid,id:call.id,action:'once'});
  const signal=await started.promise;
  await fx.api('web-search',{choice:'exa'});
  const stopped=await response;
  assert.equal(stopped.error,'web_search_changed');
  assert.equal(stopped.status,'failed');
  assert.equal(signal.aborted,true);
  assert.deepEqual(requests,['https://api.search.brave.com/res/v1/web/search']);
});

test('stale TODO toggle, remove and edit requests cannot act on a rewritten task',async t=>{
  const fx=await fixture(t),session=fx.sid;
  await fx.api('task',{session,action:'add',text:'First'});
  const read=async()=>(await fx.api('session?id='+session)).tasks[0];
  const {id,revision}=await read();
  await fx.api('task',{session,id,action:'edit',text:'Second'});
  for(const patch of [{action:'toggle',done:true},{action:'edit',text:'stale'},{action:'remove'}]){
    const result=await fx.raw('task',{session,id,expectedRevision:revision,...patch});
    assert.equal(result.status,409);
    assert.equal((await result.json()).code,'task_changed');
  }
  const current=await read();
  assert.equal(current.text,'Second');
  assert.equal(current.done,0);
  await fx.api('task',{session,id,action:'toggle',expectedRevision:current.revision,done:true});
  assert.equal((await read()).done,1);
});

test('an image one byte over the per-file limit is rejected before model generation',async t=>{
  const fx=await fixture(t);
  const {requests}=await setupModel(t,fx,['wrongly accepted']);
  const bytes=Buffer.alloc(2_097_153);
  bytes.write('GIF89a');
  const res=await send(fx,'build',{attachments:[{type:'image',name:'large.gif',mime:'image/gif',data:bytes.toString('base64')}]});
  const error=res.ok?(await frames(res)).at(-1).data:await res.json();
  assert.equal(error.code,'attachment_large');
  assert.equal(requests.length,0);
});

test('read-only preview supports inspection size without expanding editing or automatic file selection',async t=>{
  const fx=await fixture(t),daily=await fx.daily();
  const file='preview.txt',url='file?path='+file;
  const put=text=>fs.writeFileSync(path.join(fx.root,file),text);
  put('中'.repeat(43690)+'ab');
  const edge=await fx.api(url+'&preview=1');
  assert.equal(edge.bytes,131072);
  assert.equal(edge.canAttach,true);
  assert.match(edge.version,/^[0-9a-f]{64}$/);
  put('中'.repeat(43691));
  assert.equal((await fx.api(url+'&preview=1')).canAttach,false);
  assert.equal((await fx.raw(url)).status,413);
  assert.equal((await daily.raw(url+'&preview=1')).status,404);
  const {requests}=await setupModel(t,fx,['Should never be reached']);
  const result=await send(fx,'build',{files:[file]});
  assert.equal((result.ok?(await frames(result)).at(-1).data:await result.json()).code,'file_large');
  assert.equal(requests.length,0);
  put('a'.repeat(2*1024*1024));
  assert.equal((await fx.api(url+'&preview=1')).text.length,2*1024*1024);
  put('a'.repeat(2*1024*1024+1));
  assert.equal((await (await fx.raw(url+'&preview=1')).json()).code,'inspection_large');
  put('a\0b');
  assert.equal((await fx.raw(url+'&preview=1')).status,415);
});

test('a leading space in a selected file cannot redirect a model read or an automatic write to its sibling',async t=>{
  const fx=await fixture(t);
  const file=' item.txt',other='item.txt';
  fs.writeFileSync(path.join(fx.root,file),'requested bytes');
  fs.writeFileSync(path.join(fx.root,other),'unselected sibling bytes');
  const {requests}=await setupModel(t,fx,[
    fenced('Update',{edits:[{path:other,content:'unexpected change'}]}),
    fenced('Update',{patches:[{path:file,oldText:'requested',newText:'updated'}]}),
  ]);
  await fx.api('settings',{approval:'full'});
  okEnd(await frames(await send(fx,'build',{files:[file]})));
  assert.equal(fs.readFileSync(path.join(fx.root,other),'utf8'),'unselected sibling bytes');
  assert.doesNotMatch(JSON.stringify(requests[0]),/unselected sibling bytes/);
  assert.match(JSON.stringify(requests[0]),/requested bytes/);
  okEnd(await frames(await send(fx,'build',{files:[file]})));
  assert.equal(fs.readFileSync(path.join(fx.root,file),'utf8'),'updated bytes');
  const view=await fx.api('session?id='+fx.sid);
  assert.deepEqual(view.edits.map(edit=>edit.path),[file]);
  await fx.api('edit',{action:'undo',session:fx.sid,id:view.edits[0].id});
  assert.equal(fs.readFileSync(path.join(fx.root,file),'utf8'),'requested bytes');
});

test('an investigation keeps the exact selected path in evidence and in a restored archive',async t=>{
  const fx=await fixture(t);
  const file=' scope.md';
  fs.writeFileSync(path.join(fx.root,file),'right evidence');
  fs.writeFileSync(path.join(fx.root,file.trim()),'different file');
  const {requests}=await setupModel(t,fx,['OK']);
  const [job]=await fx.api('agent/investigate',{session:fx.sid,action:'start',confirm:true,
    tasks:[{question:'Inspect one',files:[{path:file}]}]});
  await fx.api('agent/investigate',{session:fx.sid,action:'wait',id:job.id});
  assert.equal(job.evidence[0].path,file);
  assert.match(JSON.stringify(requests),/right evidence/);
  assert.doesNotMatch(JSON.stringify(requests),/different file/);
  const archive=id=>fx.api('session/archive?format=json&id='+id);
  const snapshot=await archive(job.child);
  const restored=await fx.api('session/import',snapshot);
  assert.equal((await archive(restored.id)).messages[0].parts[0].name,file+'#L1-L1');
});

test('invalid file names and invalid UTF-16 edits are never silently replaced on disk',async t=>{
  const fx=await fixture(t);
  const name='ok.txt';
  fs.writeFileSync(path.join(fx.root,name),'original');
  await setupModel(t,fx,[fenced('Answer',{edits:[{path:'a\ud800b.txt',content:'invalid name'},
    {path:name,content:'broken\udc00'}]})]);
  await fx.api('settings',{approval:'full'});
  okEnd(await frames(await send(fx,'build',{files:[name]})));
  assert.equal(fs.readFileSync(path.join(fx.root,name),'utf8'),'original');
  assert.equal(fs.existsSync(path.join(fx.root,'a\ufffdb.txt')),false);
  assert.equal((await fx.api('session?id='+fx.sid)).edits.length,0);
});

test('a one-line investigation sends only the requested line for classic CR and rejects phantom final lines',async t=>{
  const fx=await fixture(t);
  const {requests}=await setupModel(t,fx,['reviewed','unexpected']);
  const file='report.txt';
  const start=(line)=>({session:fx.sid,action:'start',confirm:true,
    tasks:[{question:'Inspect one line',files:[{path:file,start:line,end:line}]}]});
  fs.writeFileSync(path.join(fx.root,file),'first\rnot selected\rthird\r');
  const [job]=await fx.api('agent/investigate',start(1));
  await fx.api('agent/investigate',{session:fx.sid,action:'wait',id:job.id});
  assert.equal(job.evidence[0].text,'1 first');
  assert.doesNotMatch(JSON.stringify(requests[0]),/not selected|third/);
  fs.writeFileSync(path.join(fx.root,file),'only line\n');
  const rejected=await fx.raw('agent/investigate',start(2));
  assert.equal(rejected.status,400);
  assert.equal((await rejected.json()).code,'investigation_files');
  assert.equal(requests.length,1);
});

test('a backup of an investigation with a long project-relative label can be restored',async t=>{
  const fx=await fixture(t);
  await setupModel(t,fx,['reviewed']);
  const file='src/' + 'long-'.repeat(39) + 'item.ts';
  fs.writeFileSync(path.join(fx.root,file),'one\ntwo\n');
  const [job]=await fx.api('agent/investigate',{session:fx.sid,action:'start',confirm:true,
    tasks:[{question:'Read evidence',files:[{path:file,start:2,end:2}]}]});
  await fx.api('agent/investigate',{session:fx.sid,action:'wait',id:job.id});
  const archive=id=>fx.api('session/archive?format=json&id='+id);
  const backup=await archive(job.child);
  assert.equal(backup.messages[0].parts[0].name,file+'#L2-L2');
  const restored=await fx.api('session/import',backup);
  assert.deepEqual(await archive(restored.id),backup);
  const bad=structuredClone(backup);
  bad.messages[0].parts[0].name='z'.repeat(201);
  assert.equal((await fx.raw('session/import',bad)).status,400);
});

test('project and core usage agree with reports on cache, duplicate origins and user metadata',async t=>{
  const fx=await fixture(t);
  const created=Date.now();
  const backup={format:'nuvora-session',version:1,core:'work',title:'Cache sample',tasks:[],messages:[
    {role:'user',created,text:'question',parts:[],input:500,output:100,cost:7,origin:'user'},
    {role:'assistant',created,text:'answer',parts:[],input:100,output:10,cost:0.05,origin:'answer',cache:{read:30,write:12}},
  ]};
  const first=await fx.api('session/import',backup);
  await fx.api('session/import',backup);
  const {boot}=await fx.api('workspace?session='+first.id);
  const options={from:created-1000,to:created+1000,timezone:'UTC',scope:'project'};
  const report=await fx.api('usage/report?'+new URLSearchParams(options));
  assert.equal(report.totals.measured,1);
  assert.equal(report.totals.input,100);
  assert.deepEqual(report.totals.cache,{read:30,write:12,input:100,turns:1});
  assert.deepEqual(boot.usage,report.totals);
  assert.deepEqual(boot.coreUsage,report.totals);
});

test('missing confirmation fields cannot uncheck a TODO or reject a pending plan',async t=>{
  const fx=await fixture(t),session=fx.sid;
  await fx.api('task',{session,action:'add',text:'Done'});
  const view=()=>fx.api('session?id='+session);
  const {id}= (await view()).tasks[0];
  await fx.api('task',{session,action:'toggle',id,done:true});
  await setupModel(t,fx,[fenced('Next steps',{tasks:['Review']})]);
  okEnd(await frames(await send(fx,'plan')));
  const plan=(await view()).plans[0].id;
  for (const data of [undefined,'false',null,0]) {
    assert.equal((await fx.raw('task',{session,action:'toggle',id,done:data})).status,400);
    assert.equal((await fx.raw('plan',{session,id:plan,accept:data})).status,400);
  }
  const saved=await view();
  assert.equal(saved.tasks[0].done,1);
  assert.equal(saved.plans[0].status,'pending');
  await fx.api('task',{session,action:'toggle',id,done:false});
  await fx.api('plan',{session,id:plan,accept:false});
  assert.equal((await view()).plans[0].status,'rejected');
});

test('theme and component selection changes invalidate other windows of this project only',async t=>{
  const fx=await fixture(t), daily=await fx.daily();
  const activity=async target=>(await target.api('sync/activity?session='+target.sid)).pluginRevision;
  const initial=await activity(daily);
  const component={...exampleTheme,id:'other-composer',theme:undefined,
    customization:{api:1,permission:'ui.customization',components:{composer:{style:{radius:10}}}}};
  const theme=await enableRuntimePlugin(fx,exampleTheme.id,undefined,exampleTheme);
  const widget=await enableRuntimePlugin(fx,component.id,undefined,component);
  const change=async data=>{
    const before=await activity(fx);
    await fx.api('plugin',data);
    assert.notEqual(await activity(fx),before);
    assert.equal(await activity(daily),initial);
  };
  await change({action:'theme',id:''});
  await change({action:'theme',...theme});
  await change({action:'components-reset',...widget});
  await change({action:'components-apply',...widget});
});

test('concurrent runtime edits detect conflicts per component and save all changes atomically', async t=>{
  const fx=await fixture(t);
  const first=await enableRuntimePlugin(fx,'first-storage',{storage:{images:'binary'},session:{order:'title'}});
  const second=await enableRuntimePlugin(fx,'second-storage',{storage:{images:'inline'}});
  const read=async ()=>(await fx.api('overview')).runtimePlugins;
  const update=(selections,expectedRevisions)=>fx.raw('plugin/runtime',{selections,expectedRevisions});
  assert.ok((await update({storage:first},{storage:null})).ok);
  assert.ok((await update({storage:second},{storage:first.revision})).ok);
  const stale=await update({session:first,storage:null},{session:null,storage:first.revision});
  assert.equal(stale.status,409);
  assert.equal((await stale.json()).code,'plugin_changed');
  assert.deepEqual(await read(),{storage:second.id});
  assert.ok((await update({session:first},{session:null})).ok);
  assert.deepEqual(await read(),{storage:second.id,session:first.id});
  assert.ok((await update({storage:null},{storage:second.revision})).ok);
  assert.deepEqual(await read(),{session:first.id});
  await fx.api('plugin',{action:'disable',...first});
  assert.deepEqual(await read(),{});
});

test('local history refresh follows committed changes in the selected project without reordering sessions', async t=>{
  const {trackHistory}=await import('../dist/server/history.js');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'signal-history-'));
  const store=await Store.open(path.join(dir,'test.sqlite'));
  t.after(()=>{store.db.close();fs.rmSync(dir,{recursive:true,force:true});});
  const revision=trackHistory(store.db);
  const project=store.openProject(dir);
  const other=store.openProject(fs.mkdtempSync(path.join(dir,'other-')));
  const session=store.sessions(project.id)[0];
  const before=revision(project.id);
  const otherBefore=revision(other.id);
  assert.throws(()=>store.tx(()=>{
    store.addTask(session.id,'Rolled back');
    throw Error('rollback');
  }),/rollback/);
  assert.equal(revision(project.id),before);
  store.addTask(session.id,'Visible');
  assert.ok(revision(project.id)>before);
  assert.equal(revision(other.id),otherBefore);
  assert.equal(store.getSession(project.id,session.id).updated,session.updated);
  assert.equal(store.db.prepare("SELECT name FROM sqlite_schema WHERE name='history_changes'").get(),undefined);
});
