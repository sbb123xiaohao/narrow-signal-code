import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startServer } from '../dist/server/http.js';
import { knownPreferences, paintAfter } from './browser-preferences.mjs';
import { chooseSavedModel } from './composer-model-helpers.mjs';

// Both accounts share a compatible endpoint, display name and initial model ID.
// The catalog request and the next chat must both use the chosen account.
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'signal-composer-providers-'));
const catalogs = [], chats = [], errors = [];
const model = http.createServer(async (req, res) => {
  const auth = req.headers.authorization;
  if (req.method === 'GET' && req.url === '/v1/models') {
    catalogs.push(auth);
    res.writeHead(200, {'Content-Type':'application/json'});
    return res.end(JSON.stringify({data:[
      {id:'shared-model'}, {id:'discovered-model',supported_reasoning_levels:['high','xhigh']},
    ]}));
  }
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') return res.writeHead(404).end();
  let text = '';
  for await (const part of req) text += part;
  const body = JSON.parse(text);
  chats.push({auth, model:body.model, effort:body.reasoning_effort, text:body.messages.at(-1).content});
  res.writeHead(200, {'Content-Type':'text/event-stream'});
  res.end('data: ' + JSON.stringify({choices:[{delta:{content:'Local reply ' + chats.length}}]}) +
    '\n\ndata: {"choices":[{"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
});

let service, browser;
try {
  await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
  service = await startServer({dir});
  const api = async (route, data) => {
    const response = await fetch(service.address + '/api/' + route, {
      method: data ? 'POST' : 'GET',
      headers:{'X-Nuvora-Client':'workspace','X-Nuvora-Core':'daily','Content-Type':'application/json'},
      body:JSON.stringify(data),
    });
    assert.ok(response.ok, route);
    return response.json();
  };
  const common = {kind:'compatible', name:'Shared service', base:'http://127.0.0.1:' + model.address().port + '/v1',
    model:'shared-model', env:'', context:32768, inputRate:0, outputRate:0};
  const first = {...common, id:'fixture-a', effort:'low', supportedEfforts:['low']};
  const second = {...common, id:'fixture-b', effort:'medium', supportedEfforts:['medium']};
  await api('settings', {provider:first, active:first.id, key:'test-a'});
  const before = await api('settings', {provider:second, key:'test-b'});
  const executablePath = process.env.NUVORA_CHROMIUM;
  browser = await chromium.launch(executablePath ? {executablePath} : {channel:'chrome'});
  const page = await browser.newPage({reducedMotion:'reduce'});
  await knownPreferences(page);
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => errors.push(error.message));
  const trigger = page.locator('.model-select');
  const menu = page.locator('.composer-model-menu:popover-open');
  const draft = page.locator('#prompt');
  const effort = page.locator('.composer-effort select');
  const waitForModel = id => page.waitForFunction(id =>
    document.querySelector('.model-select:enabled')?.value === id, id);
  async function save(action) {
    const [response] = await Promise.all([page.waitForResponse('**/api/settings'), action()]);
    await paintAfter(page, response);
    const settings = await response.json();
    await waitForModel(settings.active);
    return settings;
  }
  async function send(expected) {
    const number = chats.length + 1;
    await page.locator('.send-button').click();
    await page.locator('.message.assistant:not(.live-message)').getByText('Local reply ' + number, {exact:true}).waitFor();
    assert.equal(chats.length, number);
    assert.deepEqual(chats.at(-1), expected);
  }

  await page.goto(service.address + '/daily');
  await waitForModel(first.id);
  const message = 'Keep my draft while I choose a model.';
  await draft.fill(message);
  await trigger.click();
  const source = id => menu.locator('.composer-model-source[data-provider-id="' + id + '"]');
  await source(first.id).waitFor();
  await source(second.id).waitFor();
  assert.notEqual(await source(first.id).innerText(), await source(second.id).innerText());
  assert.deepEqual(catalogs, []);
  await source(second.id).click();
  const option = menu.locator('.composer-model-option[data-model="discovered-model"]');
  await option.waitFor();
  assert.deepEqual(catalogs, ['Bearer test-b']);
  assert.equal((await api('bootstrap')).settings.active, first.id);
  const selected = await save(() => option.click());
  const added = selected.providers.find(p => p.id === selected.active);
  assert.equal(added.model, 'discovered-model');
  assert.equal(added.hasKey, true);
  assert.equal(selected.providers.length, before.providers.length + 1);
  assert.deepEqual(selected.providers.filter(p => p.id !== added.id), before.providers);
  assert.deepEqual(await effort.locator('option').evaluateAll(rows => rows.map(row => row.value)),
    ['default','high','xhigh']);
  await save(() => effort.selectOption('xhigh'));
  assert.equal(await draft.inputValue(), message);
  const request = {auth:'Bearer test-b', model:added.model, effort:'xhigh', text:message};
  await send(request);

  await page.reload();
  await waitForModel(added.id);
  assert.equal(await effort.inputValue(), 'xhigh');
  await save(() => chooseSavedModel(page, first.id));
  await draft.fill('Message from the first account.');
  await send({auth:'Bearer test-a', model:first.model, effort:first.effort, text:'Message from the first account.'});
  const restored = await save(() => chooseSavedModel(page, added.id));
  assert.equal(restored.active, added.id);
  assert.equal(restored.providers.length, selected.providers.length);
  assert.deepEqual(restored.providers.filter(p => p.id !== added.id), before.providers);
  await draft.fill('Back to the saved model.');
  await send({...request, text:'Back to the saved model.'});
  assert.deepEqual(catalogs, ['Bearer test-b']);
  // A private deployment may be a prefix of a different, listed model.
  await draft.fill('Choose the exact deployment.');
  await trigger.click();
  await source(second.id).click();
  await option.waitFor();
  const filter=menu.locator('.composer-model-search');
  await filter.fill('discovered-model');
  assert.equal(await menu.locator('.composer-model-manual').count(),0);
  await filter.fill('discovered');
  await filter.press('Enter');
  await option.waitFor();
  assert.equal((await api('bootstrap')).settings.active,added.id);
  const prefix=await save(()=>menu.locator('.composer-model-manual').click());
  assert.equal(prefix.providers.find(p=>p.id===prefix.active).model,'discovered');
  await send({auth:'Bearer test-b',model:'discovered',effort:undefined,text:'Choose the exact deployment.'});

  // A compatible endpoint may accept a deployment ID without a discovery API.
  await page.route('**/api/models',route=>route.fulfill({status:502,json:{code:'provider_format'}}));
  await draft.fill('An unlisted deployment.');
  await trigger.click();
  assert.equal(await menu.locator('.composer-model-source').count(),2);
  await source(second.id).click();
  await menu.getByRole('alert').waitFor();
  const search=menu.locator('.composer-model-search');
  await search.fill('private-deployment');
  await search.press('ArrowDown');
  assert.ok(await menu.locator('.composer-model-manual').evaluate(button=>button===document.activeElement));
  await search.press('Enter');
  assert.ok(await menu.locator('.composer-model-manual').evaluate(button=>button===document.activeElement));
  assert.equal(chats.length,4);
  assert.equal((await api('bootstrap')).settings.active,prefix.active);
  const manual=await save(()=>menu.locator('.composer-model-manual').click());
  assert.equal(manual.providers.find(p=>p.id===manual.active).model,'private-deployment');
  await send({auth:'Bearer test-b',model:'private-deployment',effort:undefined,text:'An unlisted deployment.'});
  // A confirmation key can follow compositionend without isComposing or keyCode 229.
  // It must neither switch profiles nor submit the composer form.
  await save(()=>chooseSavedModel(page,added.id));
  await draft.fill('Keep this draft until I send it.');
  await trigger.click();
  await search.fill('private-deployment');
  const allowSubmit=await search.evaluate(node=>{
    node.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
    node.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));
    return node.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  });
  assert.equal(allowSubmit,false);
  assert.equal(await menu.count(),1);
  assert.equal((await api('bootstrap')).settings.active,added.id);
  await page.waitForTimeout(40);

  // The active model's longer name must not mask an exact saved ID.
  await search.fill('discovered');
  assert.equal(await menu.locator('.composer-model-option').first().getAttribute('data-provider-id'),prefix.active);
  const exact=await save(()=>search.press('Enter'));
  assert.equal(exact.active,prefix.active);
  assert.equal(exact.providers.length,manual.providers.length);
  assert.equal(await draft.inputValue(),'Keep this draft until I send it.');
  assert.equal(chats.length,5);
  assert.deepEqual(errors, []);
  console.log('Composer provider discovery, draft preservation, effort, authenticated routing and saved selection passed.');
} finally {
  await browser?.close();
  await service?.close();
  await new Promise(resolve => { model.close(resolve); model.closeAllConnections(); });
  await fs.rm(dir, {recursive:true, force:true});
}
