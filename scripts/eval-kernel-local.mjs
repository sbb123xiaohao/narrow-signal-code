// Run with a local llama-server executable and a GGUF file. This command
// starts its own loopback-only slot. It never uses app settings or API keys.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {parseArgs} from 'node:util';
import {answer,fixture,invoke} from '../tests/kernel-fixture.mjs';

const {values}=parseArgs({options:{server:{type:'string'},model:{type:'string'},
  suite:{type:'string',default:'all'},trials:{type:'string',default:'1'}}});
const trials=Number(values.trials);
if(!values.server||!values.model||!['all','cache','tasks','projects'].includes(values.suite)||!Number.isInteger(trials)||trials<1||trials>10){
  throw Error('Usage: npm run eval:kernel:local -- --server PATH --model PATH [--suite all|cache|tasks|projects] [--trials 1..10]');
}
const binary=await fs.realpath(values.server), model=await fs.realpath(values.model);
const reserved=net.createServer().listen(0,'127.0.0.1');
await once(reserved,'listening');
const {port}=reserved.address();
await new Promise(resolve=>reserved.close(resolve));
const base='http://127.0.0.1:'+port;
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'narrow-kernel-eval-'));
const child=spawn(binary,['--no-webui','--host','127.0.0.1','--port',String(port),'-m',model,'-a','local-test',
  '-ngl','0','-c','16384','-np','1','-t','5','-tb','6','--cache-ram','0','--slot-save-path',temp+path.sep,
  '--jinja','--reasoning-budget','0','--temp','0'],{stdio:'ignore',cwd:temp});
let closed=false;
const finished=once(child,'close').catch(()=>{}).then(()=>{closed=true;});
const stop=()=>{if(!closed)child.kill();};
process.once('SIGTERM',stop);
process.once('SIGINT',stop);

async function post(route,body) {
  const response=await fetch(base+route,{redirect:'error',method:'POST',headers:{'Content-Type':'application/json'},
    signal:AbortSignal.timeout(240_000),body:JSON.stringify(body)});
  if(!response.ok)throw Error('llama-server '+route+' HTTP '+response.status);
  return response;
}
async function cold() {
  if(closed)throw Error('The temporary llama-server stopped.');
  const erased=await (await post('/slots/0?action=erase',{})).json();
  assert.equal(erased.id_slot,0);
}
async function isolated(responder,settings,operation) {
  let cleanup;
  try {
    const f=await fixture({after(fn){cleanup=fn;}},responder,settings);
    return await operation(f);
  } finally {await cleanup?.();}
}

// Keep tool choices fixed for cache comparisons. Replay exactly the captured
// app inputs with deterministic generation capped at two tokens.
async function measure(scenario) {
  const steps=[['search-text',{query:'const flag'}],['read-lines',{path:'app.ts'}],['list-symbols',{path:'app.ts'}]];
  let root;
  const requests=await isolated(async(body,i)=>{
    if(i===1)await fs.writeFile(path.join(root,'new.ts'),'Updated index.');
    if(i>=steps.length)return answer(body,'Flag is 21.');
    return invoke(body,...steps[i],'item_'+i);
  },{promptCache:scenario!=='local'},async f=>{
    root=f.root;
    if(scenario==='selection')await fs.writeFile(path.join(root,'notes.txt'),'record: sample text\n'.repeat(500));
    const events=await f.send({text:'Project request. '+'retain this exact context. '.repeat(200),files:scenario==='selection'?['notes.txt']:[]});
    assert.equal(events.at(-1).event,'done');
    assert.equal(f.requests.length,4);
    if(scenario==='next') {
      await f.send({text:'What did we find?'});
      assert.equal(f.requests.length,5);
    }
    return f.requests;
  });
  await cold();
  const samples=[];
  let input=0,hit=0;
  for(const request of requests) {
    const body={...request,stream:false,max_tokens:2,temperature:0};
    delete body.stream_options;
    const {usage,timings}=await (await post('/v1/chat/completions',body)).json();
    const cached=usage?.prompt_tokens_details?.cached_tokens??timings?.cache_n;
    assert.ok(Number.isSafeInteger(cached) && cached>=0 && cached<=usage.prompt_tokens);
    if(timings?.prompt_n!==undefined)assert.equal(usage.prompt_tokens,cached+timings.prompt_n);
    if(!samples.length)assert.equal(cached,0);
    else {input+=usage.prompt_tokens;hit+=cached;}
    samples.push({input:usage.prompt_tokens,hit:cached});
  }
  return {scenario,samples,input,hit,evaluated:input-hit};
}

const tasks=[
  {name:'attachment',mode:'chat',text:'Read the attached file. Reply with only the word after Token.',answer:/^ORCHARD$/},
  {name:'read',text:'Use the read-lines tool on app.ts and report the exact numeric value of flag. Do not edit.',read:'app.ts',answer:/\b21\b/},
  {name:'read-zh',mode:'plan',text:'请调用工具读取 app.ts，告诉我 flag 的值是多少。只需回答具体数字，无需计划。',read:'app.ts',answer:/\b21\b/},
  {name:'edit',text:'Please edit the attached app.ts. Change only the integer value of flag from 21 to 34. Use the available edit function.',
    after:{'app.ts':'export const flag = 34;\n'}},
  {name:'edit-zh',text:'请修改已附加的 app.ts，把 flag 的值改为 88，其余内容保持原样。请调用可用的编辑工具。',
    after:{'app.ts':'export const flag = 88;\n'}},
];
const projects=[
  {name:'nested-zh',mode:'plan',text:'请读取 src/options.ts，查询当前 retryLimit 的数值。只回答数字。',
    before:{'src/options.ts':'export const retryLimit = 7;\n','notes.txt':'Previous retryLimit: 3.\n'},read:'src/options.ts',answer:/^7$/},
  {name:'scoped-json',text:'Edit the attached src/config.json. Change only primary from 17 to 29. Preserve backup and formatting.',
    before:{'src/config.json':'{\n  "primary": 17,\n  "backup": 17\n}\n'},
    after:{'src/config.json':'{\n  "primary": 29,\n  "backup": 17\n}\n'}},
  {name:'crlf-zh',text:'修改 src/range.ts 的判断条件，让 100 本身也满足条件，保留现有格式、注释和换行。',
    before:{'src/range.ts':'// Allowed range\r\nexport function inRange(n: number) {\r\n  return n < 100;\r\n}\r\n'},
    after:{'src/range.ts':'// Allowed range\r\nexport function inRange(n: number) {\r\n  return n <= 100;\r\n}\r\n'}},
  {name:'read-then-edit',text:'Read settings.txt first. Then set the attached src/feature.ts limit to the value from that file. Change only the number.',
    before:{'settings.txt':'limit=628\n','src/feature.ts':'export const limit = 12;\n'},read:'settings.txt',
    after:{'src/feature.ts':'export const limit = 628;\n'}},
  {name:'verified-edit',text:'In counter.ts change initial from 7 to 14. After applying it, run the offline command check-counter with argv [] and verify true. Report the actual result.',
    before:{'counter.ts':'export const initial = 7;\n'},after:{'counter.ts':'export const initial = 14;\n'},verify:true},
];
// The verification exercise uses only an in-memory sandbox. No generated
// program is ever passed to a shell or native command backend.
const checker={format:'nuvora-plugin-v2',id:'fixture-checker',name:'Local fixture checker',
  description:'Checks a virtual counter.ts file.',version:'1.0.0',modes:['build'],tools:[],runtime:{
    sandbox:{description:'Only check-counter is available.',code:
      "if(args.program!=='check-counter'||args.argv.length)throw Error(); return args.files['counter.ts']==='export const initial = 14;\\n'?{code:0,stdout:'OK'}:{code:1,stderr:'Incorrect value'};"}
  }};
async function task({name,mode='build',text,before,after={},verify=false,read,answer}) {
  await cold();
  const daily=mode==='chat';
  return isolated(async(body,_i,res)=>{
    const response=await post('/v1/chat/completions',{...body,chat_template_kwargs:{enable_thinking:false},max_tokens:300,temperature:0,seed:23});
    res.writeHead(response.status,{'Content-Type':response.headers.get('content-type')??'application/json'});
    for await(const chunk of response.body)res.write(chunk);
    res.end();
  },{core:daily?'daily':'work',promptCache:false,context:16384},async f=>{
    if(before){
      await fs.unlink(path.join(f.root,'app.ts'));
      for(const [file,content] of Object.entries(before)) {
        const dest=path.join(f.root,file);
        await fs.mkdir(path.dirname(dest),{recursive:true});
        await fs.writeFile(dest,content);
      }
    }
    if(verify)await f.enable(checker);
    const files=Object.keys(after);
    const events=await f.send({text,mode,locale:name.endsWith('-zh')?'zh-CN':'en',pluginIds:[],webSearch:false,workChecks:false,restrictedCommands:verify,
      files,attachments:daily?[{name:'note.txt',type:'text',data:'Token ORCHARD'}]:[]});
    const view=await f.view(),last=view.messages.at(-1),end=events.at(-1);
    const expected={...(before??{'app.ts':'export const flag = 21;\n'}),...after};
    const tree=await fs.readdir(f.root,{recursive:true,withFileTypes:true});
    const actual=tree.filter(entry=>!entry.isDirectory());
    const clean=actual.length===Object.keys(expected).length && (await Promise.all(actual.map(async entry=>{
      const full=path.join(entry.parentPath,entry.name),rel=path.relative(f.root,full).split(path.sep).join('/');
      return entry.isFile() && Object.hasOwn(expected,rel) && await fs.readFile(full,'utf8')===expected[rel];
    }))).every(Boolean);
    const access=view.pluginCalls.find(c=>c.tool==='read-lines'&&c.args.path===read&&c.status==='done');
    const position=id=>view.messages.findIndex(m=>m.id===id);
    const checks={
      complete:end.event==='done' && !end.data.blocked?.length && !end.data.pluginBlocked && !end.data.protocolErrors &&
        (!end.data.reason||end.data.reason==='complete'),
      files:clean&&view.edits.length===files.length&&view.edits.every(e=>e.status==='applied'&&files.includes(e.path)),
      read:!read || Boolean(access && view.edits.every(e=>position(access.message)<position(e.message))),
      answer:!answer || answer.test(last?.text.trim()??''),
      verify:!verify||Boolean(view.agent?.checks.some(c=>c.status==='passed'&&!c.outdated)),
    };
    const actions=view.pluginCalls.map(c=>[c.tool,c.status]);
    const tokens=view.messages.filter(m=>m.role==='assistant').map(m=>[m.input,m.cache?.read??null,m.output]);
    return {name,passed:Object.values(checks).every(Boolean),steps:f.requests.length,status:end.data.code??end.data.reason??end.event,checks,actions,tokens};
  });
}
try {
  const deadline=Date.now()+120_000;
  while(true) {
    if(closed || Date.now()>deadline)throw Error('Could not start the temporary llama-server.');
    if((await fetch(base+'/health',{redirect:'error',signal:AbortSignal.timeout(2000)}).catch(()=>null))?.ok)break;
    await wait(200);
  }
  for(let trial=1;trial<=trials;trial++){
    if(['all','cache'].includes(values.suite))for(const scenario of ['chat','local','selection','next'])
      console.log(JSON.stringify({trial,cache:await measure(scenario)}));
    for(const [suite,items] of Object.entries({tasks,projects})) {
      if(values.suite==='all'||values.suite===suite)for(const item of items)
        console.log(JSON.stringify({trial,task:await task(item)}));
    }
  }
} finally {
  stop();
  const force=setTimeout(()=>child.kill('SIGKILL'),5000);
  await finished;
  clearTimeout(force);
  await fs.rm(temp,{recursive:true,force:true,maxRetries:3});
}
