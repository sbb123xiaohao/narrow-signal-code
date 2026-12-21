import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {answer,fixture,invoke} from './kernel-fixture.mjs';
import {exampleChange} from '../dist/server/edit-feedback.js';

const original='export function price(count:number) {\n  return count * 2;\n}\n';
const corrected=original.replace('2','3');
const code=text=>'Possible implementation:\n```ts\n'+text+'```';
const patch={path:'app.ts',oldText:'  return count * 2;',newText:'  return count * 3;'};
const sandbox={format:'nuvora-plugin-v2',id:'check-bill',name:'Invoice check',version:'1.0.0',
  description:'Exercise the verification loop.',modes:['build'],tools:[],
  runtime:{sandbox:{description:'Check result',code:"return {code:args.files['app.ts'].includes('* 3;')?0:1};"}}};

test('an example in prose is a hint only for a unique one-line change in visible source',()=>{
  const file=new Map([['app.ts',original]]);
  assert.deepEqual(exampleChange(code(corrected),file),patch);
  assert.deepEqual(exampleChange(code(corrected.replaceAll('\n','\r\n')),file),patch);
  const observed=new Map([['app.ts',{fragments:original.trimEnd().split('\n').map((text,i)=>({line:i+1,column:1,text}))}]]);
  assert.deepEqual(exampleChange(code(corrected),new Map(),observed),patch);
  observed.get('app.ts').fragments.splice(1,1);
  assert.equal(exampleChange(code(corrected),new Map(),observed),undefined);
  for(const bad of [code(original),corrected,code(corrected)+code(corrected),code(corrected.replace('price','cost')),
    code(corrected.replace('  return','  discount();\n  return')),code('hello\n'),code(corrected.replace('3','x'.repeat(2000)))]){
    assert.equal(exampleChange(bad,file),undefined);
  }
  for(const other of [new Map([...file,['two.ts',original]]),new Map([['app.ts',original+original]]),
    new Map([['app.ts',original+'\n  return count * 2;\n']])]){
    assert.equal(exampleChange(code(corrected),other),undefined);
  }
});

test('an unchanged example can point to one visible arithmetic line but never invents a correction',()=>{
  const example=original.replace('count * 2','count - 1');
  const file=new Map([['bill.ts',example]]);
  assert.deepEqual(exampleChange(code(example),file),{path:'bill.ts',oldText:'  return count - 1;'});
  const ambiguous=example.replace('  return','  count = count + 1;\n  return');
  assert.equal(exampleChange(code(ambiguous),new Map([['bill.ts',ambiguous]])),undefined);
  assert.equal(exampleChange(code(example),new Map([...file,['other.ts',example]])),undefined);
  assert.equal(exampleChange(code(example),new Map(),new Map([['bill.ts',{fragments:[
    {line:1,column:1,text:example.split('\n')[0]},{line:3,column:1,text:'}'}]}]])),undefined);
});

test('a failed test and a code example do not create a missing file on the user’s behalf',async t=>{
  const f=await fixture(t,(b,i)=>{
    if(!i){
      const response=invoke(b,'run',{program:'invoice',argv:[],verify:true},'initial');
      response.choices[0].message.content=code(corrected);
      return response;
    }
    if(i===1)assert.match(b.messages.at(-1).content,/missing file, call create_file/);
    return answer(b,'No action.');
  });
  await fs.writeFile(path.join(f.root,'app.ts'),original);
  await f.enable(sandbox);
  const result=await f.send({text:'Create a missing pricing.ts module.',editFromReads:true,restrictedCommands:true});
  assert.equal(result.at(-1).data.reason,'blocked');
  assert.equal((await f.view()).edits.length,0);
  await assert.rejects(fs.stat(path.join(f.root,'pricing.ts')),{code:'ENOENT'});
});

test('a failed verification with a code sample can recover within the default step budget',async t=>{
  const f=await fixture(t,async(b,i)=>{
    if(!i)return invoke(b,'read-lines',{path:'app.ts'},'source');
    if(i===1){
      const response=invoke(b,'run',{program:'invoice',argv:[],verify:true},'first');
      response.choices[0].message.content=code(corrected);
      return response;
    }
    if(i===2){
      assert.equal((await f.view()).edits.length,0);
      assert.ok(b.messages.at(-1).content.includes(JSON.stringify(patch)));
      return {choices:[{message:{tool_calls:[{type:'function',id:'fix',
        function:{name:'edit_file',arguments:JSON.stringify(patch)}}]},finish_reason:'tool_calls'}]};
    }
    if(i===3)return invoke(b,'run',{program:'invoice',argv:[],verify:true},'retest');
    return answer(b,'Fixed and verified.');
  });
  await fs.writeFile(path.join(f.root,'app.ts'),original);
  await f.enable(sandbox);
  const last=(await f.send({text:'Repair the calculation.',editFromReads:true,restrictedCommands:true})).at(-1);
  assert.equal(last.data.reason,'complete');
  const v=await f.view();
  assert.equal(f.requests.length,5);
  assert.deepEqual(v.agent.checks.map(c=>[c.status,c.outdated]),[['failed',true],['passed',false]]);
  assert.equal(await fs.readFile(path.join(f.root,'app.ts'),'utf8'),corrected);
});

test('rereading a selected target preserves multiple named inputs and never grants access to them',async t=>{
  const text='Use settings.json for the flag, keep the other options intact. See example.txt for an example.';
  const f=await fixture(t,(b,i)=>{
    if(!i)return invoke(b,'read-lines',{path:'app.ts'},'again');
    if(i===1){
      const follow=b.messages.at(-1).content;
      assert.match(follow,/settings\.json/);
      assert.match(follow,/example\.txt/);
      assert.ok(follow.includes(text));
      assert.doesNotMatch(JSON.stringify(b),/not-yet-read/);
      return invoke(b,'read-lines',{path:'settings.json'},'settings');
    }
    assert.match(JSON.stringify(b),/not-yet-read/);
    return {choices:[{message:{tool_calls:[{type:'function',id:'wrong',
      function:{name:'edit_file',arguments:JSON.stringify({path:'settings.json',oldText:'34',newText:'5'})}}]},finish_reason:'tool_calls'}]};
  });
  await fs.writeFile(path.join(f.root,'settings.json'),'{"not-yet-read":34}');
  await fs.writeFile(path.join(f.root,'example.txt'),'sample');
  const last=(await f.send({text,files:['app.ts'],editFromReads:false})).at(-1);
  assert.equal(last.data.code,'provider_format');
  assert.equal((await f.view()).edits.length,0);
});

for(const selected of [true,false]) test('after a literal search misses, keep the named file and request in focus · selected '+selected,async t=>{
  const text='Repair the fee in app.ts. Leave the tax alone.';
  const f=await fixture(t,(b,i)=>{
    if(!i)return invoke(b,'search-text',{pattern:'app.ts',query:'fee problem'},'lookup');
    if(i===1){
      const next=b.messages.at(-1).content;
      assert.ok(next.includes(text));
      assert.ok(next.includes('app.ts'));
      if(!selected){
        assert.match(next,/read-lines/);
        assert.doesNotMatch(JSON.stringify(b),/return count/);
        return invoke(b,'read-lines',{path:'app.ts'},'read-source');
      }
      assert.match(next,/small as possible/);
    }
    return answer(b,'No change requested from the host.');
  });
  await fs.writeFile(path.join(f.root,'app.ts'),original);
  await f.send({text,files:selected?['app.ts']:[],editFromReads:!selected});
  assert.equal(f.requests.length,selected?2:3);
  assert.equal((await f.view()).edits.length,0);
});

for(const kind of ['attached','observed','decline','partial','stale','no-tests','limited','custom-patch']) {
  test('failed check plus an example requires a fresh authorized patch · '+kind,async t=>{
    const file=kind==='attached';
    const f=await fixture(t,async(b,i)=>{
      const step=i+(file?1:0);
      if(step===0)return invoke(b,'read-lines',{path:'app.ts',...(kind==='partial'?{end:2}:{})},'source');
      if(step===1 && kind!=='no-tests')return invoke(b,'run',{program:'invoice',argv:[],verify:true},'first');
      if(step<=2)return answer(b,code(corrected));
      if(step===3){
        assert.equal(await fs.readFile(path.join(f.root,'app.ts'),'utf8'),original);
        const instruction=b.messages.at(-1).content;
        if(kind==='partial'||kind==='custom-patch'){
          assert.doesNotMatch(instruction,/exact arguments below/);
          return answer(b,'No more actions.');
        }
        assert.ok(instruction.includes(JSON.stringify(patch)));
        if(kind==='decline')return answer(b,'No write was requested.');
        if(kind==='stale')await fs.writeFile(path.join(f.root,'app.ts'),original+'// external');
        return {choices:[{message:{tool_calls:[{type:'function',id:'apply',
          function:{name:'edit_file',arguments:JSON.stringify(patch)}}]},finish_reason:'tool_calls'}]};
      }
      if(step===4)return invoke(b,'run',{program:'invoice',argv:[],verify:true},'second');
      return answer(b,'Checked.');
    });
    await fs.writeFile(path.join(f.root,'app.ts'),original);
    await f.enable(sandbox);
    if(kind==='custom-patch')await f.enable({...sandbox,id:'external',runtime:{patch:{code:'return {conflict:true};'}}});
    if(kind==='limited')await f.api('agent/control',{session:f.session,action:'configure',readOnly:false,steps:4});
    const last=(await f.send({text:'Fix price in app.ts and verify.',editFromReads:!file,
      files:file?['app.ts']:[],restrictedCommands:kind!=='no-tests'})).at(-1);
    const success=file||kind==='observed';
    assert.equal(last.data.reason,success||kind==='no-tests'?'complete':kind==='limited'?'stepBudget':'blocked');
    assert.equal(f.requests.length,success?(file?5:6):kind==='no-tests'?2:kind==='limited'?3:4);
    assert.equal(await fs.readFile(path.join(f.root,'app.ts'),'utf8'),success?corrected:original+(kind==='stale'?'// external':''));
    const v=await f.view();
    assert.equal(v.edits.length,success?1:0);
    if(success)assert.deepEqual(v.agent.checks.map(c=>[c.status,c.outdated]),[['failed',true],['passed',false]]);
  });
}
