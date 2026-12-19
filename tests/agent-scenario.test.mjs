// End-to-end host evaluation. Uses a scripted local model and a deterministic
// offline checker. It tests the product's orchestration, not model quality.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {startServer} from '../dist/server/http.js';
import {workspaceToolSource} from '../dist/shared/plugins.js';

const trials=Number(process.env.NARROW_EVAL_TRIALS??1);
assert.ok(Number.isInteger(trials)&&trials>=1&&trials<=20);
const file='src/range.ts';
const source=n=>'export const limit = '+n+';\n';
const fence=object=>'Proposed step\n'+String.fromCharCode(96).repeat(3)+'nuvora\n'+JSON.stringify(object)+'\n'+String.fromCharCode(96).repeat(3);
const check=fence({plugins:[{plugin:'nuvora-restricted-command',tool:'run',args:{program:'check-range',argv:[],verify:true}}]});
const patch=(from,to)=>fence({patches:[{path:file,oldText:source(from).trim(),newText:source(to).trim()}]});
const sandbox={format:'nuvora-plugin-v2',id:'range-check',name:'Range check',description:'Check a test fixture.',
  version:'1.0.0',modes:['build'],tools:[],runtime:{
    sandbox:{description:'Evaluate a known file in a virtual filesystem.',code:`
      if (args.program!=='check-range') throw Error();
      return args.files['src/range.ts'].includes('limit = 42;') ? {code:0,stdout:'RANGE_OK'} :
        {code:1,stdout:'x'.repeat(35000),stderr:'RANGE_FAILED expected 42'};
    `},
    hooks:{code:"return args.event==='edit.before' && args.paths.some(file=>file!=='src/range.ts') ? {decision:'deny'} : {};"},
  }};

for(let trial=1;trial<=trials;trial++)test('agent scenario '+trial+' · find, edit, inspect a late failure, repair, verify, review and integrate',async t=>{
  const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'agent-scenario-')));
  const root=path.join(base,'project');
  fs.mkdirSync(path.join(root,'src'),{recursive:true});
  fs.writeFileSync(path.join(root,file),source(0));
  fs.writeFileSync(path.join(root,'billing.ts'),'never change');
  const git=(...args)=>execFileSync('git',args,{cwd:root,windowsHide:true,encoding:'utf8'}).trim();
  git('init','-qb','main');
  git('config','user.name','Agent evaluation');
  git('config','user.email','test@example.invalid');
  git('config','commit.gpgSign','false');
  git('config','core.autocrlf','false');
  git('config','core.hooksPath',path.join(base,'empty-hooks'));
  git('add','.');git('commit','-qm','Initial');
  const requests=[];
  const script=[fence({plugins:[{plugin:workspaceToolSource,tool:'search-text',args:{query:'const limit'}}]}),
    patch(0,41),check,patch(41,42),check,'Review ready.'];
  const model=http.createServer(async(req,res)=>{
    let body='';for await(const chunk of req) body+=chunk;
    const reply=script[requests.length];
    requests.push(body);
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.end('data: '+JSON.stringify({choices:[{delta:{content:reply??'Unexpected'}}],usage:{prompt_tokens:120,completion_tokens:8}})+'\n\ndata: [DONE]\n\n');
  });
  await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve));
  const app=await startServer({dir:path.join(base,'data'),root});
  t.after(async()=>{
    await app.close();model.closeAllConnections();model.close();fs.rmSync(base,{recursive:true,force:true});
  });
  let project='',session='';
  const api=async(route,body)=>{
    const res=await fetch(app.address+'/api/'+route,{method:body?'POST':'GET',headers:{
      'X-Nuvora-Core':'work','X-Nuvora-Client':'workspace','X-Nuvora-Project':project,'Content-Type':'application/json'
    },body:body&&JSON.stringify(body)});
    const text=await res.text();
    assert.equal(res.status,200,route+' '+text.slice(0,300));
    return route==='prompt'?text.trim().split('\n').map(line=>JSON.parse(line)):JSON.parse(text);
  };
  const checkout=async id=>{
    project=id;
    const boot=await api('bootstrap');
    project=boot.project.id;session=boot.sessions[0].id;return boot;
  };
  const inspect=()=>api('git',{session,trusted:true,action:'status'});
  const change=async(action,data)=>api('git',{session,action,...data,trusted:true,confirm:true,version:(await inspect()).version});
  const main=await checkout('');
  const tree=await change('create',{branch:'isolated-repair'});
  await checkout((await api('project',{root:tree.root})).project.id);
  const provider={...main.settings.providers[0],kind:'compatible',id:'demo',env:'',base:'http://127.0.0.1:'+model.address().port+'/v1',
    model:'scripted',context:3072,promptCache:trial%2===0,inputRate:1,outputRate:2};
  await api('settings',{active:provider.id,provider,approval:'full',trim:true});
  await api('plugin',{action:'save',source:JSON.stringify(sandbox)});
  const {revision}=(await api('overview')).plugins.find(item=>item.manifest.id===sandbox.id);
  const selected={id:sandbox.id,revision};
  await api('plugin',{action:'enable',...selected});
  selected.revision=(await api('overview')).plugins.find(item=>item.manifest.id===sandbox.id).revision;
  await api('plugin/runtime',{selections:{sandbox:selected,hooks:selected}});
  await api('agent/control',{session,action:'configure',readOnly:false,steps:8,tokens:1200,usd:0.01});
  const task='Fix the range. Do not modify billing.ts.';
  await api('task',{session,action:'add',text:task});
  const view=()=>api('session?id='+session);
  const taskId=(await view()).tasks[0].id;
  const request={session,mode:'build',id:randomUUID(),files:[file],text:task,taskId,locale:'en',restrictedCommands:true};
  const events=await api('prompt',request);
  assert.equal(events.at(-1).event,'done',JSON.stringify(events.at(-1)));
  const state=await view();
  assert.equal(requests.length,6,JSON.stringify(state.control));
  assert.match(requests[1],/search-text/);
  assert.match(requests[3],/RANGE_FAILED/);
  assert.match(requests[3],/Do not modify billing/);
  assert.match(requests[5],/RANGE_OK/);
  assert.deepEqual(state.agent.checks.map(({status,outdated})=>[status,outdated]),[['failed',true],['passed',false]]);
  assert.deepEqual(state.edits.map(row=>row.path),[file,file]);
  assert.equal(state.control.run.tokens,768);
  assert.equal(state.control.run.status,'complete');
  assert.equal(state.tasks[0].done,0);
  assert.equal(fs.readFileSync(path.join(root,file),'utf8'),source(0));
  assert.equal(fs.readFileSync(path.join(tree.root,file),'utf8'),source(42));
  assert.equal(fs.readFileSync(path.join(tree.root,'billing.ts'),'utf8'),'never change');
  assert.ok((await api('agent/hooks',{session})).some(event=>event.event==='edit.after'));
  await api('prompt',request);
  assert.equal(requests.length,6,'replaying a completed request must not incur a second charge');
  await api('task/review',{session,id:state.taskRuns[0].id,action:'accept'});
  await change('stage',{paths:[file]});
  await change('commit',{paths:[file],message:'Repair range'});
  await checkout(main.project.id);
  const preview=await change('preview',{id:tree.id});
  assert.deepEqual(preview.files,[file]);
  assert.ok(preview.canMerge);
  await change('merge',{id:tree.id,previewVersion:preview.version});
  assert.equal(fs.readFileSync(path.join(root,file),'utf8'),source(42));
  assert.equal(git('status','--porcelain'),'');
  t.diagnostic(JSON.stringify({trial,promptCache:provider.promptCache,steps:state.agent.step,
    tokens:state.control.run.tokens,fixtureUsd:state.control.run.usd,changed:preview.files,checks:state.agent.checks.map(c=>c.status)}));
});
