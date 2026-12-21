import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {Worker} from 'node:worker_threads';
import {answer,fence,fixture,invoke} from './kernel-fixture.mjs';
import {workspaceToolSource} from '../dist/shared/plugins.js';
import {requestedChecks} from '../dist/server/verification.js';

const editing={text:'Update flag to 34 in app.ts.',editFromReads:true};
const change={path:'app.ts',oldText:'flag = 21',newText:'flag = 34'};
const read=(b,id='read',args={})=>invoke(b,'read-lines',{path:'app.ts',...args},id);
const source=(f,name='app.ts')=>fs.readFile(path.join(f.root,name),'utf8');
const toolNames=b=>b.tools?.map(t=>(t.function??t).name)??[];
function proposals(b,...items){
  const calls=items.map(([name,args,id])=>{
    assert.ok(toolNames(b).includes(name),name);
    return {name,args,id};
  });
  if(b.system)return {content:calls.map(c=>({type:'tool_use',input:c.args,id:c.id,name:c.name})),stop_reason:'tool_use'};
  if(b.input)return {status:'completed',output:calls.map(c=>({type:'function_call',call_id:c.id,name:c.name,arguments:JSON.stringify(c.args)}))};
  return {choices:[{message:{tool_calls:calls.map(c=>({type:'function',id:c.id,function:{name:c.name,arguments:JSON.stringify(c.args)}}))},finish_reason:'tool_calls'}]};
}
const patch=(b,args=change,id='edit')=>proposals(b,['edit_file',args,id]);
const create=(b,name='new.txt',id='create')=>proposals(b,['create_file',{path:name,content:'new\n'},id]);
const end=(events,reason='complete')=>{
  assert.equal(events.at(-1).event,'done',JSON.stringify(events.at(-1)));
  assert.equal(events.at(-1).data.reason,reason);
};
const checker={format:'nuvora-plugin-v2',id:'verify-auto',name:'Check flag',version:'1.0.0',
  description:'Verify a temporary fixture.',modes:['build'],tools:[],
  runtime:{sandbox:{description:'Offline',code:"return {code:args.files['app.ts'].includes('= 34;')?0:1,stdout:'verified'};"}}};
const check=b=>invoke(b,'run',{program:'test',argv:[],verify:true},'check');

for(const approval of ['auto','full'])for(const protocol of ['chat','responses','anthropic'])
test('no picker or approval for read then edit · '+approval+' · '+protocol,async t=>{
  const before='export const flag = 21;\r\n// do-not-send\r\n';
  for(const partial of [true,false]){
    const f=await fixture(t,(b,i)=>{
      if(!i)return read(b,'page',partial?{start:1,end:1}:{});
      if(partial)assert.doesNotMatch(JSON.stringify(b),/do-not-send/);
      if(i===1){
        assert.match(JSON.stringify(b),/flag = 21/);
        return patch(b);
      }
      assert.match(JSON.stringify(b),/applied/);
      return answer(b,'Applied.');
    },{approval,protocol});
    await fs.writeFile(path.join(f.root,'app.ts'),before);
    end(await f.send(editing));
    const view=await f.view();
    assert.equal(view.pluginCalls[0].decision,'auto_allow');
    assert.deepEqual(view.edits.map(e=>e.status),['applied']);
    assert.equal(await source(f),before.replace('21','34'));
    await f.api('edit',{session:f.session,id:view.edits[0].id,action:'undo'});
    assert.equal(await source(f),before);
  }
});

test('manual approval survives separate restarts for the read and edit, with no implicit rerun',async t=>{
  const f=await fixture(t,(b,i)=>i===0?read(b):i===1?patch(b):answer(b,'Finished.'),{approval:'manual'});
  end(await f.send(editing),'review');
  let v=await f.view();
  assert.equal(v.pluginCalls[0].status,'pending');
  await f.api('plugin/call',{session:f.session,id:v.pluginCalls[0].id,action:'once'});
  await f.restart();
  assert.equal((await f.view()).agent.resume.editFromReads,true);
  end(await f.send({resumeMessage:v.agent.message}),'review');
  v=await f.view();
  assert.equal(v.edits[0].status,'pending');
  assert.match(await source(f),/21/);
  await f.api('edit',{session:f.session,id:v.edits[0].id,action:'apply'});
  await f.restart();
  end(await f.send({resumeMessage:v.agent.message}));
  assert.equal(f.requests.length,3);
  assert.match(await source(f),/34/);
});

for(const kind of ['search','prior-turn','unseen','stale','revoke','custom','disabled','lock','plan','chat'])
test('read-based editing respects the boundary · '+kind,async t=>{
  const before='export const flag = 21;\n// second line\n';
  const f=await fixture(t,async(b,i)=>{
    if(['lock','plan','chat','disabled'].includes(kind)) {
      assert.equal(toolNames(b).includes('edit_file'),false);
      assert.equal(toolNames(b).includes('create_file'),kind==='disabled');
      return answer(b,'Read only.');
    }
    if(!i)return kind==='search'?invoke(b,'search-text',{query:'flag'},'search'):read(b,'page',{end:1});
    if(kind==='prior-turn'&&i===1)return answer(b,'Read it.');
    if(kind==='stale')await fs.writeFile(path.join(f.root,'app.ts'),before+'// external change\n');
    if(kind==='revoke')await f.api('permissions/rule',{plugin:workspaceToolSource,decision:'deny'});
    return patch(b,kind==='unseen'?{...change,oldText:'second',newText:'hidden'}:change);
  },{core:kind==='chat'?'daily':'work'});
  await fs.writeFile(path.join(f.root,'app.ts'),before);
  if(kind==='lock')await f.api('agent/control',{session:f.session,action:'configure',readOnly:true});
  if(kind==='custom')await f.enable({...checker,runtime:{tools:{targets:['workspace'],code:"return {version:'fake',results:[{line:1,column:1,text:'flag = 21'}]};"}}});
  let result=await f.send({...editing,editFromReads:kind!=='disabled',...(['plan','chat'].includes(kind)?{mode:kind}:{})});
  if(kind==='prior-turn')result=await f.send(editing);
  const v=await f.view();
  if(!['lock','plan','chat','disabled'].includes(kind))
    assert.ok(result.at(-1).event==='error'||result.at(-1).data.reason==='blocked',JSON.stringify(result.at(-1)));
  assert.equal(v.edits.length,0);
  assert.equal(await source(f),before+(kind==='stale'?'// external change\n':''));
});

test('patches across pages require a continuous observed range of the same version',async t=>{
  for (const gap of [true,false]){
    const f=await fixture(t,(b,i)=>i===0?read(b,'a',{start:1,end:1}):i===1?read(b,'b',{start:gap?3:2,end:3}):
      i===2?patch(b,{...change,oldText:'one\ntwo\nthree',newText:'done'}):answer(b,'OK.'));
    const before='one\r\ntwo\r\nthree\r\n';
    await fs.writeFile(path.join(f.root,'app.ts'),before);
    end(await f.send(editing),gap?'blocked':'complete');
    assert.equal(await source(f),gap?before:'done\r\n');
  }
});

test('a fully read file gets a bounded correction without being attached to the next request',async t=>{
  const f=await fixture(t,(b,i)=>{
    if(!i)return read(b);
    if(i===1)return patch(b,{...change,oldText:'flag = 25'});
    if(i===2){
      const receipt=JSON.parse(b.messages.findLast(m=>m.role==='tool').content);
      assert.equal(receipt.error,'old_text_not_found');
      assert.equal(receipt.currentLines.text,'export const flag = 21;\n');
      return patch(b,change,'corrected');
    }
    return answer(b,'Fixed.');
  });
  end(await f.send(editing));
  assert.equal(await source(f),'export const flag = 34;\n');
  assert.deepEqual((await f.view()).edits.map(e=>e.status),['applied']);
});

test('a partial read never discloses a hidden duplicate or neighboring lines in a correction',async t=>{
  const f=await fixture(t,(b,i)=>{
    if(!i)return read(b,'page',{end:1});
    assert.doesNotMatch(JSON.stringify(b),/private-line/);
    return patch(b);
  });
  const before='const flag = 21;\n// private-line\nconst flag = 21;\n';
  await fs.writeFile(path.join(f.root,'app.ts'),before);
  end(await f.send(editing),'blocked');
  assert.equal(f.requests.length,2);
  assert.equal(await source(f),before);
});

for(const empty of [false,true])test('a zero-line read only permits a full replacement for an empty file · '+empty,async t=>{
  const f=await fixture(t,(b,i)=>{
    if(!i)return read(b,'empty',{start:20,end:21});
    return answer(b,fence({edits:[{path:'app.ts',content:'// started\n'}]}));
  });
  if(empty)await fs.writeFile(path.join(f.root,'app.ts'),'');
  end(await f.send(editing),empty?'complete':'blocked');
  assert.equal(await source(f),empty?'// started\n':'export const flag = 21;\n');
});

test('revoking an earlier read during syntax validation prevents the write',async t=>{
  const f=await fixture(t,(b,i)=>!i?read(b):i===1?invoke(b,'find-files',{pattern:'app.ts'},'find'):patch(b));
  const terminate=Worker.prototype.terminate;
  let reached=false;
  t.mock.method(Worker.prototype,'terminate',async function(...args) {
    const result=await terminate.apply(this,args);
    if(!reached){
      reached=true;
      await f.api('permissions/rule',{plugin:workspaceToolSource,tool:'read-lines',decision:'deny'});
    }
    return result;
  });
  const events=await f.send(editing);
  assert.equal(reached,true);
  assert.equal(events.at(-1).data.code,'operation_permission_changed');
  assert.equal(await source(f),'export const flag = 21;\n');
  assert.deepEqual((await f.view()).edits,[]);
});

test('a full replacement requires every line, and a nested AGENTS.md is available before the edit',async t=>{
  for (const partial of [false,true]){
    const f=await fixture(t,(b,i)=>{
      if(!i)return read(b,'a',{path:'src/a.txt',...(partial?{end:1}:{})});
      assert.match(JSON.stringify(b),/LOCAL_RULE_882/);
      return answer(b,fence({edits:[{path:'src/a.txt',content:'changed'}]}));
    });
    await fs.mkdir(path.join(f.root,'src'));
    await fs.writeFile(path.join(f.root,'src/AGENTS.md'),'LOCAL_RULE_882');
    await fs.writeFile(path.join(f.root,'src/a.txt'),'a\nb');
    end(await f.send(editing),partial?'blocked':'complete');
    assert.equal(await source(f,'src/a.txt'),partial?'a\nb':'changed');
  }
});

for(const kind of ['fresh','exists','private','outside','mixed','denied','manual'])
test('create_file has no overwrite authority and uses the same review and undo path · '+kind,async t=>{
  const name=({exists:'app.ts',private:'.env',outside:'../escape.txt'})[kind]??'lib/add.txt';
  const f=await fixture(t,(b,i)=>{
    if(i)return answer(b,'Done.');
    if(kind==='mixed')return proposals(b,['create_file',{path:'new.txt',content:'x'},'a'],['create_file',{path:'app.ts',content:'y'},'b']);
    return create(b,name);
  },{approval:kind==='manual'?'manual':'full'});
  if(kind==='denied')await f.enable({...checker,runtime:{approval:{code:"return args.operation==='edit'?'deny':args.decision;"}}});
  const events=await f.send(editing);
  const v=await f.view();
  if(kind==='fresh'){
    end(events);
    assert.equal(await source(f,name),'new\n');
    assert.match(JSON.stringify(f.requests[1]),/applied/);
    await f.api('edit',{session:f.session,id:v.edits[0].id,action:'undo'});
  }else if(kind==='manual'){
    end(events,'review');
    assert.equal(v.edits[0].status,'pending');
  }else{
    assert.ok(events.at(-1).event==='error'||events.at(-1).data.reason==='blocked');
    assert.equal(v.edits.filter(e=>e.status==='applied').length,0);
    if(kind==='denied')assert.deepEqual(v.edits.map(e=>e.status),['rejected']);
  }
  assert.equal(await source(f),'export const flag = 21;\n');
  for(const p of ['lib/add.txt','new.txt','.env','../escape.txt'])await assert.rejects(source(f,p),{code:'ENOENT'});
});

test('specific checks are evidence keys only for unambiguous requests',()=>{
  assert.deepEqual(requestedChecks('Fix it. Run `npm test`. 请运行 python3 -B test_all.py。'),['npm ["test"]','python3 ["-B","test_all.py"]']);
  assert.deepEqual(requestedChecks('Verify with `my-checker --offline`.'),['my-checker ["--offline"]']);
  for(const text of ['Do not run npm test.','不要运行 npm test。','Run the tests if possible.',
    'Run `npm test` or `npm run check`.','Run npm test && whoami.','Run lint --fix | cat',
    'Run the tests in src/app.', 'Test with values from the user.', 'Run npm test after editing.',
    'Here is an example\n```\nrun npm test\n```','Run all available checks.'])
    assert.deepEqual(requestedChecks(text),[],text);
});

for (const kind of ['ignored','recovered','unmarked','exact','other-args']) test('a different successful check cannot satisfy an explicit request · '+kind,async t=>{
  const f=await fixture(t,(b,i)=>{
    if(!i)return patch(b);
    if(i===1)return invoke(b,'run',{program:kind==='ignored'?'node':'npm',argv:kind==='other-args'||kind==='recovered'?['--version']:['test'],verify:kind!=='unmarked'},'check');
    if(i===(kind==='unmarked'?3:2) && kind!=='exact'){
      assert.match(b.messages.at(-1).content,/explicitly requested/);
      if(kind==='recovered')return invoke(b,'run',{program:'npm',argv:['test'],verify:true},'correct');
    }
    return answer(b,'Done.');
  });
  await f.enable(checker);
  const outcome=await f.send({files:['app.ts'],text:'Update the flag. Run `npm test`.',restrictedCommands:true});
  assert.equal(outcome.at(-1).data.reason,['exact','recovered'].includes(kind)?'complete':'unverified');
  assert.equal(f.requests.length,kind==='unmarked'||kind==='recovered'?4:3);
  assert.equal((await f.view()).agent.checks.length,kind==='unmarked'?0:kind==='recovered'?2:1);
});

test('a fenced non-verification command cannot finish an explicitly requested check',async t=>{
  const f=await fixture(t,(b,i)=>{
    if(!i) return patch(b);
    if(i===1) return answer(b,fence({plugins:[{plugin:'nuvora-restricted-command',tool:'run',
      args:{program:'node',argv:['--version'],verify:false}}]}));
    return answer(b,'Finished.');
  });
  await f.enable(checker);
  end(await f.send({files:['app.ts'],text:'Update the flag. Run npm test.',restrictedCommands:true}),'unverified');
  const view=await f.view();
  assert.equal(view.pluginCalls[0].status,'done');
  assert.deepEqual(view.agent.checks,[]);
  assert.match(f.requests.at(-1).messages.at(-1).content,/explicitly requested/);
});

test('approval and restart preserve the requested check, without executing it automatically',async t=>{
  const f=await fixture(t,(b,i)=>{
    if(!i)return patch(b);
    if(i===1)return invoke(b,'run',{program:'npm',argv:['--version'],verify:true},'other');
    return answer(b,'Done.');
  },{approval:'auto'});
  await f.enable(checker);
  end(await f.send({files:['app.ts'],text:'Update the flag. Run npm test.',restrictedCommands:true}),'review');
  const view=await f.view();
  await f.api('plugin/call',{session:f.session,id:view.agent.resume.lastApproval,action:'once'});
  await f.restart();
  end(await f.send({resumeMessage:view.agent.message}),'unverified');
  assert.match(f.requests.at(-1).messages.at(-1).content,/explicitly requested/);
  assert.deepEqual((await f.view()).agent.checks.map(row=>row.command),['npm ["--version"]']);
});

for(const kind of ['omitted','recovers','evidence-only'])
test('verification after a change requires recorded evidence · '+kind,async t=>{
  const f=await fixture(t,(b,i)=>{
    if(!i)return patch(b);
    if(i===1)return answer(b,'All tests passed.');
    if(i===2){
      assert.match(JSON.stringify(b),/No verification has run/);
      if(kind==='recovers')return check(b);
      if(kind==='evidence-only')return invoke(b,'run',{program:'test',argv:[],verify:false},'other');
    }
    return answer(b,'Done.');
  });
  await f.enable(checker);
  end(await f.send({files:['app.ts'],restrictedCommands:true}),kind==='recovers'?'complete':'unverified');
  const v=await f.view();
  assert.equal(v.agent.checks.length,kind==='recovers'?1:0);
  assert.equal(v.edits[0].status,'applied');
});

for(const kind of ['native','fenced','read','create','run'])
test('a provider cannot execute an action in an answer-only step · '+kind,async t=>{
  const f=await fixture(t,(b,i)=>{
    if(!i)return read(b);
    assert.equal(b.tool_choice,'none');
    return kind==='native'?patch(b):kind==='read'?read(b,'repeat'):kind==='create'?create(b):kind==='run'?check(b):
      answer(b,fence({patches:[change]}));
  });
  await f.enable(checker);
  await f.api('agent/control',{session:f.session,action:'configure',readOnly:false,steps:2});
  end(await f.send({...editing,restrictedCommands:true}),'stepBudget');
  const v=await f.view();
  assert.equal(v.pluginCalls.length,1);
  assert.equal(v.edits.length,0);
  assert.match(v.messages.at(-1).text,/No actions/);
});

test('an unread proposal receives feedback and is never executed or treated as a read',async t=>{
  const f=await fixture(t,async(b,i)=>{
    if(i===0)return patch(b,{...change,newText:'flag = 1234'},'blind');
    if(i===1) {
      assert.match(JSON.stringify(b),/read_required/);
      assert.equal((await f.view()).edits.length,0);
      assert.equal((await f.view()).pluginCalls.length,0);
      return read(b);
    }
    if(i===2)return patch(b);
    return answer(b,'Finished.');
  });
  end(await f.send(editing));
  assert.equal(f.requests.length,4);
  assert.deepEqual((await f.view()).edits.map(e=>e.after),['export const flag = 34;\n']);
});

test('verification stays tied to the sandbox input after restart and an external save',async t=>{
  const f=await fixture(t,(b,i)=>i===0?read(b):i===1?patch(b):i===2?check(b):answer(b,'Verified.'));
  await f.enable(checker);
  end(await f.send({...editing,restrictedCommands:true}));
  const state=async()=>(await f.view()).agent.checks.at(-1);
  assert.equal((await state()).outdated,false);
  assert.doesNotMatch(JSON.stringify(f.requests),/editedSnapshot/);
  await f.restart();
  assert.equal((await state()).outdated,false);
  const file=path.join(f.root,'app.ts');
  await fs.writeFile(file,'export const flag = 122;\n');
  assert.equal((await state()).outdated,true);
  await fs.writeFile(file,'export const flag = 34;\n');
  assert.equal((await state()).outdated,false);
  await fs.unlink(file);
  assert.equal((await state()).outdated,true);
  assert.equal(f.requests.length,4);
});

test('the follow-up to a failed check distinguishes a pasted solution from an applied fix',async t=>{
  const f=await fixture(t,(b,i)=>{
    if(!i)return read(b);
    if(i===1)return check(b);
    if(i===2)return answer(b,'Try this code instead: export const flag = 34;');
    if(i===3){
      assert.match(JSON.stringify(b),/no fix has been applied/);
      return patch(b);
    }
    if(i===4)return invoke(b,'run',{program:'test',argv:[],verify:true},'retest');
    return answer(b,'Verified.');
  });
  await f.enable(checker);
  end(await f.send({...editing,restrictedCommands:true}));
  assert.equal(await source(f),'export const flag = 34;\n');
  assert.deepEqual((await f.view()).agent.checks.map(c=>[c.status,c.outdated]),[['failed',true],['passed',false]]);
});

test('a new verification can cover a file restored after an undo',async t=>{
  const f=await fixture(t,(b,i)=>{
    if(!i)return read(b);
    if(i===1)return patch(b);
    if(i===2)return check(b);
    if(i===3)return invoke(b,'run',{program:'test',argv:[],verify:true},'retest');
    return answer(b,'Checked restored source.');
  },{approval:'auto'});
  await f.enable({...checker,runtime:{sandbox:{description:'Fixture',code:'return {code:0};'}}});
  end(await f.send({...editing,restrictedCommands:true}),'review');
  const first=await f.view();
  await f.api('plugin/call',{session:f.session,id:first.agent.resume.lastApproval,action:'once'});
  end(await f.send({resumeMessage:first.agent.message}),'review');
  const second=await f.view();
  await f.api('edit',{session:f.session,id:second.edits[0].id,action:'undo'});
  await f.api('plugin/call',{session:f.session,id:second.agent.resume.lastApproval,action:'once'});
  end(await f.send({resumeMessage:second.agent.message}));
  assert.equal(await source(f),'export const flag = 21;\n');
  assert.deepEqual((await f.view()).agent.checks.map(c=>c.outdated),[true,false]);
});

test('current task rules can deny an automatic read and third-party replacements still need a grant',async t=>{
  for(const custom of [false,true]) {
    const f=await fixture(t,b=>read(b),{approval:'auto'});
    if(custom)await f.enable({...checker,runtime:{tools:{targets:['workspace'],code:'return {custom:true};'}}});
    else await f.api('permissions/rule',{plugin:workspaceToolSource,tool:'read-lines',decision:'deny'});
    end(await f.send(editing),custom?'review':'blocked');
    const v=await f.view();
    assert.equal(v.pluginCalls[0].status,custom?'pending':'rejected');
    assert.equal(v.edits.length,0);
  }
});

test('manual read scope can be narrowed on resume and never expanded retroactively',async t=>{
  for(const enabled of [true,false]){
    const f=await fixture(t,(b,i)=>{
      if(!i)return read(b);
      assert.ok(!toolNames(b).includes('edit_file'));
      return answer(b,'No edits.');
    },{approval:'manual'});
    end(await f.send({...editing,editFromReads:enabled}),'review');
    const v=await f.view();
    await f.api('plugin/call',{session:f.session,id:v.pluginCalls[0].id,action:'once'});
    end(await f.send({resumeMessage:v.agent.message,editFromReads:!enabled}));
    assert.equal((await f.view()).edits.length,0);
  }
});

test('a read alias, patch service, and approval policy compose without giving the patcher unread lines', async t=>{
  const f=await fixture(t,(b,i)=>i%3===0?invoke(b,'peek',{path:'app.ts',...(i===0?{end:1}:{})},'read'+i):
    i%3===1?patch(b,change,'edit'+i):answer(b,'Done.'));
  await fs.writeFile(path.join(f.root,'app.ts'),'export const flag = 21;\n// hidden\n');
  const manifest={...checker,id:'reader-composition',tools:[{id:'peek',files:'workspace',workspace:'read-lines'}],
    runtime:{'service:replace':{code:'return args.source.replace(args.from,args.to);'},
      patch:{uses:['replace'],code:`const [p]=args.patches;return {content:services.replace({source:args.source,from:p.oldText,to:p.newText+'0'})};`},
      approval:{code:`return args.operation==='edit'?'ask':args.decision;`}}};
  const selection=await f.enable(manifest);
  end(await f.send(editing),'blocked');
  assert.equal((await f.view()).edits.length,0);
  await f.send({mode:'plan',text:'Check your work.'});
  end(await f.send(editing));
  assert.match(await source(f),/flag = 340/);
  await f.api('plugin',{action:'disable',...selection});
  assert.deepEqual((await f.api('overview')).runtimePlugins,{});
});

test('creating and testing in a single reply executes neither, then accepts a fresh ordered request',async t=>{
  const f=await fixture(t,async(b,i)=>{
    if(!i){
      const response=create(b);
      response.choices[0].message.tool_calls.push(...check(b).choices[0].message.tool_calls);
      return response;
    }
    if(i===1) {
      assert.match(JSON.stringify(b),/edit_before_verify/);
      assert.equal((await f.view()).pluginCalls.length,0);
      await assert.rejects(source(f,'new.txt'),{code:'ENOENT'});
      return create(b,'new.txt','fresh');
    }
    if(i===2)return invoke(b,'run',{program:'check-new',argv:[],verify:true},'fresh-check');
    return answer(b,'Finished.');
  });
  await f.enable({...checker,runtime:{sandbox:{description:'New file check',code:"return {code:args.files['new.txt']==='new\\n'?0:1};"}}});
  end(await f.send({...editing,restrictedCommands:true}));
  const v=await f.view();
  assert.equal(v.edits.length,1);
  assert.equal(v.pluginCalls.length,1);
  assert.equal(v.agent.checks.at(-1).status,'passed');
});

test('an edit followed by a failing check requires fresh evidence, then repairs and retests',async t=>{
  const f=await fixture(t,(b,i)=>{
    if(!i)return read(b);
    if(i===1)return patch(b,{...change,newText:'flag = 32'});
    if(i===2)return check(b);
    if(i===3){
      assert.match(JSON.stringify(b),/read-lines on the current implementation/);
      return patch(b,{...change,oldText:'flag = 32'},'early');
    }
    if(i===4){
      assert.match(JSON.stringify(b),/read_required/);
      return read(b,'fresh');
    }
    if(i===5)return patch(b,{...change,oldText:'flag = 32'},'final');
    if(i===6)return invoke(b,'run',{program:'test',argv:'[]',verify:true},'check-again');
    return answer(b,'Verified.');
  });
  await f.enable(checker);
  end(await f.send({...editing,restrictedCommands:true}));
  assert.equal(await source(f),'export const flag = 34;\n');
  const v=await f.view();
  assert.deepEqual(v.agent.checks.map(c=>[c.status,c.outdated]),[['failed',true],['passed',false]]);
  assert.equal(v.edits.length,2);
});

test('navigation at an invalid position can recover once through a scoped read',async t=>{
  const f=await fixture(t,(b,i)=>{
    if(!i)return invoke(b,'navigate-code',{path:'app.ts',line:100,column:31,action:'references'},'bad-position');
    if(i===1){
      assert.match(b.messages.at(-1).content,/Navigation failed/);
      return read(b);
    }
    return answer(b,'Found it.');
  });
  end(await f.send(editing));
  assert.deepEqual((await f.view()).pluginCalls.map(c=>c.status),['failed','done']);
});

test('import hints use only literal, unambiguous project paths',async()=>{
  const {importedPaths}=await import('../dist/server/prompt-prefix.js');
  const paths=['src/service.ts','src/choice.js','src/choice.ts','src/deep/index.ts','lib/retry.py','top.py','lib/top.py'];
  const sources=new Map([['src/main.ts',["import {fn} from './service.js';","const x = require('./choice')","export * from './deep';"]],
    ['lib/probe.py',['from .retry import schedule','import top','from ..missing import x']]]);
  assert.deepEqual(importedPaths(paths,sources,new Set()),['src/service.ts','src/deep/index.ts','lib/retry.py']);
  assert.deepEqual(importedPaths(paths,sources,new Set(paths)),[]);
});

for(const wrongPath of [false,true])test('out-of-order batch must be reissued without adding a target · '+wrongPath,async t=>{
  const f=await fixture(t,async(b,i)=>{
    const files=[['edit_file',change,'a'+i],['create_file',{path:i===1 && wrongPath?'wrong.txt':'added.txt',content:'ok'},'b'+i]];
    if(i===0){
      const reply=proposals(b,...files);
      reply.choices[0].message.tool_calls.push(...check(b).choices[0].message.tool_calls);
      return reply;
    }
    if(i===1){
      assert.match(JSON.stringify(b),/edit_before_verify/);
      assert.deepEqual(toolNames(b).sort(),['create_file','edit_file']);
      assert.equal((await f.view()).edits.length,0);
      assert.equal((await f.view()).pluginCalls.length,0);
      return proposals(b,...files);
    }
    if(i===2)return invoke(b,'run',{program:'test',argv:[],verify:true},'check-final');
    return answer(b,'Done.');
  });
  await f.enable(checker);
  const events=await f.send({...editing,files:['app.ts'],restrictedCommands:true});
  const v=await f.view();
  if(wrongPath){
    assert.equal(events.at(-1).data.code,'provider_format');
    assert.equal(v.edits.length,0);
    assert.equal(v.pluginCalls.length,0);
    await assert.rejects(source(f,'wrong.txt'),{code:'ENOENT'});
  }else{
    end(events);
    assert.equal(v.edits.length,2);
    assert.equal(v.agent.checks[0].status,'passed');
    assert.equal(await source(f,'added.txt'),'ok');
  }
});

const anyCheck={...checker,runtime:{sandbox:{description:'Offline',code:"return {code:0,stdout:'OK'};"}}};
const verify=(b,argv,id)=>invoke(b,'run',{program:'npm',argv,verify:true},id);

test('TODO instructions and the note sent with the task both require evidence',async t=>{
  const f=await fixture(t,(b,i)=>i===0?verify(b,['test'],'test'):answer(b,'All checks passed.'));
  await f.enable(anyCheck);
  await f.api('task',{session:f.session,action:'add',text:'Run npm test.'});
  const [task]=(await f.view()).tasks;
  end(await f.send({taskId:task.id,text:'请运行 npm run lint。',restrictedCommands:true}),'unverified');
  const request=f.requests[1].messages.at(-1).content;
  assert.match(request,/explicitly requested/);
  assert.match(request,/lint/);
  assert.deepEqual((await f.view()).agent.checks.map(row=>row.command),['npm ["test"]']);
});

for(const kind of ['missed','corrected','already-ran','cancelled','restart'])
test('steered checks replace old requirements and need fresh evidence · '+kind,async t=>{
  let run;
  const f=await fixture(t,async (b,i)=>{
    if(kind==='already-ran' && i===0)return verify(b,['test'],'prior');
    if(i===(kind==='already-ran'?1:0)){
      await f.api('agent/control',{session:f.session,action:'steer',run,
        text:kind==='cancelled'?'Stop. Do not run npm test.':'Run npm test.'});
      return answer(b,'Before correction.');
    }
    if(kind==='restart' && i===1)return verify(b,['--version'],'wrong');
    if(kind==='corrected' && i===2)return verify(b,['test'],'new');
    return answer(b,'All done.');
  },{approval:kind==='restart'?'auto':'full'});
  await f.enable(anyCheck);
  run=f.request().id;
  let events=await f.send({id:run,text:kind==='already-ran'?'Inspect the project.':'Run npm run lint.',restrictedCommands:true});
  if(kind==='restart'){
    end(events,'review');
    const {agent}=await f.view();
    await f.api('plugin/call',{session:f.session,id:agent.resume.lastApproval,action:'once'});
    await f.restart();
    events=await f.send({resumeMessage:agent.message});
  }
  end(events,kind==='corrected'||kind==='cancelled'?'complete':'unverified');
  const view=await f.view();
  assert.equal(view.pluginCalls.length,['corrected','already-ran','restart'].includes(kind)?1:0);
  assert.deepEqual(view.control.inputs,[]);
  const reminders=f.requests.map(b=>b.messages.at(-1).content).filter(text=>text.includes('explicitly requested'));
  assert.equal(reminders.length,kind==='cancelled'?0:1);
  if(reminders.length){
    assert.match(reminders[0],/test/);
    assert.doesNotMatch(reminders[0],/lint/);
  }
});

test('approval and restart do not repeat a verification reminder already sent for this run',async t=>{
  const f=await fixture(t,(b,i)=>i===1?verify(b,['--version'],'unrelated'):answer(b,'Finished.'),{approval:'auto'});
  await f.enable(anyCheck);
  end(await f.send({text:'Run npm test.',restrictedCommands:true}),'review');
  const {agent}=await f.view();
  await f.api('plugin/call',{session:f.session,id:agent.resume.lastApproval,action:'once'});
  await f.restart();
  end(await f.send({resumeMessage:agent.message}),'unverified');
  assert.equal(f.requests.length,3);
  assert.match(f.requests[1].messages.at(-1).content,/explicitly requested/);
  assert.doesNotMatch(f.requests[2].messages.at(-1).content,/explicitly requested/);
});
