import assert from 'node:assert/strict';
import test from 'node:test';
import { readComponents, supportsWidget } from '../dist/shared/component-customization.js';
import { previewReply } from '../dist/shared/reply-progress.js';
import { generate } from '../dist/server/providers.js';
import { defaults } from '../dist/server/store.js';

const fence = String.fromCharCode(96).repeat(3);
test('stream previews suppress only a trailing tool envelope and keep literal examples', () => {
  const hidden = fence + 'nuvora\n{"tasks":["draft"]}';
  const complete = hidden + '\n' + fence;
  for (const suffix of [hidden, hidden.toUpperCase(), complete, complete + '\n', complete+'\n'+complete, complete+'\n'+hidden]) {
    assert.equal(previewReply('hello\n'+suffix),'hello');
  }
  assert.equal(previewReply('hello\n'+complete+'\nworld'), 'hello\n'+complete+'\nworld');
  assert.equal(previewReply('~~~md\n'+complete+'\n~~~'), '~~~md\n'+complete+'\n~~~');
  assert.equal(previewReply('hello\n~~~nuvora\n{'), 'hello');
  assert.equal(previewReply('hello\n'+fence+'typescript\nconst x = 1;'), 'hello\n'+fence+'typescript\nconst x = 1;');
});

test('waiting phrases replace only the waiting label, not controls or activity', () => {
  const component = {generation:{phrases:['One','Two'],style:{radius:12}}};
  assert.deepEqual(readComponents(component),component);
  assert.equal(supportsWidget('generation'),false);
  for (const phrases of [null,'text',[],[4],['  '],['A\nB'],['A\u202eB'],['x'.repeat(49)],Array(17).fill('a')]) {
    assert.throws(() => readComponents({generation:{phrases}}),{code:'plugin_manifest'});
  }
  assert.throws(() => readComponents({generation:{widget:{html:'<b>test</b>'}}}),{code:'plugin_manifest'});
  assert.throws(() => readComponents({brand:{phrases:['A']}}),{code:'plugin_manifest'});
});

const frames = events => new Response(events.map(value => 'data: '+JSON.stringify(value)+'\n\n').join(''), {
  headers: {'Content-Type':'text/event-stream'},
});
function invoke(provider, append, progress) {
  return generate({...defaults.providers[0], base:'http://127.0.0.1:11434/v1', kind:'compatible', model:'fixture', ...provider},
    'fixture','',[{role:'user',text:'hello',parts:[]}],append,AbortSignal.timeout(5000),undefined,'',undefined,2,[],progress);
}

test('a dropped connection after reasoning is never automatically replayed and no reasoning is exposed', async t => {
  let count = 0, events;
  t.mock.method(globalThis,'fetch', async () => { count++; return frames(events); });
  for (const [provider, event] of [
    [{}, {choices:[{delta:{reasoning_content:'private'}}]}],
    [{}, {choices:[{delta:{reasoning:'private'}}]}],
    [{kind:'anthropic'}, {type:'content_block_delta', delta:{type:'thinking_delta',thinking:'private',text:'private'}}],
    [{kind:'anthropic'}, {type:'content_block_start',content_block:{type:'redacted_thinking',data:'private'}}],
    [{base:'http://127.0.0.1:11434/v1/responses'}, {type:'response.output_item.added',item:{type:'reasoning'}}],
    [{base:'http://127.0.0.1:11434/v1/responses'}, {type:'response.reasoning_summary_text.delta',delta:'private'}],
  ]) {
    events = [event,event];
    const before=count, output=[], activity=[];
    await assert.rejects(invoke(provider, word=>output.push(word), phase=>activity.push(phase)),{code:'provider_stream'});
    assert.equal(count-before,1);
    assert.deepEqual(output,[]);
    assert.deepEqual(activity,['thinking']);
  }
});

test('an outage before generation still retries, then emits only the visible answer', async t => {
  let count = 0;
  const output=[], activity=[];
  t.mock.method(globalThis,'fetch', async () => ++count === 1 ? Response.json({}, {status:503}) : frames([
    {choices:[{delta:{reasoning_content:'private'}}]},
    {choices:[{delta:{content:'OK'},finish_reason:'stop'}]},
  ]));
  const result=await invoke({}, word=>output.push(word), phase=>activity.push(phase));
  assert.equal(count,2);
  assert.equal(result.text,'OK');
  assert.deepEqual(output,['OK']);
  assert.deepEqual(activity.slice(0,2),['retrying','thinking']);
  assert.equal(activity.some(item => item !== 'thinking' && item !== 'retrying'),false);
});
