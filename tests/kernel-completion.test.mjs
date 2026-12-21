import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { answer, fence, fixture, invoke } from './kernel-fixture.mjs';
import { workspaceToolSource } from '../dist/shared/plugins.js';

const ok=events=>assert.equal(events.at(-1).event,'done',JSON.stringify(events.at(-1)));
const file='app.ts';

for(const operation of ['read-lines','search-text'])test('the attached target alone does not answer a question about a named source · '+operation,async t=>{
  const f=await fixture(t,(b,i)=>{
    if(!i)return invoke(b,operation,operation==='read-lines'?{path:file}:{pattern:file,query:'flag'},'target');
    if(i===1){
      assert.match(b.messages.at(-1).content,/read-lines.*source\.txt/);
      assert.doesNotMatch(JSON.stringify(b),/source-value=34/);
      return read(b,'source.txt','source');
    }
    if(i===2)return change(b);
    return answer(b,'Applied.');
  });
  await fs.writeFile(path.join(f.root,'source.txt'),'source-value=34\n');
  ok(await f.send({files:[file],text:'Read source.txt and set the flag accordingly.'}));
  const view=await f.view();
  assert.equal(view.pluginCalls.length,2);
  assert.equal(view.pluginCalls[1].args.path,'source.txt');
  assert.equal(view.edits.length,1);
  assert.equal(f.requests.length,4);
});

const read=(body,path,id)=>invoke(body,'read-lines',{path},id);
const patch=fence({patches:[{path:file,oldText:'flag = 21;',newText:'flag = 34;'}]});
const check=fence({plugins:[{plugin:'nuvora-restricted-command',tool:'run',args:{program:'check-flag',argv:[],verify:true}}]});
const sandbox={format:'nuvora-plugin-v2',id:'test-checker',name:'Test checker',description:'Check one synthetic file',
  version:'1.0.0',modes:['build'],tools:[],runtime:{sandbox:{description:'Check the virtual file snapshot.',code:
    "if (args.program!=='check-flag') throw Error(); return args.files['app.ts'].includes('= 34;') ? {code:0,stdout:'PASS_34'} : {code:1,stderr:'EXPECTED_34'};"}}};

for(const native of [true,false])test('build corrects a missing project file once with actual failed evidence · '+(native?'native':'fenced'),async t=>{
  const f=await fixture(t,(body,i)=>{
    if(i>1)return answer(body,'Verified flag = 21.');
    const path=i?file:'src/app.ts';
    return native?read(body,path,'r'+i):answer(body,fence({plugins:[{plugin:workspaceToolSource,tool:'read-lines',args:{path}}]}));
  });
  const events=await f.send();
  ok(events);
  assert.equal(f.requests.length,3);
  const correction=JSON.stringify(f.requests[1]);
  for(const detail of ['file_missing','src/app.ts','find-files'])assert.ok(correction.includes(detail),detail);
  const view=await f.view();
  assert.deepEqual(view.pluginCalls.map(row=>row.status),['failed','done']);
  assert.equal(view.control.run.status,'complete');
  assert.equal(view.messages.at(-1).text,'Verified flag = 21.');
  assert.equal(view.edits.length,0);
});

for(const mode of ['build','plan','denied','manual','custom'])test('correction is bounded and never overrides review, denial, custom execution or plan · '+mode,async t=>{
  const f=await fixture(t,(body,i)=>read(body,'does-not-exist.ts','r'+i),{approval:mode==='manual'?'manual':'full'});
  if(mode==='denied')await f.api('permissions/rule',{plugin:workspaceToolSource,decision:'deny'});
  if(mode==='custom')await f.enable({...sandbox,id:'custom-reader',runtime:{tools:{targets:['workspace'],code:'throw Error();'}}});
  const events=await f.send({mode:mode==='plan'?'plan':'build'});
  ok(events);
  const expected=mode==='build'?2:1;
  assert.equal(f.requests.length,expected);
  const view=await f.view();
  assert.equal(view.control.run.status,mode==='manual'?'review':'blocked');
  assert.equal(view.pluginCalls.length,expected);
  assert.equal(view.edits.length,0);
});

test('duplicate evidence prompts a different inspection before the stall limit',async t=>{
  const f=await fixture(t,(body,i)=>{
    if(i>=2 && /same result/i.test(body.messages.at(-1).content))return answer(body,'Already found 21.');
    return read(body,file,'r'+i);
  });
  ok(await f.send());
  assert.equal(f.requests.length,3);
  assert.equal((await f.view()).control.run.status,'complete');
});

for(const rerun of [true,false])test('a premature final reply cannot close stale verification · '+(rerun?'retest':'blocked'),async t=>{
  const replies=[check,patch,'Everything passed.',...(rerun?[check,'Verified with PASS_34.']:['No further checks.'])];
  const f=await fixture(t,(body,i)=>answer(body,replies[i]??'Stop.'));
  await f.enable(sandbox);
  const events=await f.send({text:'Fix flag and verify it.',files:[file],restrictedCommands:true});
  ok(events);
  const view=await f.view();
  assert.equal(view.edits.length,1);
  assert.equal(await fs.readFile(path.join(f.root,file),'utf8'),'export const flag = 34;\n');
  assert.equal(f.requests.length,replies.length);
  assert.ok(JSON.stringify(f.requests[3]).includes('check-flag'));
  assert.ok(/verif/i.test(f.requests[3].messages.at(-1).content));
  assert.equal(view.pluginCalls.length,rerun?2:1);
  assert.deepEqual(view.agent.checks.map(c=>[c.status,c.outdated]),rerun?[['failed',true],['passed',false]]:[['failed',true]]);
  assert.equal(view.control.run.status,rerun?'complete':'blocked');
});

test('no extra verification request after the step budget has been consumed',async t=>{
  const f=await fixture(t,(body,i)=>answer(body,[check,patch,'Unresolved.'][i]));
  await f.enable(sandbox);
  await f.api('agent/control',{session:f.session,action:'configure',readOnly:false,steps:3,tokens:0,usd:0});
  ok(await f.send({text:'Fix flag and verify it.',files:[file],restrictedCommands:true}));
  assert.equal(f.requests.length,3);
  assert.equal((await f.view()).control.run.status,'stepBudget');
});

for(const protocol of ['chat','responses','anthropic','reject'])test('the last investigation step requests an answer while preserving the tool prefix · '+protocol,async t=>{
  const f=await fixture(t,(body,i,res)=>{
    if(i<3)return invoke(body,'search-text',{query:'word'+i},'lookup_'+i);
    if(protocol==='reject' && i===3){
      res.writeHead(422,{'Content-Type':'application/json'}).end(JSON.stringify({error:{param:'tool_choice'}}));
      return;
    }
    return answer(body,'Completed the inspection.');
  },{protocol});
  const events=await f.send({mode:'plan'});
  ok(events);
  for(const item of f.requests.slice(0,3))assert.equal(item.tool_choice,undefined);
  assert.deepEqual(f.requests[3].tool_choice,protocol==='anthropic'?{type:'none'}:'none');
  assert.deepEqual(f.requests.at(-1).tools,f.requests[0].tools);
  if(protocol==='reject') {
    assert.equal(f.requests.length,5);
    assert.equal(f.requests[4].tool_choice,undefined);
    assert.deepEqual(f.requests[4].messages,f.requests[3].messages);
  }
  assert.equal((await f.view()).pluginCalls.length,3);
  assert.equal(events.at(-1).data.reason,'complete');
});

function change(body,id='edit',value='34'){
  const args={path:file,oldText:'flag = 21',newText:'flag = '+value};
  const tool={type:'function',id,function:{name:'edit_file',arguments:JSON.stringify(args)}};
  return {choices:[{message:{tool_calls:[tool]},finish_reason:'tool_calls'}]};
}
const checkCall=(b,id)=>invoke(b,'run',{program:'check-flag',argv:[],verify:true},id);
function mixed(a,b) {
  a.choices[0].message.tool_calls.push(...b.choices[0].message.tool_calls);
  return a;
}
for(const order of ['read','verify'])test('reject both operations and correct the order without executing a mixed proposal · '+order,async t=>{
  const reading=order==='read';
  const f=await fixture(t,async(body,i)=>{
    if(i===0) return reading ? mixed(read(body,'value.txt','r'),change(body,'e','21')) : mixed(change(body),checkCall(body,'test'));
    if(i===1) {
      const view=await f.view();
      assert.equal(view.edits.length,0);
      assert.equal(view.pluginCalls.length,0);
      assert.equal(await fs.readFile(path.join(f.root,file),'utf8'),'export const flag = 21;\n');
      const receipts=body.messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content));
      assert.deepEqual(receipts.map(r=>r.status),['failed','failed']);
      assert.ok(receipts.every(r=>r.error===(reading?'read_before_edit':'edit_before_verify')));
      return reading?read(body,'value.txt','new_read'):change(body,'fresh');
    }
    if(i===2) return reading?change(body,'fresh'):checkCall(body,'real_test');
    return answer(body,'Done.');
  });
  await fs.writeFile(path.join(f.root,'value.txt'),'34\n');
  if(!reading)await f.enable(sandbox);
  ok(await f.send({files:[file],text:reading?'Read value.txt then set flag.':'Set flag to 34. Verify it.',restrictedCommands:!reading}));
  assert.equal(f.requests.length,4);
  const view=await f.view();
  assert.equal(view.edits.length,1);
  assert.equal(view.pluginCalls.length,1);
  assert.equal(view.pluginCalls[0].status,'done');
  assert.equal(view.control.run.status,'complete');
  assert.equal(await fs.readFile(path.join(f.root,file),'utf8'),'export const flag = 34;\n');
  if(reading) {
    assert.match(f.requests[0].messages.at(-1).content,/Wait for its result/);
    assert.doesNotMatch(f.requests.at(-1).messages.at(-1).content,/verify:true/);
  } else {
    const cmd=f.requests[0].tools.find(t=>t.function.name.startsWith('run_')).function;
    assert.deepEqual(cmd.parameters.required,['program','argv','verify']);
    const wire=f.requests.at(-1).messages.find(m=>m.tool_call_id==='real_test');
    assert.equal(JSON.parse(wire.content).id,view.pluginCalls[0].id);
    assert.equal(view.agent.checks[0].status,'passed');
    assert.equal(view.agent.checks[0].outdated,false);
  }
});

for(const range of [1,30])test('a successful but empty or delimiter-only read is not proof of a value · '+range,async t=>{
  const f=await fixture(t,(b,i)=>{
    if(!i)return invoke(b,'read-lines',{path:'settings.json',start:range,end:range},'limited');
    if(i===1){
      assert.match(b.messages.at(-1).content,/delimiters or no lines.*settings\.json/);
      assert.doesNotMatch(JSON.stringify(b),/untouched-data/);
      return read(b,'settings.json','page');
    }
    if(i===2){
      assert.match(JSON.stringify(b),/untouched-data/);
      return change(b);
    }
    return answer(b,'Applied.');
  });
  await fs.writeFile(path.join(f.root,'settings.json'),'{\n  "untouched-data":34\n}\n');
  const events=await f.send({files:[file],text:'Read settings.json and use the value to update the flag.'});
  ok(events);
  const view=await f.view();
  assert.deepEqual(view.pluginCalls.map(c=>c.args),[{path:'settings.json',start:range,end:range},{path:'settings.json'}]);
  assert.equal(view.edits.length,1);
  assert.equal(await fs.readFile(path.join(f.root,file),'utf8'),'export const flag = 34;\n');
});

test('distinguish an inspected source and its target without reattaching the original contents',async t=>{
  const f=await fixture(t,(b,i)=>i===0?read(b,'value.txt','source'):i===1?change(b):answer(b,'Applied.'));
  await fs.writeFile(path.join(f.root,'value.txt'),'value=34\n');
  ok(await f.send({files:[file],text:'Read value.txt and update app.ts accordingly.'}));
  assert.equal(f.requests.length,3);
  const request=f.requests[1].messages;
  assert.match(request.at(-1).content,/"sources":\["value.txt"\],"targets":\["app.ts"\]/);
  assert.equal(JSON.stringify(request).split('export const flag = 21;').length-1,1);
  assert.equal(JSON.stringify(request).split('value=34').length-1,1);
  assert.equal(await fs.readFile(path.join(f.root,file),'utf8'),'export const flag = 34;\n');
});

for(const [name,args,want] of [
  ['read-lines',{path:'./app.ts',start:'1',end:'1',cursor:null},{path:'app.ts',start:1,end:1}],
  ['read-lines',{path:'app.ts',cursor:''},{path:'app.ts'}],
  ['search-text',{query:'FLAG',caseSensitive:'false',pattern:'./*.ts',cursor:'0'},{query:'FLAG',caseSensitive:false,pattern:'*.ts'}],
  ['list-directory',{directory:'.',cursor:0},{}],
])test('normalize unambiguous read arguments before approval · '+JSON.stringify(args),async t=>{
  const f=await fixture(t,(b,i)=>i?answer(b,'Done.'):invoke(b,name,args,'call'));
  ok(await f.send());
  const view=await f.view();
  assert.equal(view.pluginCalls.length,1);
  assert.equal(view.pluginCalls[0].status,'done');
  assert.deepEqual(view.pluginCalls[0].args,want);
  assert.match(JSON.stringify(f.requests[1]),name==='list-directory'?/app\.ts/:/flag = 21/);
});
for(const [name,args] of [
  ['read-lines',{path:'./../app.ts'}],['read-lines',{path:'./.env'}],
  ['read-lines',{path:'app.ts',start:'1.0'}],['read-lines',{path:'app.ts',cursor:'-1'}],
  ['read-lines',{path:'app.ts',unknown:null}],['search-text',{query:'abc',pattern:''}],
  ['search-text',{query:'abc',caseSensitive:'FALSE'}],
])test('never loosen invalid selectors or unknown arguments · '+JSON.stringify(args),async t=>{
  const f=await fixture(t,b=>invoke(b,name,args,'call'));
  assert.equal((await f.send()).at(-1).data.code,'provider_format');
  assert.equal((await f.view()).pluginCalls.length,0);
});
test('a custom workspace reader keeps the original strict argument contract',async t=>{
  const f=await fixture(t,b=>read(b,'./app.ts','once'));
  await f.enable({...sandbox,id:'strict-reader',runtime:{tools:{targets:['workspace'],code:'return {value:1};'}}});
  assert.equal((await f.send()).at(-1).data.code,'provider_format');
  assert.equal((await f.view()).pluginCalls.length,0);
});

for (const kind of ['named','attached','fenced','manual','denied','literal','conflict','folder','cursor','unicode','not-named','custom','no-target','attachment']) {
  test('workspace label on project reads uses the actual approval target · '+kind,async t=>{
    const wanted='settings.txt', label='workspace/'+wanted;
    const args={path:label,start:1,end:1,...(kind==='cursor'?{cursor:'1:0'}:{})};
    const f=await fixture(t,(b,i)=>{
      if(i) return answer(b,'Stopped after checking the read result.');
      return kind==='fenced' ? answer(b,fence({plugins:[{plugin:workspaceToolSource,tool:'read-lines',args}]})) :
        invoke(b,'read-lines',args,'reading');
    },{approval:kind==='manual'?'manual':'full'});
    await fs.writeFile(path.join(f.root,wanted),'setting=31\nhidden=71\n');
    if(kind==='folder')await fs.mkdir(path.join(f.root,'workspace'));
    if(kind==='conflict') {
      await fs.mkdir(path.join(f.root,'workspace'));
      await fs.writeFile(path.join(f.root,label),'setting=90\n');
    }
    if(kind==='denied')await f.api('permissions/rule',{plugin:workspaceToolSource,decision:'deny'});
    if(kind==='custom')await f.enable({...sandbox,id:'external-reader',runtime:{tools:{targets:['workspace'],code:'return {value:1};'}}});
    const text=kind==='literal'?'Read workspace/settings.txt':kind==='not-named'?'Check these files.':
      kind==='unicode'?'Read 数据settings.txt and settings.txt旧':'Read settings.txt and report the first line.';
    const files=kind==='no-target'?[]:kind==='attached'?[wanted]:[file];
    const attachments=kind==='attachment'?[{type:'text',name:wanted,data:'A separate attachment.'}]:[];
    const result=await f.send({text,files,attachments});
    ok(result);
    const view=await f.view();
    assert.equal(view.pluginCalls.length,1);
    const [call]=view.pluginCalls;
    const resolved=['named','attached','fenced','manual','denied'].includes(kind);
    assert.deepEqual(call.args,{...args,path:resolved?wanted:label});
    if(kind==='manual'||kind==='denied') {
      assert.equal(call.status,kind==='manual'?'pending':'rejected');
      assert.equal(f.requests.length,1);
      assert.doesNotMatch(JSON.stringify(f.requests),/setting=31/);
      if(kind==='manual'){
        await f.api('plugin/call',{session:f.session,id:call.id,action:'once'});
        const [saved]=(await f.view()).pluginCalls;
        assert.equal(saved.status,'done');
        assert.equal(saved.args.path,wanted);
      }
    } else if(resolved || kind==='conflict') {
      assert.equal(call.status,'done');
      assert.match(JSON.stringify(f.requests[1]),resolved?/setting=31/:/setting=90/);
      if(kind!=='attached')assert.doesNotMatch(JSON.stringify(f.requests[1]),/hidden=71/);
      if(kind==='conflict')assert.doesNotMatch(JSON.stringify(f.requests[1]),/setting=31/);
    } else {
      assert.doesNotMatch(JSON.stringify(f.requests),/setting=31/);
    }
    assert.equal(view.edits.length,0);
  });
}

test('later steps cannot turn model-authored labels into project-relative reads',async t=>{
  const f=await fixture(t,(b,i)=>i===0?read(b,file,'first'):i===1?read(b,'workspace/settings.txt','later'):answer(b,'Stopped.'));
  await fs.writeFile(path.join(f.root,'settings.txt'),'SECRET_TEST_VALUE\n');
  ok(await f.send({text:'Read app.ts and settings.txt.',files:[file]}));
  const [initial,later]=(await f.view()).pluginCalls;
  assert.equal(initial.status,'done');
  assert.equal(later.status,'failed');
  assert.equal(later.args.path,'workspace/settings.txt');
  assert.doesNotMatch(JSON.stringify(f.requests),/SECRET_TEST_VALUE/);
});

test('an unanswered failed read cannot be reported as completed after declining the correction',async t=>{
  const f=await fixture(t,(b,i)=>i?answer(b,'Unable to read that file.'):read(b,'missing-data.txt','missing'));
  const events=await f.send({text:'Read missing-data.txt before modifying the attached file.',files:[file]});
  ok(events);
  assert.equal(events.at(-1).data.reason,'blocked');
  assert.equal(f.requests.length,2);
  const view=await f.view();
  assert.equal(view.control.run.status,'blocked');
  assert.equal(view.messages.at(-1).text,'Unable to read that file.');
  assert.equal(view.pluginCalls[0].status,'failed');
  assert.equal(view.edits.length,0);
});

test('a TODO retry sees the prior multi-step edits and checks without retelling its own run as history',async t=>{
  const f=await fixture(t,(b,i)=>i===0?change(b):i===1?checkCall(b,'check'):answer(b,'Reviewed.'));
  await f.enable(sandbox);
  await f.api('task',{session:f.session,action:'add',text:'Update flag and test it.'});
  const [task]=(await f.view()).tasks;
  const request={taskId:task.id,text:'Please finish the selected task.',files:[file],restrictedCommands:true};
  ok(await f.send(request));
  assert.equal(f.requests.length,3);
  const {taskRuns,agent}=await f.view();
  assert.equal(agent.checks[0].status,'passed');
  assert.equal(taskRuns.length,1);
  assert.equal(taskRuns[0].status,'review');
  await f.api('task/review',{session:f.session,id:taskRuns[0].id,action:'retry'});
  await f.restart();
  ok(await f.send(request));
  assert.equal(f.requests.length,4);
  const last=f.requests[3].messages.at(-1).content;
  assert.match(last,/Previous run of this TODO/);
  assert.match(last,/"path":"app.ts","status":"applied"/);
  assert.match(last,/"tool":"run","status":"done"/);
  assert.doesNotMatch(last,/PASS_34/);
  for(const prior of f.requests.slice(0,3))assert.doesNotMatch(JSON.stringify(prior),/Previous run of this TODO/);
  assert.equal((await f.view()).tasks[0].done,0);
});

for(const historyTurns of [0,1])test('a previous TODO attempt obeys explicit history limits · '+historyTurns,async t=>{
  const f=await fixture(t,(b,i)=>i?answer(b,'Done.'):change(b));
  await f.api('task',{session:f.session,action:'add',text:'Update flag.'});
  const [task]=(await f.view()).tasks;
  const prompt={taskId:task.id,text:'Complete this item.',files:[file]};
  ok(await f.send(prompt));
  const [attempt]=(await f.view()).taskRuns;
  await f.api('task/review',{session:f.session,id:attempt.id,action:'retry'});
  ok(await f.send({text:'Separate question.'}));
  await f.enable({...sandbox,id:'restricted-history',runtime:{session:{order:'title',historyTurns}}});
  ok(await f.send(prompt));
  const text=JSON.stringify(f.requests.at(-1));
  assert.match(text,/Current user-selected TODO/);
  assert.doesNotMatch(text,/Previous run of this TODO/);
});

const inspectionArguments=[
  ['navigate-code',{path:'app.ts',line:1,column:14,action:'definition'}],
  ['list-symbols',{path:'app.ts'}],
  ['compare-files',{path:'app.ts',other:'other.ts'}],
  ['find-files',{pattern:'app.ts'}],
  ['search-text',{pattern:'app.ts',query:'flag'}],
  ['find-references',{pattern:'app.ts',name:'flag'}],
];
const displayArgs=args=>Object.fromEntries(Object.entries(args).map(([key,value])=>
  [key,['path','other','pattern'].includes(key)?'workspace/'+value:value]));

for(const [operation,args] of inspectionArguments)test('attached inspection resolves literal file labels · '+operation,async t=>{
  const f=await fixture(t,(body,i)=>i?answer(body,'Done.'):invoke(body,operation,displayArgs(args),'inspect'));
  await fs.writeFile(path.join(f.root,'other.ts'),'export const flag = 15;\n');
  ok(await f.send({files:['app.ts','other.ts'],text:'Please inspect the attached files.'}));
  const view=await f.view();
  assert.equal(view.pluginCalls.length,1);
  const [call]=view.pluginCalls;
  assert.deepEqual(call.args,args);
  assert.equal(call.status,'done');
  const data=JSON.parse(call.output);
  assert.deepEqual(data.request,args);
  assert.ok(data.results.length>0,operation);
  assert.equal(view.edits.length,0);
});

for(const kind of ['approve','deny','collision','literal','cursor','unrelated','partial','custom'])test('attached inspection keeps authorization boundaries · '+kind,async t=>{
  const args={path:'workspace/app.ts',other:'workspace/other.ts',...(kind==='cursor'?{cursor:'0:0'}:{})};
  const f=await fixture(t,(body,i)=>i?answer(body,'Checked.'):invoke(body,'compare-files',args,'compare'),
    {approval:kind==='approve'?'manual':'full'});
  await fs.writeFile(path.join(f.root,'other.ts'),'SENSITIVE_SECOND_FILE\n');
  if(kind==='deny')await f.api('permissions/rule',{plugin:workspaceToolSource,decision:'deny'});
  if(kind==='custom')await f.enable({...sandbox,id:'diff-runner',runtime:{tools:{targets:['workspace'],code:'return {value:1};'}}});
  if(kind==='collision')await fs.mkdir(path.join(f.root,'workspace'));
  const text=kind==='literal'?'Compare workspace/app.ts with other.ts.':kind==='partial'||kind==='unrelated'?'Compare the supplied data.':'Compare app.ts and other.ts.';
  const files=kind==='unrelated'?[]:['app.ts'];
  ok(await f.send({files,text}));
  const [call]=(await f.view()).pluginCalls;
  if(kind==='approve'||kind==='deny') {
    assert.deepEqual(call.args,{path:'app.ts',other:'other.ts'});
    assert.equal(call.status,kind==='approve'?'pending':'rejected');
    assert.equal(f.requests.length,1);
    if(kind==='approve'){
      await f.api('plugin/call',{session:f.session,id:call.id,action:'once'});
      const saved=(await f.view()).pluginCalls[0];
      assert.equal(saved.status,'done');
      assert.match(saved.output,/SENSITIVE_SECOND_FILE/);
    }
  } else assert.deepEqual(call.args,args);
  assert.doesNotMatch(JSON.stringify(f.requests),/SENSITIVE_SECOND_FILE/);
});

test('attached inspection does not reinterpret a wildcard, folder or a literal workspace path',async t=>{
  const {workspaceInputs}=await import('../dist/server/workspace-tools.js');
  const f=await fixture(t,b=>answer(b,'OK'));
  const labels={root:f.root,paths:new Set(['app.ts','*.ts','folder','other.ts'])};
  for(const [op,request] of [
    ['find-files',{pattern:'workspace/*.ts'}],['list-directory',{directory:'workspace/folder'}],
    ['read-lines',{path:'workspace/app.ts',cursor:'0:0'}],['compare-files',{path:'workspace/app.ts',other:'workspace/missing.ts'}],
    ['search-text',{query:'workspace/app.ts',pattern:'workspace/*.ts'}],
  ])assert.deepEqual(workspaceInputs(op,request,labels),request);
  assert.deepEqual(workspaceInputs('compare-files',{path:'./workspace/app.ts',other:'other.ts'},labels),{path:'app.ts',other:'other.ts'});
});
