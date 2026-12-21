import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startServer } from '../dist/server/http.js';
import { knownPreferences, openPreferences, paintAfter, whileResponseIsHeld } from './browser-preferences.mjs';
import { chooseSavedModel } from './composer-model-helpers.mjs';

// Let the server commit one setting, then deliver its response after a newer
// change to another setting. Both requests use the real local handler.
async function lateSettings(page, first, second) {
  const url = '**/api/settings';
  const arrived = Promise.withResolvers(), release = Promise.withResolvers();
  await page.route(url, async route => {
    const result = await route.fetch();
    arrived.resolve(route.request());
    await release.promise;
    await route.fulfill({response:result});
  }, {times:1});
  try {
    await first();
    const request = await arrived.promise;
    const response = page.waitForResponse(r => r.request() === request);
    await second();
    release.resolve();
    await paintAfter(page, await response);
  } finally {
    release.resolve();
  }
}

const dir = await fs.mkdtemp(path.join(os.tmpdir(),'signal-delayed-'));
const root = path.join(dir,'project');
await fs.mkdir(root);
const service = await startServer({dir:path.join(dir,'home'),pickDirectory:async()=>root});
let browser;
try {
  const executablePath = process.env.NUVORA_CHROMIUM;
  browser = await chromium.launch(executablePath ? {executablePath,headless:true} : {channel:'chrome',headless:true});
  const page = await browser.newPage({viewport:{width:1200,height:820},reducedMotion:'reduce'});
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const api = async (key, data) => {
    const response = await page.request.fetch(service.address+'/api/'+key,{
      headers:{'X-Nuvora-Core':'work','X-Nuvora-Client':'workspace'},
      ...(data ? {method:'POST',data} : {}),
    });
    assert.ok(response.ok());
    return response.json();
  };
  const {settings} = await api('bootstrap');
  const first = {...settings.providers[0], kind:'compatible', base:service.address+'/offline/v1',env:'',model:'one'};
  await api('settings',{provider:first,active:first.id});
  await api('settings',{provider:{...first,id:'another',model:'two'}});
  await knownPreferences(page);
  await page.addInitScript(() => localStorage.setItem('nuvora.locale','en'));
  await page.goto(service.address+'/work');
  const prompt = page.locator('#prompt');
  const chip = page.locator('.attachment-chip');
  const switchTo = async name => {
    await page.locator('.core-switch').getByRole('button',{name,exact:true}).click();
    await page.locator('.main-stage[data-core='+name.toLowerCase()+'] #prompt').waitFor();
  };
  await prompt.fill('Draft before choosing a folder');
  await page.reload();
  assert.equal(await prompt.inputValue(),'Draft before choosing a folder');
  await page.locator('.composer-area').evaluate(el => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(['hello'],'local.txt',{type:'text/plain'}));
    el.dispatchEvent(new DragEvent('drop',{dataTransfer,bubbles:true,cancelable:true}));
  });
  await chip.waitFor();
  await switchTo('Daily');
  assert.equal(await prompt.inputValue(),'');
  assert.equal(await chip.count(),0);
  await switchTo('Work');
  await chip.waitFor();
  await page.locator('.open-project-button').click();
  await page.locator('.project-crumb').waitFor();
  assert.equal(await prompt.inputValue(),'Draft before choosing a folder');
  assert.equal(await chip.innerText(),'local.txt');
  await chip.locator('button').last().click();

  const model = page.locator('.model-select');
  const approval = page.locator('.composer-approval-trigger');
  const choose = async index => {
    await approval.click();
    await page.locator('.composer-approval-option').nth(index).click();
  };
  await lateSettings(page,()=>choose(1),async()=>{
    assert.equal(await page.locator('.send-button').isDisabled(),true);
    await prompt.press('ControlOrMeta+Enter');
    assert.equal(await prompt.inputValue(),'Draft before choosing a folder');
    await chooseSavedModel(page,'another');
    await page.locator('.model-select:enabled').waitFor();
  });
  assert.equal(await model.evaluate(button=>button.value),'another');
  await lateSettings(page,()=>chooseSavedModel(page,first.id),async()=>{
    assert.equal(await model.isDisabled(),true);
    await choose(0);
    await page.locator('.composer-approval-trigger:enabled').waitFor();
  });
  assert.equal(await model.evaluate(button=>button.value),first.id);
  assert.equal((await api('bootstrap')).settings.approval,'manual');
  assert.match(await approval.textContent(),/Manual/);

  await openPreferences(page);
  await page.locator('.preftab[data-v=models]').click();
  await page.locator('[data-act=provider-account]').click();
  const source=page.locator('#provider-account select');
  await source.selectOption('openrouter-account');
  assert.equal(await page.locator('#provider-range').isVisible(),false);
  await source.selectOption('anthropic');
  assert.equal(await page.locator('#provider-range').isVisible(),true);
  await page.keyboard.press('Escape');
  await page.locator('#modal').waitFor({state:'hidden'});

  const create = page.locator('.sidebar-new:not(.history-shortcut)');
  await whileResponseIsHeld(page,'**/api/session/new',()=>create.dblclick({delay:20}),async()=>{
    assert.equal(await create.isDisabled(),true);
  });
  await page.locator('.session-row').nth(1).waitFor();
  assert.equal((await api('bootstrap')).sessions.length,2);
  assert.equal(await prompt.inputValue(),'');

  await page.locator('.todo-toggle').click();
  const todo = page.locator('#add-task input'), add = page.locator('#add-task button');
  await todo.fill('Task one');
  await whileResponseIsHeld(page,'**/api/task',()=>add.dblclick({delay:20}),async()=>{
    assert.equal(await add.isDisabled(),true);
    await todo.fill('Task two');
  });
  await page.locator('.todo-entry').first().waitFor();
  assert.equal(await page.locator('.todo-entry').count(),1);
  assert.equal(await todo.inputValue(),'Task two');
  await page.route('**/api/task',r=>r.fulfill({status:409,json:{code:'task_changed'}}),{times:2});
  for (const selector of ['.todo-entry input','.todo-auto input']) {
    const box = page.locator(selector);
    const [response] = await Promise.all([page.waitForResponse('**/api/task'),box.click()]);
    assert.equal(response.status(),409);
    await page.locator(selector+':enabled:not(:checked)').waitFor();
  }
  await page.locator('.todo-toggle').click();

  const panel = page.getByTestId('agent-panel');
  await Promise.all([page.waitForResponse('**/api/agent/control'),panel.click()]);
  const next = page.locator('#run-text');
  await next.fill('First instruction');
  const queue = page.locator('.agent-dialog[open] .agent-actions:not(.agent-save) button').last();
  await whileResponseIsHeld(page,'**/api/agent/control',()=>queue.click(),()=>next.fill('Next instruction'));
  await page.locator('.agent-queued').first().waitFor();
  assert.equal(await next.inputValue(),'Next instruction');
  const active = () => page.locator('.session-list-item:has(.session-row.selected) .session-action-trigger').getAttribute('popovertarget');
  let destination;
  await whileResponseIsHeld(page,'**/api/agent/control',()=>page.locator('.agent-toggle input').click(),async()=>{
    // Chrome can still target the disabled checkbox before the next paint.
    // Wait for focus to leave it so Escape reaches the open dialog.
    await page.waitForFunction(()=>!document.activeElement?.matches('.agent-toggle input:disabled'));
    await page.keyboard.press('Escape');
    await create.click();
    await page.locator('.session-row').nth(2).waitFor();
    await page.locator('.model-select').waitFor();
    destination = await active();
  });
  assert.equal(await active(),destination);
  assert.equal(await page.locator('.loading-state').count(),0);

  await page.getByTestId('investigate').click();
  const questions = page.locator('.agent-dialog[open] textarea').first();
  await questions.fill('First question');
  await page.locator('.agent-dialog[open] textarea').last().fill('example.ts:1-3');
  const start = page.locator('.agent-dialog[open] .primary');
  await page.locator('.agent-dialog[open] .primary:enabled').waitFor();
  const send = Promise.withResolvers();
  await page.route('**/api/agent/investigate',async route=>{
    await send.promise;
    await route.fulfill({json:[]});
  },{times:1});
  try {
    await Promise.all([page.waitForRequest('**/api/agent/investigate'),start.click()]);
    await questions.fill('My next question');
  } finally {
    send.resolve();
  }
  await page.locator('.agent-dialog[open] .primary:enabled').waitFor();
  assert.equal(await questions.inputValue(),'My next question');
  await page.keyboard.press('Escape');

  // Quota errors must not roll the editor back to its last saved value.
  await prompt.fill('Older text');
  await page.evaluate(()=>{
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (this===sessionStorage && key.startsWith('nuvora.draft.')) {
        throw new DOMException('No space','QuotaExceededError');
      }
      return write.call(this,key,value);
    };
  });
  await prompt.fill('Keep this draft in memory');
  await page.locator('.toast').filter({hasText:'Copy this draft'}).waitFor();
  await switchTo('Daily');
  assert.equal(await prompt.inputValue(),'');
  await switchTo('Work');
  assert.equal(await prompt.inputValue(),'Keep this draft in memory');

  // Only the first status read fails. A subsequent successful check should
  // restore sending, without starting a new tool or replacing the editor.
  let reads = 0, executions = 0;
  page.on('request',request => {
    if (new URL(request.url()).pathname === '/api/plugin/call') executions++;
  });
  await page.route('**/api/workspace*', async route => {
    const response = await route.fetch();
    const json = await response.json();
    json.view.jobs = [{id:'check-only',status:'running',started:100,finished:null}];
    await route.fulfill({response,json});
  },{times:1});
  await page.route('**/api/command/jobs',async route=>{
    reads++;
    assert.equal(route.request().postDataJSON().wait,'check-only');
    if (reads===1) return route.fulfill({status:503,json:{code:'workspace_starting'}});
    await route.fulfill({json:[{id:'check-only',status:'done',started:100,finished:101}]});
  });
  await page.reload();
  await prompt.fill('Continue when the task finishes');
  const editor=await prompt.elementHandle();
  await page.locator('.send-button:enabled').waitFor();
  assert.equal(reads,2);
  assert.equal(executions,0);
  assert.ok(await editor.evaluate(node=>node===document.getElementById('prompt')));
  assert.equal(await prompt.inputValue(),'Continue when the task finishes');
  assert.deepEqual(errors,[]);
  console.log('Delayed settings, new sessions, tasks, approvals, agent input and draft recovery passed.');
} finally {
  await browser?.close();
  await service.close();
  await fs.rm(dir,{recursive:true,force:true});
}
