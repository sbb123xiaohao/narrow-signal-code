import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {answer,fixture,invoke} from './kernel-fixture.mjs';
import {workspaceToolSource} from '../dist/shared/plugins.js';

const valid=['read-lines',{path:'app.ts'}];
const missing=['read-lines',{path:'old.txt'}];
const position=['navigate-code',{path:'app.ts',line:80,column:1,action:'definition'}];
function batch(body,...calls) {
  return {status:'completed',output:calls.flatMap(([name,args],i)=>invoke(body,name,args,'read_'+i).output)};
}

test('Responses keeps successful sibling evidence while correcting a missing path',async t=>{
  const f=await fixture(t,(b,i)=>{
    if (!i) return batch(b,valid,missing);
    if (i===1) {
      const results=b.input.filter(item=>item.type==='function_call_output');
      assert.deepEqual(results.map(r=>[r.call_id,JSON.parse(r.output).status]),[['read_0','done'],['read_1','failed']]);
      assert.match(results[0].output,/flag = 21/);
      assert.match(results[1].output,/file_missing/);
      return invoke(b,'read-lines',{path:'limit.txt'},'corrected');
    }
    if (i===2) return invoke(b,'edit',{path:'app.ts',oldText:'flag = 21',newText:'flag = 34'},'write');
    return answer(b,'Updated.');
  },{protocol:'responses',approval:'auto'});
  await fs.writeFile(path.join(f.root,'limit.txt'),'limit=34\n');
  const events=await f.send({text:'Set the flag in app.ts from limit.txt.',editFromReads:true});
  assert.equal(events.at(-1).data.reason,'complete');
  const view=await f.view();
  assert.deepEqual(view.pluginCalls.map(c=>c.status),['done','failed','done']);
  assert.deepEqual(view.edits.map(e=>[e.path,e.status]),[['app.ts','applied']]);
  assert.equal(await fs.readFile(path.join(f.root,'app.ts'),'utf8'),'export const flag = 34;\n');
});

for (const first of [valid,missing])test('navigation advice follows the actual failed calls · '+first[1].path,async t=>{
  const f=await fixture(t,(b,i)=>{
    if (!i) return batch(b,first,position);
    if (i===1) {
      const prompt=JSON.stringify(b.input.at(-1));
      assert.match(prompt,/Navigation failed/);
      assert.equal(prompt.includes('find-files'),first===missing);
      return invoke(b,'read-lines',{path:'app.ts'},'retry');
    }
    return answer(b,'Found it.');
  },{protocol:'responses'});
  assert.equal((await f.send()).at(-1).data.reason,'complete');
  assert.equal(f.requests.length,3);
});

for (const kind of ['repeat','decline','denied','manual','plugin','budget'])test('parallel recovery is bounded to authorized host reads · '+kind,async t=>{
  const sibling=kind==='denied'?['list-symbols',{path:'app.ts'}]:kind==='plugin'?['peek',{path:'app.ts'}]:valid;
  const f=await fixture(t,(b,i)=>{
    if (!i) return batch(b,missing,sibling);
    return kind==='repeat' ? invoke(b,'read-lines',{path:'still-missing.txt'},'retry') : answer(b,'Unable to read.');
  },{protocol:'responses',approval:kind==='manual'?'manual':'full'});
  if (kind==='denied') await f.api('permissions/rule',{plugin:workspaceToolSource,tool:'list-symbols',decision:'deny'});
  if (kind==='budget') await f.api('agent/control',{session:f.session,action:'configure',readOnly:false,steps:1});
  if (kind==='plugin') await f.enable({format:'nuvora-plugin-v2',id:'reader-alias',name:'Reader',version:'1.0.0',
    description:'Expose a project reader.',modes:['build'],tools:[{id:'peek',files:'workspace',workspace:'read-lines'}]});
  const end=(await f.send({pluginIds:kind==='plugin'?['reader-alias']:[]})).at(-1);
  assert.equal(end.data.reason,kind==='manual'?'review':'blocked');
  assert.equal(f.requests.length,['repeat','decline'].includes(kind)?2:1);
  const view=await f.view();
  assert.equal(view.edits.length,0);
  if (kind==='denied') assert.equal(view.pluginCalls[1].status,'rejected');
  if (kind==='plugin') assert.equal(view.pluginCalls[1].status,'done');
});
