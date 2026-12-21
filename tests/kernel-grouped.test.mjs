import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {answer,fixture,invoke} from './kernel-fixture.mjs';
import {examplePlugin} from '../dist/shared/plugins.js';

const flag={path:'app.ts',oldText:'flag = 21',newText:'flag = 34'};
const limit={path:'settings.txt',oldText:'limit=8',newText:'limit=13'};
const spare={path:limit.path,oldText:'spare=3',newText:'spare=5'};
const patches=[limit,flag,spare], conflict=[limit,flag,{...spare,oldText:'spare=4'}];
const draft={files:[flag.path,limit.path],text:'Change flag to 34, limit to 13 and spare to 5.'};
const before=['export const flag = 21;\n','limit=8\r\nspare=3 # private-line\r\n'];
const after=['export const flag = 34;\n','limit=13\r\nspare=5 # private-line\r\n'];
const contents=f=>Promise.all(draft.files.map(name=>fs.readFile(path.join(f.root,name),'utf8')));
async function setup(t,respond,approval='full'){
  const f=await fixture(t,respond,{approval});
  await fs.writeFile(path.join(f.root,limit.path),before[1]);
  return f;
}
const tool=(b,name)=>b.tools?.find(t=>t.function.name===name)?.function;
function reply(b,...items){
  const tool_calls=items.map(([name,args,id])=>{
    assert.ok(tool(b,name),name);
    return {id,type:'function',function:{name,arguments:JSON.stringify(args)}};
  });
  return {choices:[{message:{tool_calls},finish_reason:'tool_calls'}]};
}
const grouped=(b,patches,id)=>reply(b,['edit_files',{patches},id]);
const separate=(b,patches,id)=>reply(b,...patches.map((patch,i)=>['edit_file',patch,id+i]));
const receipts=b=>b.messages.filter(m=>m.role==='tool').map(m=>({call:m.tool_call_id,...JSON.parse(m.content)}));

test('edit_files uses the selected patch provider, then reports one result with each applied path once',async t=>{
  const f=await setup(t,(b,i)=>i<2?grouped(b,patches,'group'+i):answer(b,'Done.'),'auto');
  const choice=await f.enable({...examplePlugin,id:'reject-group',tools:[],runtime:{patch:{code:'return {conflict:true};'}}});
  assert.equal((await f.send(draft)).at(-1).data.reason,'blocked');
  assert.deepEqual(await contents(f),before);
  await f.api('plugin',{action:'disable',...choice});
  assert.equal((await f.send(draft)).at(-1).data.reason,'complete');
  const results=receipts(f.requests[2]);
  assert.deepEqual(results.map(r=>[r.call,r.status]),[['group1','done']]);
  assert.deepEqual(results[0].files.map(r=>[r.path,r.review]).sort(),draft.files.map(name=>[name,'applied']));
  assert.deepEqual((await f.view()).edits.map(e=>e.status),['applied','applied']);
  assert.deepEqual(await contents(f),after);
});

for(const send of [grouped,separate])test('retry preserves repeated paths and identifies the exact rejected hunk · '+send.name,async t=>{
  const f=await setup(t,async(b,i)=>{
    if(!i)return send(b,conflict,'bad');
    if(i!==1)return answer(b,'Done.');
    assert.deepEqual(await contents(f),before);
    assert.deepEqual((await f.view()).edits,[]);
    const results=receipts(b);
    if(send===grouped){
      assert.deepEqual(results.map(r=>[r.call,r.status,r.error]),[['bad','failed','batch_conflict']]);
    }else assert.deepEqual(results.map(r=>[r.call,r.status]),['bad0','bad1','bad2'].map(id=>[id,'failed']));
    const issues=send===grouped?results[0].issues:results;
    assert.deepEqual(issues.map(r=>[r.path,r.error]),[
      [limit.path,'batch_not_applied'],[flag.path,'batch_not_applied'],[spare.path,'old_text_not_found']]);
    return send(b,patches,'fixed');
  });
  assert.equal((await f.send(draft)).at(-1).data.reason,'complete');
  assert.equal(f.requests.length,3);
  assert.deepEqual(await contents(f),after);
});

test('edit_files retry cannot change the order of the original paths',async t=>{
  const f=await setup(t,(b,i)=>i?grouped(b,[limit,spare,flag],'retry'):grouped(b,conflict,'first'));
  assert.equal((await f.send(draft)).at(-1).data.code,'provider_format');
  assert.equal(f.requests.length,2);
  assert.deepEqual((await f.view()).edits,[]);
  assert.deepEqual(await contents(f),before);
});

test('a grouped edit mixed with a check is reissued before a separate verification',async t=>{
  const verify={program:'check',argv:[],verify:true};
  const f=await setup(t,async(b,i)=>{
    if(!i){
      const result=grouped(b,patches,'first');
      result.choices[0].message.tool_calls.push(...invoke(b,'run',verify,'check1').choices[0].message.tool_calls);
      return result;
    }
    if(i===1){
      assert.deepEqual(await contents(f),before);
      assert.deepEqual((await f.view()).pluginCalls,[]);
      assert.deepEqual(b.tools.map(t=>t.function.name),['edit_files']);
      assert.deepEqual(receipts(b).map(r=>r.error),['edit_before_verify','edit_before_verify']);
      return grouped(b,patches,'second');
    }
    if(i===2)return invoke(b,'run',verify,'check2');
    return answer(b,'Done.');
  });
  await f.enable({...examplePlugin,id:'group-check',tools:[],runtime:{sandbox:{description:'Check both files',
    code:"return {code:args.files['app.ts'].includes('34')&&args.files['settings.txt'].includes('13')?0:1};"}}});
  assert.equal((await f.send({...draft,restrictedCommands:true})).at(-1).data.reason,'complete');
  assert.deepEqual((await f.view()).agent.checks.map(r=>r.status),['passed']);
  assert.deepEqual(await contents(f),after);
});

test('a repeated no-op in a group is blocked after the single retry',async t=>{
  const f=await setup(t,(b,i)=>grouped(b,[limit,{...flag,newText:flag.oldText}],'same'+i));
  assert.equal((await f.send(draft)).at(-1).data.reason,'blocked');
  assert.equal(f.requests.length,2);
  assert.deepEqual(await contents(f),before);
  assert.deepEqual(receipts(f.requests[1])[0].issues.map(r=>r.error),['batch_not_applied','unchanged']);
});

test('a grouped result names files left unchanged by line ending normalization',async t=>{
  const noop={path:limit.path,oldText:'limit=8\r\n',newText:'limit=8\n'};
  const f=await setup(t,(b,i)=>i?answer(b,'Done.'):grouped(b,[flag,noop],'normalize'));
  assert.equal((await f.send(draft)).at(-1).data.reason,'complete');
  assert.deepEqual(await contents(f),[after[0],before[1]]);
  assert.deepEqual(receipts(f.requests[1])[0].files.map(r=>[r.path,r.review]),[
    [flag.path,'applied'],[limit.path,'unchanged']]);
});

test('a Responses group has one call and one matching output even for multiple targets',async t=>{
  const f=await fixture(t,(b,i)=>{
    if(!i) return invoke(b,'edit',flag,'first');
    if(i===1) {
      assert.ok(b.tools.some(t=>t.name==='edit_files'));
      return {status:'completed',output:[{type:'function_call',call_id:'group',name:'edit_files',arguments:JSON.stringify({patches:[limit,spare]})}]};
    }
    const replies=b.input.filter(item=>item.type==='function_call_output'&&item.call_id==='group');
    assert.equal(replies.length,1);
    assert.deepEqual(JSON.parse(replies[0].output).files,[{path:limit.path,review:'applied'}]);
    return answer(b,'Done.');
  },{protocol:'responses'});
  await fs.writeFile(path.join(f.root,limit.path),before[1]);
  assert.equal((await f.send(draft)).at(-1).data.reason,'complete');
  assert.deepEqual(await contents(f),after);
});

test('one native call accepts twelve independent replacements and rejects thirteen',async t=>{
  const entries=Array.from({length:13},(_,i)=>({path:limit.path,oldText:'key'+i+'=off',newText:'key'+i+'=on'}));
  const f=await setup(t,(b,i)=>i<2?grouped(b,entries.slice(i),'batch'+i):answer(b,'Done.'));
  const settings=path.join(f.root,limit.path);
  const original=entries.map(e=>e.oldText).join('\n');
  await fs.writeFile(settings,original);
  const request={files:draft.files,text:'Enable settings keys 1 through 12.'};
  assert.equal((await f.send(request)).at(-1).data.code,'provider_format');
  assert.equal(await fs.readFile(settings,'utf8'),original);
  assert.equal((await f.send(request)).at(-1).data.reason,'complete');
  assert.equal(await fs.readFile(settings,'utf8'),entries.map((e,i)=>i?e.newText:e.oldText).join('\n'));
  assert.equal((await f.view()).edits.length,1);
});

for(const [kind,args] of [
  ['one',{patches:[flag]}],
  ['extra field',{patches,force:true}],['extra patch field',{patches:[limit,{...flag,force:true}]}],
  ['unselected',{patches:[limit,{...flag,path:'other.ts'}]}],
  ['outside',{patches:[limit,{...flag,path:'../other.ts'}]}],
  ['mixed',{patches:[limit,spare]}],
])test('invalid edit_files requests leave every file intact · '+kind,async t=>{
  const f=await setup(t,b=>reply(b,['edit_files',args,'group'],...(kind==='mixed'?[['edit_file',flag,'single']]:[])));
  const other=path.join(kind==='outside'?f.dir:f.root,'other.ts');
  await fs.writeFile(other,before[0]);
  assert.equal((await f.send(draft)).at(-1).data.code,'provider_format');
  assert.deepEqual((await f.view()).edits,[]);
  assert.deepEqual(await contents(f),before);
  assert.equal(await fs.readFile(other,'utf8'),before[0]);
});

for(const hidden of [true,false])test('edit_files enforces every observed range · hidden hunk '+hidden,async t=>{
  const f=await setup(t,(b,i)=>{
    assert.doesNotMatch(JSON.stringify(b),/private-line/);
    if(!i)return invoke(b,'read-lines',{path:limit.path,end:1},'read');
    if(i===1)return grouped(b,hidden?patches:[limit,flag],'write');
    return answer(b,'Done.');
  });
  const result=await f.send({files:[flag.path],editFromReads:true,text:'Update the flag and settings.'});
  assert.equal(result.at(-1).data.reason,hidden?'blocked':'complete');
  assert.equal((await f.view()).edits.length,hidden?0:2);
  assert.deepEqual(await contents(f),hidden?before:[after[0],before[1].replace('limit=8','limit=13')]);
});

test('manual edit_files approval reviews a single combined change per file',async t=>{
  const f=await setup(t,b=>grouped(b,patches,'manual'),'manual');
  assert.equal((await f.send(draft)).at(-1).data.reason,'review');
  assert.deepEqual(await contents(f),before);
  const {edits}=await f.view();
  assert.deepEqual(edits.map(e=>[e.path,e.status]).sort(),draft.files.map(name=>[name,'pending']));
  for(const edit of edits)await f.api('edit',{session:f.session,id:edit.id,action:'apply'});
  assert.deepEqual(await contents(f),after);
});

test('edit_files follows per-turn scope and read-only changes',async t=>{
  const f=await setup(t,b=>answer(b,'No edits.'));
  const visible=async(request,expected)=>{
    const n=f.requests.length;
    await f.send(request);
    assert.equal(Boolean(tool(f.requests[n],'edit_files')),expected);
  };
  await visible({files:[flag.path],editFromReads:false},false);
  await visible({editFromReads:true},true);
  await visible({editFromReads:false},false);
  const lock=readOnly=>f.api('agent/control',{session:f.session,action:'configure',readOnly});
  await lock(true);
  await visible({...draft,editFromReads:true},false);
  await lock(false);
  await visible(draft,true);
  const {minItems,maxItems}=tool(f.requests.at(-1),'edit_files').parameters.properties.patches;
  assert.deepEqual([minItems,maxItems],[2,12]);
});

for(const send of [grouped,separate])for(const scenario of ['stale','read-stale','read-current','alias','retry-alias','ambiguous','switch'])
test('retry after a mixed verification preserves the actual preselected versions and paths · '+send.name+' · '+scenario,async t=>{
  const verify={program:'check',argv:[],verify:true};
  const external=before[0]+'// kept by another editor\n';
  const stale=scenario.endsWith('stale'),read=scenario.startsWith('read-');
  const alias={...flag,path:'workspace/'+flag.path};
  const f=await setup(t,async(b,i)=>{
    if(read && !i)return invoke(b,'read-lines',{path:flag.path},'initial');
    const step=read?i-1:i;
    if(!step){
      if(stale)await fs.writeFile(path.join(f.root,flag.path),external);
      const first=send(b,[limit,scenario==='alias'?alias:flag],'proposal');
      first.choices[0].message.tool_calls.push(...invoke(b,'run',verify,'check1').choices[0].message.tool_calls);
      return first;
    }
    if(step===1){
      if(scenario==='ambiguous'){
        await fs.mkdir(path.join(f.root,'workspace'));
        await fs.writeFile(path.join(f.root,alias.path),before[0]);
      }
      const second=['retry-alias','ambiguous'].includes(scenario)?alias:flag;
      return send(b,scenario==='switch'?[flag,limit]:[limit,second],'retry');
    }
    if(step===2)return invoke(b,'run',verify,'check2');
    return answer(b,'Done.');
  });
  await f.enable({...examplePlugin,id:'retry-check',tools:[],runtime:{sandbox:{description:'Check both files',code:'return {code:0};'}}});
  const files=read?[limit.path]:draft.files;
  const end=(await f.send({...draft,files,editFromReads:read,restrictedCommands:true})).at(-1);
  const success=['alias','retry-alias','read-current'].includes(scenario);
  assert.equal(end.data.code??end.data.reason,stale?'file_changed':success?'complete':'provider_format');
  const view=await f.view();
  if (success) {
    assert.equal(view.agent.checks[0].status,'passed');
    assert.deepEqual(await contents(f),[after[0],before[1].replace('8','13')]);
  } else {
    assert.equal(f.requests.length,stale&&!read?1:2);
    assert.deepEqual(view.edits,[]);
    assert.deepEqual(view.pluginCalls.map(row=>row.tool),read?['read-lines']:[]);
    assert.deepEqual(await contents(f),[stale?external:before[0],before[1]]);
  }
});
