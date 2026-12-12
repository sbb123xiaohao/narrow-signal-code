import test from 'node:test';
import assert from 'node:assert/strict';
import {advertisedEfforts, effortOptions, selectedEffort} from '../dist/shared/reasoning.js';
import {reasoningEfforts} from '../dist/shared/contracts.js';
import {defaults, normalizeProvider} from '../dist/server/store.js';
import {generate} from '../dist/server/providers.js';

test('reasoning levels distinguish default, disabled, minimal, extra high and maximum',()=>{
  const choices=(model,kind='chatgpt')=>effortOptions({kind,model});
  assert.deepEqual(choices('gpt-5-mini'),['default','minimal','low','medium','high']);
  assert.deepEqual(choices('gpt-5.1'),['default','none','low','medium','high']);
  assert.deepEqual(choices('openai/gpt-5.4-mini-2026-03-17','compatible'),['default','none','low','medium','high','xhigh']);
  assert.deepEqual(choices('gpt-5.4-pro'),['default','medium','high','xhigh']);
  assert.deepEqual(choices('gpt-5.3-codex'),['default','low','medium','high','xhigh']);
  assert.deepEqual(choices('gpt-5.6-sol'),['default','none','low','medium','high','xhigh','max']);
  assert.deepEqual(choices('gpt-6.2-astra'),['default','low','medium','high','xhigh','max']);
  assert.deepEqual(choices('gpt-6.1-terra'),choices('gpt-5.6-sol'));
  assert.deepEqual(choices('claude-opus-4-6','anthropic'),['default','low','medium','high','max']);
  assert.deepEqual(choices('claude-opus-4-8','anthropic'),['default','low','medium','high','xhigh','max']);
  assert.deepEqual(choices('custom-model','compatible'),reasoningEfforts);
  assert.deepEqual(choices('@default','opencode'),['default']);
});

test('model discovery overrides name hints without accepting arbitrary settings',()=>{
  const supportedEfforts=advertisedEfforts({supported_reasoning_levels:[{effort:'max'},'low','low','custom',null]});
  assert.deepEqual(supportedEfforts,['low','max']);
  assert.deepEqual(advertisedEfforts({supported_reasoning_efforts:[]}),[]);
  assert.equal(advertisedEfforts({reasoning_efforts:['fake']}),undefined);
  const profile={...defaults.providers[0],model:'gpt-5',supportedEfforts,effort:'max'};
  assert.deepEqual(effortOptions(profile),['default','low','max']);
  assert.deepEqual(normalizeProvider(profile).supportedEfforts,supportedEfforts);
  assert.equal(selectedEffort({...profile,effort:'high'}),'default');
  for (const replace of [{effort:'high'},{effort:'invented'},{supportedEfforts:['max','<html>']},
      {supportedEfforts:'max'},{supportedEfforts:[]},{supportedEfforts:['max','max']},
      {kind:'anthropic',supportedEfforts:['none'],effort:'none'},{kind:'opencode'}]) {
    assert.throws(()=>normalizeProvider({...profile,...replace}),error=>error.code==='provider_effort');
  }
});

test('ChatGPT plan uses explicit reasoning on Responses and omits the field for model defaults',async t=>{
  const sent=[];
  t.mock.method(globalThis,'fetch',async(_url,init)=>{
    sent.push(JSON.parse(init.body).reasoning);
    return Response.json({status:'completed',output_text:'OK'});
  });
  const options=['fixture','',[{role:'user',text:'Test',parts:[]}],()=>{},AbortSignal.timeout(3000)];
  const p={kind:'chatgpt',id:'fixture',model:'test-model'};
  for(const effort of reasoningEfforts)await generate({...p,effort},...options);
  assert.deepEqual(sent,reasoningEfforts.map(effort=>effort==='default'?undefined:{effort}));
});
