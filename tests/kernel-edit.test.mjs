import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {Worker} from 'node:worker_threads';
import {answer,fence,fixture,invoke} from './kernel-fixture.mjs';
import {examplePlugin} from '../dist/shared/plugins.js';
import {anchorFailure,valueHint} from '../dist/server/patches.js';

const edit={path:'app.ts',oldText:'flag = 21',newText:'flag = 34'};
const draft={text:'Edit the attached file.',files:[edit.path]};
const contents=n=>'export const flag = '+n+';\n';
const source=f=>fs.readFile(path.join(f.root,edit.path),'utf8');
const ok=events=>assert.equal(events.at(-1).event,'done',JSON.stringify(events.at(-1)));
function propose(body,args=edit,id='patch_1'){
  const name='edit_file';
  if(body.system)return {content:[{type:'tool_use',id,name,input:args}],stop_reason:'tool_use'};
  const fn={name,arguments:JSON.stringify(args)};
  if(body.input)return {status:'completed',output:[{type:'function_call',call_id:id,...fn}]};
  return {choices:[{message:{tool_calls:[{type:'function',id,function:fn}]},finish_reason:'tool_calls'}]};
}
const advertised=body=>body.tools?.map(v=>v.function??v).find(tool=>tool.name==='edit_file');

for(const kind of ['corrected','again','declined','budget','stale'])test('a no-change proposal never counts as an applied edit · '+kind,async t=>{
  const f=await fixture(t,async(b,i)=>{
    if(!i) return propose(b,{...edit,newText:edit.oldText});
    if(i>1)return answer(b,'Finished.');
    assert.equal((await f.view()).edits.length,0);
    assert.equal(await source(f),contents(21));
    assert.equal(JSON.parse(b.messages.find(m=>m.role==='tool').content).error,'unchanged');
    if(kind==='again')return propose(b,{...edit,newText:edit.oldText},'no_change_again');
    if(kind==='declined')return answer(b,'No further edit.');
    if(kind==='stale')await fs.writeFile(path.join(f.root,edit.path),contents(56));
    return propose(b,edit,'change_after_rejection');
  });
  if(kind==='budget')await f.api('agent/control',{session:f.session,action:'configure',readOnly:false,steps:1});
  const last=(await f.send(draft)).at(-1);
  if(kind==='corrected')assert.equal(last.data.reason,'complete');
  else if(kind==='again'||kind==='budget'){
    assert.equal(last.data.reason,'blocked');
    assert.deepEqual(last.data.blocked,[edit.path]);
  }
  else assert.ok(last.event==='error' || last.data.reason==='blocked');
  const applied=kind==='corrected';
  assert.equal(f.requests.length,applied?3:kind==='budget'?1:2);
  assert.equal((await f.view()).edits.length,applied?1:0);
  assert.equal(await source(f),contents(applied?34:kind==='stale'?56:21));
});


for(const kind of ['retry','again','manual'])test('an edit cancelled by line ending restoration gets one correction · '+kind,async t=>{
  const before='// count\r\n'+contents(21).replace('\n','\r\n');
  const same={path:edit.path,oldText:before,newText:before.replaceAll('\r\n','\n')};
  const f=await fixture(t,async(b,i)=>{
    if(!i)return propose(b,same);
    if(i>1)return answer(b,'Finished.');
    const receipt=JSON.parse(b.messages.find(m=>m.role==='tool').content);
    assert.equal(receipt.error,'unchanged');
    assert.equal((await f.view()).edits.length,0);
    return propose(b,kind==='again'?same:edit,'retry');
  },{approval:kind==='manual'?'manual':'full'});
  await fs.writeFile(path.join(f.root,edit.path),before);
  const last=(await f.send(draft)).at(-1);
  assert.equal(last.data.reason,kind==='again'?'blocked':kind==='manual'?'review':'complete');
  assert.deepEqual((await f.view()).edits.map(e=>e.status),kind==='again'?[]:[kind==='manual'?'pending':'applied']);
  assert.equal(f.requests.length,kind==='retry'?3:2);
  assert.equal(await source(f),kind==='retry'?before.replace('21','34'):before);
});

for(const kind of ['full','patch','cancelled hunks'])test('a text proposal with no net change is blocked · '+kind,async t=>{
  const proposal=kind==='full'?{edits:[{path:edit.path,content:contents(21)}]}:
    {patches:kind==='patch'?[{...edit,newText:edit.oldText}]:[
      {path:edit.path,oldText:'fl',newText:'f'},{path:edit.path,oldText:'ag',newText:'lag'},
    ]};
  const f=await fixture(t,b=>answer(b,fence(proposal)));
  const last=(await f.send(draft)).at(-1);
  assert.equal(last.data.reason,'blocked');
  assert.deepEqual(last.data.blocked,[edit.path]);
  assert.equal(f.requests.length,1);
  assert.equal((await f.view()).edits.length,0);
  assert.equal(await source(f),contents(21));
});

test('an unchanged file does not block the rest of an edit batch',async t=>{
  const other='other.ts';
  const f=await fixture(t,(b,i)=>answer(b,i?'Done.':fence({edits:[
    {path:edit.path,content:contents(21)},{path:other,content:contents(34)},
  ]})));
  await fs.writeFile(path.join(f.root,other),contents(21));
  const last=(await f.send({...draft,files:[edit.path,other]})).at(-1);
  assert.equal(last.data.reason,'complete');
  assert.deepEqual((await f.view()).edits.map(e=>[e.path,e.status]),[[other,'applied']]);
  assert.equal(await source(f),contents(21));
  assert.equal(await fs.readFile(path.join(f.root,other),'utf8'),contents(34));
});

for(const kind of ['spacing','duplicate','decline','stale','budget'])test('provide literal edit context without applying a rejected replacement · '+kind,async t=>{
  const repeated=kind!=='spacing';
  const before=repeated?'def up(n):\r\n    return n - 1\r\n\r\ndef down(n):\r\n    return n - 1\r\n':
    '{\n  "editor": { "active": false },\n  "preview": { "active": false }\n}\n';
  const target=repeated?'steps.py':'view.json';
  const oldText=repeated?'return n - 1':'{"editor": { "active": false }, "preview": { "active": false }}';
  const newText=repeated?'return n + 1':oldText.replace('false','true');
  const expected=repeated?before.replace('n - 1','n + 1'):before.replace('false','true');
  const f=await fixture(t,async(b,i)=>{
    if(!i)return propose(b,{path:target,oldText,newText});
    if(i>1)return answer(b,'Updated.');
    assert.equal(await fs.readFile(path.join(f.root,target),'utf8'),before);
    const receipt=JSON.parse(b.messages.find(m=>m.role==='tool').content);
    assert.equal(receipt.status,'failed');
    assert.equal(receipt.options.length,repeated?2:1);
    assert.ok(Buffer.byteLength(JSON.stringify(receipt.options))<=1200);
    for(const item of receipt.options) {
      assert.deepEqual(Object.keys(item).sort(),['newText','oldText']);
      assert.equal(before.replaceAll('\r\n','\n').split(item.oldText).length,2);
    }
    const fix=receipt.options.find(o=>o.oldText.includes(repeated?'def up':'"editor"'));
    assert.ok(fix);
    if(!repeated)assert.equal(fix.oldText,'  "editor": { "active": false },');
    if(kind==='decline')return answer(b,'This change is ambiguous.');
    if(kind==='stale')await fs.writeFile(path.join(f.root,target),before+'# changed');
    return propose(b,{path:target,...fix},'replacement');
  });
  await fs.writeFile(path.join(f.root,target),before);
  if(kind==='budget')await f.api('agent/control',{session:f.session,action:'configure',readOnly:false,steps:1});
  const events=await f.send({files:[target],text:'Fix the first item only.'});
  if(kind!=='stale')ok(events);
  const applied=['spacing','duplicate'].includes(kind);
  assert.equal((await f.view()).edits.length,applied?1:0);
  assert.equal(await fs.readFile(path.join(f.root,target),'utf8'),applied?expected:kind==='stale'?before+'# changed':before);
  assert.equal(f.requests.length,applied?3:kind==='budget'?1:2);
});

test('joined lines in part of an attachment offer only a unique, exact one-line retry',async t=>{
  const lines=['function label(input) {','  return input.name','    .trim()','    .toUpperCase();','}',''];
  const before=lines.join('\r\n');
  const oldText='return input.name .trim() .toUpperCase();';
  const patch={path:edit.path,oldText,newText:oldText.replace('Upper','Lower')};
  for (const source of [before+before,before.replace('return','yield'),before.replace('input.name','input. name'),
      before.replace('return','if (ok) return'),before.replace('Case();','Case(); // comment'),
      before+'\r\n.toUpperCase();']) assert.equal(anchorFailure(source,patch)?.options,undefined);
  assert.equal(anchorFailure(before,{...patch,newText:patch.newText.replace('name','key')})?.options,undefined);
  const f=await fixture(t,async(b,i)=>{
    if(!i)return propose(b,patch);
    if(i>1)return answer(b,'Edited.');
    assert.equal(await source(f),before);
    const receipt=JSON.parse(b.messages.find(m=>m.role==='tool').content);
    assert.deepEqual(receipt.options,[{oldText:lines[3],newText:lines[3].replace('Upper','Lower')}]);
    return propose(b,{path:patch.path,...receipt.options[0]},'new_call');
  });
  await fs.writeFile(path.join(f.root,edit.path),before);
  ok(await f.send(draft));
  assert.equal(await source(f),before.replace('Upper','Lower'));
});

for(const kind of ['overlap','many','too-long','different','same-line'])test('avoid misleading or excessive edit options · '+kind,async t=>{
  const oldText=kind==='different'?'return n-2':kind==='overlap'?'xx':'return n - 1';
  const body=kind==='same-line'?'return n - 1, return n - 1\n':kind==='overlap'?'xxx\n':
    Array.from({length:kind==='many'?6:2},(_,i)=>(kind==='too-long'?'C'.repeat(750):'')+'label'+i+':\n    return n - 1\n').join('\n');
  const f=await fixture(t,(b,i)=>i?answer(b,'Cannot match.'):propose(b,{...edit,oldText,newText:'next'}));
  await fs.writeFile(path.join(f.root,edit.path),body);
  ok(await f.send(draft));
  const result=JSON.parse(f.requests[1].messages.find(m=>m.role==='tool').content);
  assert.equal(result.options,undefined);
  assert.equal(result.status,'failed');
  assert.equal(await source(f),body);
});


for(const protocol of ['chat','responses','anthropic'])test('native edit proposals use the existing review, apply and undo flow · '+protocol,async t=>{
  const f=await fixture(t,(body,i)=>i?answer(body,'Changed.'):propose(body),{protocol,approval:'manual'});
  const events=await f.send(draft);
  ok(events);
  assert.equal(events.at(-1).data.reason,'review');
  const offered=advertised(f.requests[0]);
  assert.deepEqual((offered.parameters??offered.input_schema).required,['path','oldText','newText']);
  assert.equal(f.requests.length,1);
  const {edits,pluginCalls}=await f.view();
  assert.equal(pluginCalls.length,0);
  assert.equal(edits.length,1);
  assert.equal(edits[0].status,'pending');
  assert.equal(await source(f),contents(21));
  const target={session:f.session,id:edits[0].id};
  await f.api('edit',{...target,action:'apply'});
  assert.equal(await source(f),contents(34));
  await f.restart();
  await f.api('edit',{...target,action:'undo'});
  assert.equal(await source(f),contents(21));
});

test('native proposals require selected build targets and never run in read-only, plan or daily mode',async t=>{
  const f=await fixture(t,body=>answer(body,'OK'));
  ok(await f.send());
  ok(await f.send({...draft,mode:'plan'}));
  await f.api('agent/control',{session:f.session,action:'configure',readOnly:true});
  ok(await f.send(draft));
  const daily=await fixture(t,body=>answer(body,'OK'),{core:'daily'});
  ok(await daily.send());
  for(const body of [...f.requests,...daily.requests])assert.equal(advertised(body),undefined);
  assert.equal((await f.view()).edits.length,0);
});

test('a native edit is paired with its actual review outcome before a subsequent model request',async t=>{
  const f=await fixture(t,(body,i)=>i?answer(body,'Changed.'):propose(body));
  const events=await f.send(draft);
  ok(events);
  assert.equal(await source(f),contents(34));
  assert.equal(f.requests.length,2);
  const follow=f.requests[1].messages;
  const action=follow.find(row=>row.tool_calls);
  assert.equal(action.tool_calls[0].id,'patch_1');
  assert.equal(action.tool_calls[0].function.name,'edit_file');
  const receipt=JSON.parse(follow.find(row=>row.tool_call_id==='patch_1').content);
  assert.equal(receipt.status,'done');
  assert.equal(receipt.path,'app.ts');
  assert.equal(receipt.review,'applied');
  assert.ok(!Object.hasOwn(receipt,'id'));
  assert.ok(follow.at(-1).content.includes('flag = 34;'));
  assert.equal((await f.view()).edits.length,1);
  assert.equal((await f.view()).messages.at(-1).text,'Changed.');
});

test('native multi-hunk editing remains atomic and goes through the selected patch component',async t=>{
  const f=await fixture(t,(body,i)=>{
    if(i%2)return answer(body,'Done.');
    const value=propose(body);
    value.choices[0].message.tool_calls.push(...propose(body,{...edit,oldText:'const',newText:'let'},'patch_2').choices[0].message.tool_calls);
    return value;
  });
  const choice=await f.enable({...examplePlugin,id:'custom-patch',name:'Custom patch',tools:[],runtime:{patch:{
    code:"return args.patches.length===2 && args.path==='app.ts' ? {content:'custom result\\n'} : {conflict:true};"
  }}});
  ok(await f.send(draft));
  assert.equal(await source(f),'custom result\n');
  const view=await f.view();
  await f.api('edit',{session:f.session,id:view.edits[0].id,action:'undo'});
  await f.api('plugin',{action:'disable',...choice});
  ok(await f.send(draft));
  assert.equal(await source(f),'export let flag = 34;\n');
});

for(const issue of ['unselected','extra','mixed','stale','ambiguous','no-op'])test('invalid native proposals cannot modify any file · '+issue,async t=>{
  const other='other.ts';
  const f=await fixture(t,async body=>{
    if (issue==='stale')await fs.writeFile(path.join(f.root,edit.path),contents(78));
    const value=propose(body,issue==='unselected'?{...edit,path:other}:issue==='extra'?{...edit,force:true}:
      issue==='no-op'?{...edit,newText:edit.oldText}:edit);
    if(issue==='mixed')value.choices[0].message.tool_calls.push(...invoke(body,'read-lines',{path:edit.path},'second').choices[0].message.tool_calls);
    return value;
  });
  await fs.writeFile(path.join(f.root,other),contents(21));
  if(issue==='ambiguous')await fs.writeFile(path.join(f.root,edit.path),contents(21).repeat(2));
  const events=await f.send(draft);
  const view=await f.view();
  assert.equal(view.edits.length,0);
  assert.equal(view.pluginCalls.length,0);
  assert.ok(events.at(-1).data.code==='provider_format'||events.at(-1).data.reason==='blocked');
  assert.equal(await source(f),issue==='ambiguous'?contents(21).repeat(2):issue==='stale'?contents(78):contents(21));
  assert.equal(await fs.readFile(path.join(f.root,other),'utf8'),contents(21));
});

test('a resumed run rejects reused edit IDs even after restarting and approving an edit',async t=>{
  const f=await fixture(t,(body,i)=>propose(body,i?{...edit,oldText:'flag = 34',newText:'flag = 45'}:edit),{approval:'manual'});
  ok(await f.send(draft));
  const {edits:[row]}=await f.view();
  await f.api('edit',{session:f.session,id:row.id,action:'apply'});
  await f.restart();
  const events=await f.send({resumeMessage:row.message});
  assert.equal(events.at(-1).data.code,'provider_format');
  assert.equal((await f.view()).edits.length,1);
  assert.equal(await source(f),contents(34));
});

for(const collision of [false,true])test('an attachment label resolves only without a real project path collision · '+collision,async t=>{
  const label='workspace/'+edit.path;
  const f=await fixture(t,(body,i)=>i?answer(body,'Done.'):propose(body,{...edit,path:label}));
  if (collision) {
    await fs.mkdir(path.join(f.root,'workspace'));
    await fs.writeFile(path.join(f.root,label),contents(21));
  }
  const events=await f.send(draft);
  if (collision) {
    assert.equal(events.at(-1).data.code,'provider_format');
    assert.equal(await fs.readFile(path.join(f.root,label),'utf8'),contents(21));
    assert.equal(await source(f),contents(21));
    assert.equal((await f.view()).edits.length,0);
  } else {
    ok(events);
    assert.equal(await source(f),contents(34));
    assert.equal((await f.view()).edits[0].path,edit.path);
    const messages=f.requests[1].messages;
    assert.equal(JSON.parse(messages.find(m=>m.tool_calls).tool_calls[0].function.arguments).path,label);
    assert.equal(JSON.parse(messages.find(m=>m.role==='tool').content).path,edit.path);
    await assert.rejects(fs.stat(path.join(f.root,label)),{code:'ENOENT'});
  }
});

const mistyped={...edit,oldText:'flag = 22'};
test('a single unmatched native anchor can be corrected against the same selected snapshot',async t=>{
  const f=await fixture(t,(body,i)=>i===0?propose(body,mistyped):i===1?propose(body,edit,'patch_2'):answer(body,'Updated.'));
  const events=await f.send(draft);
  ok(events);
  assert.equal(f.requests.length,3);
  const receipt=JSON.parse(f.requests[1].messages.find(m=>m.role==='tool').content);
  assert.deepEqual([receipt.status,receipt.error,receipt.path],['failed','old_text_not_found',edit.path]);
  assert.deepEqual(receipt.currentLines,{start:1,text:contents(21)});
  assert.ok(f.requests[1].messages.at(-1).content.includes('oldText'));
  assert.equal((await f.view()).edits.length,1);
  assert.equal(await source(f),contents(34));
  assert.equal(events.at(-1).data.reason,'complete');
});
for (const policy of ['again','stale','custom','last','manual'])test('native correction obeys the current snapshot, review and step limits · '+policy,async t=>{
  const f=await fixture(t,async (body,i)=>{
    if(policy==='stale')await fs.writeFile(path.join(f.root,edit.path),contents(78));
    return propose(body,i&&policy==='manual'?edit:mistyped,'fix_'+i);
  },{approval:policy==='manual'?'manual':'full'});
  if(policy==='last')await f.api('agent/control',{session:f.session,action:'configure',readOnly:false,steps:1});
  if(policy==='custom')await f.enable({...examplePlugin,id:'decline-anchor',name:'Decline edit',tools:[],runtime:{patch:{code:'return {conflict:true};'}}});
  const events=await f.send(draft);
  ok(events);
  assert.equal(f.requests.length,['again','manual'].includes(policy)?2:1);
  const view=await f.view();
  assert.equal(view.control.run.status,policy==='manual'?'review':'blocked');
  assert.equal(view.edits.length,policy==='manual'?1:0);
  assert.equal(await source(f),contents(policy==='stale'?78:21));
});

test('documented model and patch replacements compose with cache reporting, permissions and restoration',async t=>{
  const sample=JSON.parse(await fs.readFile(new URL('../docs/examples/cache-gateway.json',import.meta.url),'utf8'));
  const f=await fixture(t,(body,i)=>{
    if(!i)return {names:['demo']};
    if(i===1)return {actions:[{id:'demo_1',name:'edit_file',args:edit}],usage:{input:140,output:19,read:110,write:8}};
    if(i===2)return {answer:'Confirmed.',usage:{input:200,output:3,read:160}};
    if(i===3)return {answer:'No cache.',usage:{input:10,output:4,read:50}};
    return answer(body,'Built-in model.');
  });
  const model=await f.enable(sample);
  const patch=await f.enable({...examplePlugin,id:'format-patch',name:'Format',tools:[],runtime:{patch:{
    code:"return {content:args.source.replace(args.patches[0].oldText,args.patches[0].newText).replace('const','let')};"
  }}});
  assert.deepEqual((await f.api('models',{provider:f.provider})).models,['demo']);
  const result=await f.send(draft);
  ok(result);
  assert.equal(await source(f),'export let flag = 34;\n');
  assert.deepEqual(result.filter(e=>e.event==='usage').map(e=>e.data.cache),[{read:110,write:8},{read:160,write:0}]);
  const {messages}=await f.view();
  assert.deepEqual(messages.at(-1).cache,{read:160,write:0});
  assert.equal(messages.at(-1).text,'Confirmed.');
  assert.equal(f.requests[1].cache_key,f.requests[2].cache_key);
  assert.match(f.requests[1].cache_key,/^nuvora-[0-9a-f]{32}$/);
  assert.ok(f.requests[1].tools.some(tool=>tool.name==='edit_file'));
  assert.equal(f.requests[2].messages.at(-2).toolResults[0].result.review,'applied');
  await f.api('plugin',{action:'disable',...patch});
  await f.api('settings',{provider:{...f.provider,promptCache:false}});
  ok(await f.send());
  assert.equal(f.requests[3].cache_key,undefined);
  assert.equal((await f.view()).messages.at(-1).cache,undefined);
  await f.api('plugin',{action:'disable',...model});
  ok(await f.send());
  assert.deepEqual(f.routes,['/v1/models','/v1/generate','/v1/generate','/v1/generate','/v1/chat/completions']);
  assert.equal((await f.view()).messages.at(-1).text,'Built-in model.');
});

test('declining to correct an unmatched edit does not mark the rejected proposal complete',async t=>{
  const f=await fixture(t,(body,i)=>i?answer(body,'Cannot replace the requested text.'):propose(body,mistyped));
  const events=await f.send(draft);
  ok(events);
  assert.equal(f.requests.length,2);
  assert.equal(events.at(-1).data.reason,'blocked');
  assert.equal((await f.view()).edits.length,0);
  assert.equal(await source(f),contents(21));
});

test('correction only quotes nearby exact original lines and never broadens the match',async t=>{
  const raw='  "primary": 17,\r\n';
  const data='// start-marker\r\n'+'pad\r\n'.repeat(450)+raw+'pad\r\n'.repeat(450)+'// end-marker\r\n';
  const f=await fixture(t,(body,i)=>i?answer(body,'Unable to match.'):
    propose(body,{...edit,oldText:'primary: 17',newText:'primary: 29'}));
  await fs.writeFile(path.join(f.root,edit.path),data);
  ok(await f.send(draft));
  const {currentLines}=JSON.parse(f.requests[1].messages.find(m=>m.role==='tool').content);
  assert.deepEqual(currentLines,{start:451,text:'pad\r\n'+raw+'pad\r\n'});
  assert.equal(await source(f),data);
  assert.equal((await f.view()).edits.length,0);
});

const broken={...edit,newText:'flag ='};
test('a syntax error is returned before the first native patch can touch the disk',async t=>{
  const f=await fixture(t,async (body,i)=>{
    if (!i)return propose(body,broken);
    if (i===1) {
      assert.equal(await source(f),contents(21));
      return propose(body,edit,'repair');
    }
    return answer(body,'Fixed.');
  });
  const events=await f.send(draft);
  ok(events);
  assert.equal(f.requests.length,3);
  const receipt=JSON.parse(f.requests[1].messages.find(m=>m.role==='tool').content);
  assert.equal(receipt.status,'failed');
  assert.equal(receipt.error,'syntax_error');
  assert.equal(receipt.diagnostic.line,1);
  assert.match(receipt.diagnostic.code,/^TS\d+$/);
  assert.ok(receipt.diagnostic.column>0);
  assert.equal(receipt.currentLines.text,contents(21));
  assert.equal(await source(f),contents(34));
  assert.equal((await f.view()).edits.length,1);
});

test('a repeated parse error stays in review and never auto-applies even under full access',async t=>{
  const f=await fixture(t,(body,i)=>propose(body,broken,'broken_'+i));
  const events=await f.send(draft);
  ok(events);
  assert.equal(events.at(-1).data.reason,'review');
  assert.match(events.at(-1).data.reviewIssue.code,/^TS\d+$/);
  assert.equal(f.requests.length,2);
  assert.equal(await source(f),contents(21));
  await f.restart();
  const view=await f.view();
  assert.equal(view.edits.length,1);
  assert.equal(view.edits[0].status,'pending');
  assert.equal(view.agent.reviewIssue.path,'app.ts');
  await f.api('edit',{id:view.edits[0].id,session:f.session,action:'reject'});
  assert.equal((await f.view()).agent.reviewIssue,undefined);
});

for(const [name,before,from,to,code] of [
  ['prefs.json','{"n": 1}\n','1','1,','JSON'],
  ['app.js','export const n = 1;\n','1','(','TS'],
  ['App.tsx','export const node = <main />;\n','<main />','<main>','TS'],
])test('fenced patches with a new parse error are held for review · '+name,async t=>{
  const f=await fixture(t,b=>answer(b,'Review.\n'+'\x60'.repeat(3)+'nuvora\n'+
    JSON.stringify({patches:[{path:name,oldText:from,newText:to}]})+'\n'+'\x60'.repeat(3)));
  const full=path.join(f.root,name);
  await fs.writeFile(full,before);
  const events=await f.send({files:[name]});
  ok(events);
  assert.equal(events.at(-1).data.reason,'review');
  assert.ok(events.at(-1).data.reviewIssue.code.startsWith(code));
  assert.equal((await f.view()).edits[0].status,'pending');
  assert.equal(await fs.readFile(full,'utf8'),before);
});

test('syntax preflight ignores type errors and does not execute imported project code',async t=>{
  const name='module.ts';
  const f=await fixture(t,(b,i)=>i?answer(b,'Done.'):propose(b,{path:name,oldText:'"A"',newText:'3'}));
  const full=path.join(f.root,name);
  await fs.writeFile(full,'import "./side-effect";\nconst x: string = "A";\n');
  await fs.writeFile(path.join(f.root,'side-effect.js'),'throw Error("Do not execute");');
  const events=await f.send({files:[name]});
  ok(events);
  assert.equal(events.at(-1).data.reason,'complete');
  assert.equal(await fs.readFile(full,'utf8'),'import "./side-effect";\nconst x: string = 3;\n');
});

test('last-step diagnosis survives a restart without creating a bogus resume action',async t=>{
  const f=await fixture(t,b=>propose(b,broken));
  await f.api('agent/control',{session:f.session,action:'configure',readOnly:false,steps:1});
  const events=await f.send(draft);
  ok(events);
  assert.equal(events.at(-1).data.reason,'review');
  await f.restart();
  const view=await f.view();
  assert.equal(view.agent.resume,undefined);
  assert.equal(view.agent.reviewIssue.code,'TS1109');
  assert.equal(view.control.run.status,'review');
  assert.equal(await source(f),contents(21));
  await f.api('edit',{id:view.edits[0].id,session:f.session,action:'apply'});
  const after=await f.view();
  assert.equal(after.agent.reviewIssue,undefined);
  assert.equal(after.control.run.status,'stepBudget');
  assert.equal(after.agent.resume,undefined);
  assert.equal(await source(f),'export const flag =;\n');
});

test('an existing parse error does not block a separate, valid replacement',async t=>{
  const f=await fixture(t,(b,i)=>i?answer(b,'Changed.'):propose(b));
  await fs.writeFile(path.join(f.root,edit.path),'const original = ;\n'+contents(21));
  const events=await f.send(draft);
  ok(events);
  assert.equal(events.at(-1).data.reason,'complete');
  assert.equal((await f.view()).agent.reviewIssue,undefined);
  assert.equal(await source(f),'const original = ;\n'+contents(34));
});

test('an explicitly chosen patch runtime handles its own parse policy until deselected',async t=>{
  const f=await fixture(t,(b,i)=>i===1?answer(b,'Applied.'):propose(b,broken,'change_'+i));
  const choice=await f.enable({...examplePlugin,id:'patch-parser',name:'Custom syntax',tools:[],runtime:{patch:{
    code:"return {content:'export const flag =;\\n'};"
  }}});
  ok(await f.send(draft));
  assert.equal((await f.view()).edits[0].status,'applied');
  assert.equal(await source(f),'export const flag =;\n');
  await f.api('plugin',{action:'disable',...choice});
  await fs.writeFile(path.join(f.root,edit.path),contents(21));
  const next=await f.send(draft);
  ok(next);
  assert.equal(next.at(-1).data.reason,'review');
  assert.equal((await f.view()).agent.reviewIssue.code,'TS1109');
  assert.equal(await source(f),contents(21));
});

test('a rejected ambiguous anchor can be replaced only by one new exact, unique proposal',async t=>{
  const before='const a = 21;\nconst b = 21;\n';
  const f=await fixture(t,async(b,i)=>{
    if(!i)return propose(b,{...edit,oldText:'21',newText:'34'});
    if(i===1){
      assert.equal(await source(f),before);
      assert.equal(JSON.parse(b.messages.find(m=>m.role==='tool').content).error,'old_text_not_unique');
      return propose(b,{...edit,oldText:'b = 21',newText:'b = 34'},'unique');
    }
    return answer(b,'Done.');
  });
  await fs.writeFile(path.join(f.root,edit.path),before);
  ok(await f.send({...draft,text:'Update b to 34.'}));
  assert.equal(await source(f),'const a = 21;\nconst b = 34;\n');
  assert.equal((await f.view()).edits.length,1);
});

for(const target of ['file','whole','batch','command'])test('a patch repair cannot widen its scope · '+target,async t=>{
  const f=await fixture(t,(b,i)=>{
    if(!i)return propose(b,mistyped);
    if(target==='file')return propose(b,{...edit,path:'other.ts'},'wrong_path');
    if(target==='whole')return answer(b,'New file\n'+'\x60'.repeat(3)+'nuvora\n'+
      JSON.stringify({edits:[{path:'app.ts',content:'replacement'}]})+'\n'+'\x60'.repeat(3));
    if(target==='command')return invoke(b,'read-lines',{path:'app.ts'},'other');
    const value=propose(b,edit,'new_call');
    value.choices[0].message.tool_calls.push(...propose(b,{...edit,path:'other.ts'},'extra').choices[0].message.tool_calls);
    return value;
  });
  await fs.writeFile(path.join(f.root,'other.ts'),contents(21));
  const events=await f.send({...draft,files:['app.ts','other.ts']});
  assert.equal(events.at(-1).data.code,'provider_format');
  assert.equal(f.requests.length,2);
  assert.equal((await f.view()).edits.length,0);
  assert.equal((await f.view()).pluginCalls.length,0);
  assert.equal(await source(f),contents(21));
  assert.equal(await fs.readFile(path.join(f.root,'other.ts'),'utf8'),contents(21));
});

for (const change of ['steer','file','review'])test('recheck live user authority and disk versions after the syntax worker · '+change,async t=>{
  const f=await fixture(t,(b,i)=>i?answer(b,'Stopped.'):propose(b));
  const {id}=f.request(), session=f.session;
  // Insert the race exactly at the worker boundary, with no timing guesses.
  const original=Worker.prototype.terminate;
  let reached=false;
  t.mock.method(Worker.prototype,'terminate',async function(...args){
    const result=await original.apply(this,args);
    if(!reached) {
      reached=true;
      if(change==='steer'){
        await f.api('agent/control',{session,run:id,action:'steer',text:'Stop before writing.'});
        await f.api('agent/control',{session,run:id,action:'configure',readOnly:true});
      }else if(change==='file')await fs.writeFile(path.join(f.root,edit.path),contents(88));
      else await f.api('settings',{approval:'manual'});
    }
    return result;
  });
  const events=await f.send({...draft,id});
  ok(events);
  assert.equal(reached,true);
  const view=await f.view();
  assert.equal(await source(f),contents(change==='file'?88:21));
  assert.ok(!view.edits.some(e=>e.status==='applied'));
  if(change==='steer'){
    assert.equal(view.edits.length,0);
    assert.equal(f.requests.length,2);
    assert.equal(advertised(f.requests[1]),undefined);
    assert.match(JSON.stringify(f.requests[1]),/Stop before writing/);
  } else {
    assert.equal(f.requests.length,1);
    assert.equal(view.edits[0].status,'pending');
    assert.equal(view.control.run.status,change==='review'?'review':'blocked');
  }
});

test('new file and full replacements keep per-file parse warnings across unrelated turns',async t=>{
  const f=await fixture(t,(body,i)=>i?answer(body,'Follow-up.'):answer(body,fence({edits:[
    {path:'app.ts',content:'export const flag =;\n'},
    {path:'new.json',content:'{"invalid":}\n'},
    {path:'new.js',content:'const missing = \n'},
    {path:'safe.md',content:'Another change.\n'},
  ]})));
  const events=await f.send(draft);
  ok(events);
  assert.equal(events.at(-1).data.reason,'review');
  assert.equal((await f.view()).agent.resume.ready,false);
  const verify=async()=>{
    const {edits}=await f.view();
    assert.deepEqual(edits.map(e=>e.status),Array(4).fill('pending'));
    assert.deepEqual(edits.map(e=>e.reviewIssue?.code),['TS1109','JSON','TS1109',undefined]);
    assert.equal(await source(f),contents(21));
    for (const name of ['new.json','new.js','safe.md'])await assert.rejects(fs.stat(path.join(f.root,name)),{code:'ENOENT'});
  };
  await verify();
  ok(await f.send({text:'Please explain the change.'}));
  await f.restart();
  await verify();
  const view=await f.view();
  assert.equal(view.agent.resume,undefined);
  await f.api('edit',{id:view.edits[1].id,session:f.session,action:'reject'});
  assert.deepEqual((await f.view()).edits.map(e=>e.reviewIssue?.code),['TS1109',undefined,'TS1109',undefined]);
  assert.ok(!JSON.stringify(f.requests.at(-1)).includes('TS1109'));
});

test('preflight diagnostics stay bound to pending review after a separate question',async t=>{
  const f=await fixture(t,(b,i)=>i?answer(b,'Explained.'):propose(b,broken));
  await f.api('agent/control',{session:f.session,action:'configure',readOnly:false,steps:1});
  ok(await f.send(draft));
  const [edit]=(await f.view()).edits;
  ok(await f.send({text:'Please explain.'}));
  await f.restart();
  const next=await f.view();
  assert.equal(next.edits[0].reviewIssue.code,'TS1109');
  assert.equal(next.agent.reviewIssue,undefined);
  assert.equal(next.agent.resume,undefined);
  await f.api('edit',{id:edit.id,session:f.session,action:'reject'});
  assert.equal((await f.view()).edits[0].reviewIssue,undefined);
});

test('a reversed anchor names a proven source without guessing or applying the patch backwards',async t=>{
  const f=await fixture(t,async(b,i)=>{
    if(!i)return invoke(b,'read-lines',{path:'flags.cfg'},'get');
    if(i===1)return propose(b,{...edit,oldText:'flag=34',newText:'flag=21'},'reversed');
    if(i===2){
      assert.equal(await source(f),contents(21));
      const data=JSON.parse(b.messages.filter(m=>m.role==='tool').at(-1).content);
      assert.equal(data.sourcePath,'flags.cfg');
      assert.equal(data.path,'app.ts');
      assert.equal(data.error,'old_text_not_found');
      assert.equal(data.currentLines.text,contents(21));
      assert.match(b.messages.at(-1).content,/source file/);
      assert.match(b.messages.at(-1).content,/oldText.*currentLines\.text/);
      assert.match(b.messages.at(-1).content,/newText.*in place/);
      assert.match(b.messages.at(-1).content,/Do not append/);
      return propose(b,edit,'corrected');
    }
    return answer(b,'Done.');
  });
  const other=path.join(f.root,'flags.cfg');
  await fs.writeFile(other,'flag=34\n');
  const events=await f.send({...draft,text:'Read flags.cfg and apply the value to app.ts.'});
  ok(events);
  assert.equal(await source(f),contents(34));
  assert.equal(await fs.readFile(other,'utf8'),'flag=34\n');
  assert.equal((await f.view()).edits.length,1);
});

test('an unobserved source line cannot become a value-transfer hint',async t=>{
  const f=await fixture(t,(b,i)=>{
    if(!i)return invoke(b,'read-lines',{path:'values.ini',start:1,end:1},'get');
    if(i===1){
      const page=JSON.parse(b.messages.find(m=>m.role==='tool').content);
      assert.deepEqual(page.result.results.map(row=>row.text),['key=1']);
      return propose(b,{...edit,oldText:'flag=99',newText:'flag=21'},'invalid');
    }
    const data=JSON.parse(b.messages.filter(m=>m.role==='tool').at(-1).content);
    assert.equal(data.sourcePath,undefined);
    assert.doesNotMatch(b.messages.at(-1).content,/sourceLine|source file|flag=99/);
    return answer(b,'Insufficient evidence.');
  });
  await fs.writeFile(path.join(f.root,'values.ini'),'key=1\nflag=99\n');
  const events=await f.send({...draft,text:'Use values.ini for app.ts.'});
  ok(events);
  assert.equal(events.at(-1).data.reason,'blocked');
  assert.equal(f.requests.length,3);
  assert.equal(await source(f),contents(21));
});

test('the documented gateway distinguishes missing read counts from actual zero hits',async t=>{
  const sample=JSON.parse(await fs.readFile(new URL('../docs/examples/cache-gateway.json',import.meta.url),'utf8'));
  const counters=[{write:22},{read:null,write:22},{read:0,write:22},{read:75}];
  const f=await fixture(t,(_,i)=>({answer:'OK',usage:{input:100,output:5,...counters[i]}}));
  await f.enable(sample);
  for(const expected of [undefined,undefined,{read:0,write:22},{read:75,write:0}]){
    const events=await f.send();
    ok(events);
    assert.deepEqual(events.find(e=>e.event==='usage').data.cache,expected);
    assert.deepEqual((await f.view()).messages.at(-1).cache,expected);
  }
  await f.restart();
  const range=new URLSearchParams({scope:'session',session:f.session,timezone:'UTC',from:Date.now()-60_000,to:Date.now()+60_000});
  const report=await f.api('usage/report?'+range);
  assert.equal(report.totals.input,400);
  assert.deepEqual(report.totals.cache,{read:75,write:22,input:200,turns:2});
  assert.deepEqual((await f.api('bootstrap')).usage.cache,report.totals.cache);
});

test('mismatched scalar syntax can suggest one exact target line but still requires a new proposal',async t=>{
  const name='preferences.json';
  const initial='{\r\n  "autofocus": false,\r\n  "preview": false\r\n}\r\n';
  const f=await fixture(t,async(b,i)=>{
    if(!i)return propose(b,{path:name,oldText:'autofocus: false',newText:'autofocus: true'});
    assert.equal((await f.view()).edits.length,0);
    assert.equal(await fs.readFile(path.join(f.root,name),'utf8'),initial);
    const prompt=b.messages.at(-1).content;
    const expected={path:name,oldText:'  "autofocus": false,',newText:'  "autofocus": true,'};
    assert.ok(prompt.includes(JSON.stringify(expected)));
    return answer(b,'Declined.');
  });
  await fs.writeFile(path.join(f.root,name),initial);
  const result=await f.send({files:[name],text:'Enable autofocus only.'});
  ok(result);
  assert.equal(result.at(-1).data.reason,'blocked');
  assert.equal(f.requests.length,2);
  assert.equal((await f.view()).edits.length,0);
  assert.equal(await fs.readFile(path.join(f.root,name),'utf8'),initial);
});

for(const kind of ['explicit','unnamed','ambiguous','absent','type-change','another-key'])test('a scalar source hint requires actual evidence and a unique matching target · '+kind,async t=>{
  const current=kind==='ambiguous'?'let delayMs = 5;\nfunction second(){\n  const delayMs = 9;\n}\n':'export const delayMs = 5;\n';
  const line=kind==='type-change'?'delayMs=true':'delayMs=12.5';
  const f=await fixture(t,(b,i)=>{
    if(!i)return invoke(b,'read-lines',{path:'local.cfg'},'get');
    if(i===1)return propose(b,{path:edit.path,oldText:line,newText:kind==='another-key'?'value=5':'delayMs=5'},'swapped');
    const text=b.messages.at(-1).content;
    const expected=JSON.stringify({path:edit.path,oldText:'export const delayMs = 5;',newText:'export const delayMs = 12.5;'});
    if(kind==='explicit')assert.ok(text.includes(expected));
    else assert.doesNotMatch(text,/"newText":/);
    return answer(b,'Stopped.');
  });
  await fs.writeFile(path.join(f.root,'local.cfg'),(kind==='absent'?'settings=5':line)+'\n');
  await fs.writeFile(path.join(f.root,edit.path),current);
  const events=await f.send({...draft,text:kind==='unnamed'?'Review settings.':'Use local.cfg to update app.ts.'});
  ok(events);
  assert.equal(events.at(-1).data.reason,'blocked');
  assert.equal(f.requests.length,3);
  assert.equal(await source(f),current);
  assert.equal((await f.view()).edits.length,0);
});

test('value hints fail closed on repeated keys, malformed literals or unrelated changes',()=>{
  const row='  "workers": 4,';
  const hint=(file,source)=>valueHint(file,'workers:4','workers:8',source);
  assert.deepEqual(hint('{\r\n'+row+'\r\n  "other": 4\r\n}'),{oldText:row,newText:'  "workers": 8,'});
  for(const extra of ['"workers": false','workers: "left"','"workers": 5 // backup',row]){
    assert.equal(hint(row+'\r\n'+extra),undefined);
    assert.equal(hint(row,['workers:8',extra]),undefined);
  }
  assert.equal(hint(row,['something:8']),undefined);
  assert.equal(hint('  "workers": 5,'),undefined);
  assert.equal(valueHint('ready=true','ready=true','ready='+'9'.repeat(310)),undefined);
  assert.equal(valueHint(row,'workers:4','workers:8\nskip=true'),undefined);
  assert.equal(valueHint(row,'workers:4','workers:08'),undefined);
  assert.equal(valueHint(row,'workers:4','workers:4'),undefined);
  assert.equal(valueHint(row,'workers:4','slots:8'),undefined);
  assert.equal(valueHint(row,'workers=4','workers=8'),undefined);
  assert.equal(valueHint(row,'workers:4','workers:8 + 1'),undefined);
  assert.equal(hint(row+'\n'+'x'.repeat(16384)),undefined);
});

test('a one-letter key in a long target gets the correct verbatim excerpt',async t=>{
  const before='#\r\n'.repeat(500)+'  "x": 1,\r\n'+'#\r\n'.repeat(500);
  const f=await fixture(t,(body,i)=>{
    if(!i)return propose(body,{...edit,oldText:'x:1',newText:'x:2'});
    const data=JSON.parse(body.messages.find(m=>m.role==='tool').content);
    assert.deepEqual(data.currentLines,{start:500,text:'#\r\n  "x": 1,\r\n#\r\n'});
    assert.ok(body.messages.at(-1).content.includes(JSON.stringify({path:edit.path,oldText:'  "x": 1,',newText:'  "x": 2,'})));
    return answer(body,'Declined.');
  });
  await fs.writeFile(path.join(f.root,edit.path),before);
  ok(await f.send(draft));
  assert.equal(f.requests.length,2);
  assert.equal(await source(f),before);
});
