import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {answer,fence,fixture,invoke} from './kernel-fixture.mjs';
import {examplePlugin,workspaceToolSource} from '../dist/shared/plugins.js';

const app={path:'app.ts',oldText:'flag = 21',newText:'flag = 34'};
const config={path:'settings.txt',oldText:'limit=8',newText:'limit=13'};
const missing={...app,oldText:'flag = 22'};
const draft={text:'Update flag to 34 in app.ts and limit to 13 in settings.txt.',files:[app.path,config.path]};
const before=['export const flag = 21;\n','limit=8\nreserve=8\n'];
const after=before.map((s,i)=>s.replace([app,config][i].oldText,[app,config][i].newText));
const contents=f=>Promise.all(draft.files.map(name=>fs.readFile(path.join(f.root,name),'utf8')));
async function setup(t,respond,approval='full'){
  const f=await fixture(t,respond,{approval});
  await fs.writeFile(path.join(f.root,config.path),before[1]);
  return f;
}
function batch(body,id,...patches){
  const [reply,...rest]=patches.map((patch,i)=>invoke(body,'edit',patch,id+'_'+i));
  for(const item of rest)reply.choices[0].message.tool_calls.push(...item.choices[0].message.tool_calls);
  return reply;
}
const results=b=>b.messages.filter(m=>m.role==='tool').slice(-2)
  .map(m=>({call:m.tool_call_id,...JSON.parse(m.content)}));

for (const attached of [true,false]) test('a second step can address an outstanding file without repeating the first · '+attached,async t=>{
  const f=await setup(t,(b,i)=>{
    if (!attached && i<2) return invoke(b,'read-lines',{path:draft.files[i]},'open_'+i);
    const step=i-(attached?0:2);
    const message=b.messages.at(-1).content;
    if (!step) {
      assert.match(message,/"path":"app.ts","lines":\["export const flag = 21;/);
      assert.match(message,/"path":"settings.txt","lines":\["limit=8"/);
      if (attached) assert.ok(message.indexOf(draft.text)>message.indexOf('reserve=8'));
      return invoke(b,'edit',app,'first_write');
    }
    if (step===1) {
      assert.ok(message.includes(JSON.stringify({applied:[app.path],unchanged:[config.path]})));
      assert.ok(message.includes(draft.text));
      return invoke(b,'edit',config,'second_write');
    }
    assert.ok(!message.includes('"unchanged":'));
    return answer(b,'Both changes applied.');
  });
  const request={...draft,editFromReads:!attached,files:attached?draft.files:[]};
  const preview=await f.api('prompt/context',f.request(request));
  assert.equal((await f.send(request)).at(-1).data.reason,'complete');
  const view=await f.view();
  assert.equal(view.messages[0].text,draft.text);
  assert.equal(view.messages[1].contextUsage.estimatedInput,preview.estimatedInput);
  assert.deepEqual(await contents(f),after);
});

test('preselection is context, not an instruction to edit a reference',async t=>{
  const f=await setup(t,(b,i)=>i?answer(b,'Kept the reference unchanged.'):invoke(b,'edit',config,'write'));
  const request={files:draft.files,text:'In settings.txt change limit to 13. Leave app.ts unchanged.'};
  assert.equal((await f.send(request)).at(-1).data.reason,'complete');
  assert.equal(f.requests.length,2);
  assert.deepEqual(await contents(f),[before[0],after[1]]);
});

test('text fallback can finish the rest of a multi-file change',async t=>{
  const f=await setup(t,(b,i)=>answer(b,i<2?fence({patches:[i?config:app]}):'Done.'));
  assert.equal((await f.send(draft)).at(-1).data.reason,'complete');
  assert.deepEqual(await contents(f),after);
});

for (const issue of ['unchanged','syntax_error'])test('a batch diagnostic requests a fresh complete proposal · '+issue,async t=>{
  const f=await setup(t,async(b,i)=>{
    if (!i) return batch(b,'bad',{...app,newText:issue==='unchanged'?app.oldText:'flag = ('},config);
    if (i>1) return answer(b,'Done.');
    assert.deepEqual(await contents(f),before);
    const feedback=results(b);
    assert.equal(feedback[0].error,issue);
    if (issue==='syntax_error') assert.equal(feedback[0].diagnostic.path,app.path);
    assert.equal(feedback[1].error,'batch_not_applied');
    return batch(b,'good',app,config);
  });
  assert.equal((await f.send(draft)).at(-1).data.reason,'complete');
  assert.deepEqual(await contents(f),after);
});

test('an unread second target requires its own read before the batch can be proposed again',async t=>{
  const f=await setup(t,async(b,i)=>{
    if (!i) return invoke(b,'read-lines',{path:app.path},'one');
    if (i===1) return batch(b,'early',app,config);
    if (i===2) {
      assert.deepEqual(await contents(f),before);
      assert.ok(results(b).every(r=>r.error==='read_required'));
      return invoke(b,'read-lines',{path:config.path},'two');
    }
    return i===3?batch(b,'new',app,config):answer(b,'Done.');
  });
  assert.equal((await f.send({text:draft.text,editFromReads:true})).at(-1).data.reason,'complete');
  assert.deepEqual(await contents(f),after);
});

test('a language and context provider can switch off the multi-file guide',async t=>{
  const f=await setup(t,b=>answer(b,'No operation.'));
  const sample=JSON.parse(await fs.readFile(new URL('../docs/examples/agent-excerpts.json',import.meta.url),'utf8'));
  const choice=await f.enable(sample);
  await f.send(draft);
  assert.doesNotMatch(f.requests[0].messages.at(-1).content,/"path":"app.ts","lines":/);
  await f.api('plugin',{action:'disable',...choice});
  await f.send(draft);
  assert.match(f.requests[1].messages.at(-1).content,/"path":"app.ts","lines":/);
});

for(const approval of ['auto','full','manual'])test('one invalid anchor rejects both edits before review · '+approval,async t=>{
  const f=await setup(t,async(b,i)=>{
    if(!i)return batch(b,'first',missing,config);
    if(i>1)return answer(b,'Done.');
    assert.deepEqual(await contents(f),before);
    assert.deepEqual((await f.view()).edits,[]);
    assert.deepEqual(b.tools.map(tool=>tool.function.name),['edit_file']);
    const feedback=results(b);
    assert.deepEqual(feedback.map(r=>[r.call,r.status,r.path,r.error]),[
      ['first_0','failed',app.path,'old_text_not_found'],['first_1','failed',config.path,'batch_not_applied']]);
    assert.equal(feedback[0].currentLines.text,before[0]);
    assert.equal(feedback[1].currentLines,undefined);
    return batch(b,'second',app,config);
  },approval);
  const manual=approval==='manual';
  assert.equal((await f.send(draft)).at(-1).data.reason,manual?'review':'complete');
  const status=manual?'pending':'applied';
  assert.deepEqual((await f.view()).edits.map(e=>e.status),[status,status]);
  assert.deepEqual(await contents(f),manual?before:after);
});

for(const kind of ['again','reorder','subset','redirect','repeat-id','stale'])test('batch retry keeps call scope and snapshots · '+kind,async t=>{
  const other='other.txt';
  const f=await setup(t,async(b,i)=>{
    if(!i)return batch(b,'initial',missing,config);
    if(i>1)return answer(b,'Stopped.');
    if(kind==='stale')await fs.writeFile(path.join(f.root,config.path),before[1]+'external\n');
    if(kind==='again')return batch(b,'retry',missing,config);
    if(kind==='reorder')return batch(b,'retry',config,app);
    if(kind==='subset')return batch(b,'retry',app);
    if(kind==='redirect')return batch(b,'retry',app,{...config,path:other});
    return batch(b,kind==='repeat-id'?'initial':'retry',app,config);
  });
  // The third file is editable in general, but was absent from the failed proposal.
  await fs.writeFile(path.join(f.root,other),before[1]);
  const last=(await f.send({...draft,files:[...draft.files,other]})).at(-1);
  if(kind==='again'||kind==='stale')assert.equal(last.data.reason,'blocked');
  else assert.equal(last.data.code,'provider_format');
  assert.equal(f.requests.length,2);
  assert.deepEqual((await f.view()).edits,[]);
  assert.deepEqual(await contents(f),kind==='stale'?[before[0],before[1]+'external\n']:before);
  assert.equal(await fs.readFile(path.join(f.root,other),'utf8'),before[1]);
});

for(const kind of ['complete','partial','revoked'])test('batch feedback uses authorized read results only · '+kind,async t=>{
  const f=await setup(t,async(b,i)=>{
    if(kind==='partial')assert.doesNotMatch(JSON.stringify(b),/reserve=8/);
    if(!i)return invoke(b,'read-lines',{path:app.path},'source');
    if(i===1)return invoke(b,'read-lines',{path:config.path,...(kind==='partial'?{end:1}:{})},'options');
    if(i===2)return batch(b,'first',missing,{...config,oldText:'8',newText:'13'});
    if(i>3)return answer(b,'Done.');
    assert.deepEqual(results(b).map(r=>[r.path,r.error,r.currentLines.text]),[
      [app.path,'old_text_not_found',before[0]],[config.path,'old_text_not_unique',before[1]]]);
    if(kind==='revoked')await f.api('permissions/rule',{plugin:workspaceToolSource,tool:'read-lines',decision:'deny'});
    return batch(b,'second',app,config);
  });
  const last=(await f.send({text:draft.text,editFromReads:true})).at(-1);
  if(kind==='complete')assert.equal(last.data.reason,'complete');
  else {
    assert.ok(last.event==='error'||last.data.reason==='blocked');
    assert.deepEqual((await f.view()).edits,[]);
    if(kind==='partial')assert.equal(f.requests.length,3);
  }
  assert.deepEqual(await contents(f),kind==='complete'?after:before);
});

test('a replacement patch provider owns conflicts until disabled',async t=>{
  const f=await setup(t,(b,i)=>i<2?batch(b,'first',missing,config):i===2?batch(b,'retry',app,config):answer(b,'Done.'));
  const choice=await f.enable({...examplePlugin,id:'reject-batch',tools:[],runtime:{patch:{code:'return {conflict:true};'}}});
  assert.equal((await f.send(draft)).at(-1).data.reason,'blocked');
  assert.equal(f.requests.length,1);
  assert.deepEqual(await contents(f),before);
  await f.api('plugin',{action:'disable',...choice});
  assert.equal((await f.send(draft)).at(-1).data.reason,'complete');
  assert.deepEqual(await contents(f),after);
});

test('a batch resumed after review keeps the confirmed file list across restart',async t=>{
  const f=await setup(t,(b,i)=>i===0?invoke(b,'edit',app,'first'):i===1?invoke(b,'edit',config,'second'):answer(b,'Done.'),'manual');
  let events=await f.send(draft);
  for(let i=0;i<2;i++){
    assert.equal(events.at(-1).data.reason,'review');
    const v=await f.view();
    await f.api('edit',{session:f.session,id:v.edits.find(e=>e.status==='pending').id,action:'apply'});
    await f.restart();
    events=await f.send({resumeMessage:v.agent.message});
  }
  assert.equal(events.at(-1).data.reason,'complete');
  assert.deepEqual(await contents(f),after);
  const next=f.requests[1].messages.at(-1).content;
  assert.ok(next.includes(JSON.stringify({applied:[app.path],unchanged:[config.path]})),next);
  assert.ok(next.includes(draft.text));
  assert.doesNotMatch(f.requests[2].messages.at(-1).content,/"unchanged":/);
});

for(const mode of ['retry','repeat','reference','no-write','last-step'])test('file claims need applied edits · '+mode,async t=>{
  const f=await setup(t,(b,i)=>{
    if(mode==='no-write')return answer(b,'已修改 `app.ts`。');
    if(!i)return invoke(b,'edit',app,'part');
    if(mode==='reference')return answer(b,'Updated app.ts using settings.txt as a reference. No edits to settings.txt.');
    if(mode==='retry'&&i>=2)return i===2?invoke(b,'edit',config,'rest'):answer(b,'Updated app.ts and settings.txt.');
    return answer(b,'Updated `app.ts` and `settings.txt`.');
  });
  if(mode==='last-step')await f.api('agent/control',{session:f.session,action:'configure',readOnly:false,steps:2});
  const events=await f.send(mode==='reference'?{...draft,text:'Update app.ts using settings.txt as a reference.'}:draft);
  const reason=['retry','reference'].includes(mode)?'complete':'editUnconfirmed';
  assert.equal(events.at(-1).data.reason,reason);
  assert.equal((await f.view()).control.run.status,reason);
  assert.deepEqual(await contents(f),mode==='no-write'?before:mode==='retry'?after:[after[0],before[1]]);
  assert.equal(f.requests.length,mode==='retry'?4:mode==='repeat'?3:2);
  if(mode==='retry'||mode==='repeat'){
    const reminder=f.requests[2].messages.at(-1).content;
    assert.match(reminder,/no matching applied edit/i);
    assert.match(reminder,/settings\.txt/);
  }
});

test('a replaced earlier target invalidates completion without reverting the outside edit',async t=>{
  const f=await setup(t,async(b,i)=>{
    if(!i)return batch(b,'both',app,config);
    await fs.writeFile(path.join(f.root,app.path),'external\n');
    return answer(b,'Finished.');
  });
  const events=await f.send(draft);
  assert.equal(events.at(-1).data.reason,'editChanged');
  assert.equal((await f.view()).control.run.status,'editChanged');
  assert.equal(f.requests.length,2);
  assert.deepEqual(await contents(f),['external\n',after[1]]);
});

test('a fourth explicitly mentioned file is still visible to multi-file progress tracking',async t=>{
  const names=['a.cfg','b.cfg','c.cfg','d.cfg'];
  const f=await setup(t,(b,i)=>{
    if(i<2)return invoke(b,'read-lines',{path:names[i]},'read'+i);
    if(i===2)return invoke(b,'edit',{path:names[0],oldText:'v=0',newText:'v=9'},'one');
    return answer(b,'Stopped.');
  });
  for(const name of names)await fs.writeFile(path.join(f.root,name),'v=0\n');
  await f.send({text:'Coordinate changes in '+names.join(', ')+'.',editFromReads:true});
  const message=f.requests[3].messages.at(-1).content;
  assert.ok(message.includes(JSON.stringify({applied:[names[0]],unchanged:names.slice(1)})),message);
});

test('a first response claiming a named edit needs evidence even without preselection',async t=>{
  const f=await setup(t,b=>answer(b,'I have updated settings.txt.'));
  const last=(await f.send({text:'Update the limit in settings.txt.',editFromReads:true})).at(-1);
  assert.equal(last.data.reason,'editUnconfirmed');
  assert.equal(f.requests.length,2);
  assert.deepEqual(await contents(f),before);
});

test('quoted code, prose and an unchanged reference do not establish write claims',async t=>{
  const {unconfirmedWrites}=await import('../dist/server/edit-evidence.js');
  const paths=new Set(draft.files),saved=new Map([[app.path,'version']]);
  for(const text of ['Updated app.ts, settings.txt is unchanged.', 'Changed app.ts and left settings.txt as-is.',
      'Updated app.ts, `settings.txt` was not modified.', 'Do not change settings.txt.',
      'Updated settings.txt.bak.', 'Example:\n```text\nUpdated settings.txt\n```',
      '已修改 app.ts，settings.txt 保持不变。','> Updated settings.txt', 'Updated app.ts.']){
    assert.deepEqual(unconfirmedWrites(text,paths,saved),[],text);
  }
  for(const text of ['已更新 app.ts、settings.txt。','Updated app.ts and settings.txt.','I edited settings.txt.'])
    assert.deepEqual(unconfirmedWrites(text,paths,saved),[config.path]);
});

test('continuing a manual read does not repeat the initial instruction as a new action',async t=>{
  const f=await setup(t,(b,i)=>i?answer(b,'Inspected.'):invoke(b,'read-lines',{path:app.path},'inspect'),'manual');
  const text='Inspect this project and report what you find.';
  assert.equal((await f.send({text,editFromReads:true})).at(-1).data.reason,'review');
  const v=await f.view();
  await f.api('plugin/call',{session:f.session,id:v.agent.resume.lastApproval,action:'once'});
  assert.equal((await f.send({resumeMessage:v.agent.message})).at(-1).data.reason,'complete');
  assert.equal(f.requests.length,2);
  assert.ok(JSON.stringify(f.requests[1].messages).includes(text));
  assert.ok(!JSON.stringify(f.requests[1].messages.at(-1)).includes(text));
});
