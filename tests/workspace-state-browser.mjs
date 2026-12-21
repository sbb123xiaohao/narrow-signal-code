import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from 'playwright-core';
import { startServer } from '../dist/server/http.js';
import { knownPreferences, paintAfter, whileResponseIsHeld } from './browser-preferences.mjs';

let browser;
after(async () => browser?.close());

async function workspace(t, initialize) {
  const executablePath=process.env.NUVORA_CHROMIUM;
  browser??=await chromium.launch(executablePath ? {executablePath} : {channel:'chrome'});
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'signal-state-'));
  const root = path.join(dir, 'project');
  await fs.mkdir(root);
  const service = await startServer({ dir: path.join(dir, 'data'), root });
  const context = await browser.newContext({ viewport: {width: 1200, height: 820}, reducedMotion: 'reduce', timezoneId:'UTC' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(async () => {
    await context.close();
    await service.close();
    await fs.rm(dir, { recursive:true, force:true });
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(8000);
  const api = async (route, data) => {
    const response = await page.request.fetch(service.address + '/api/' + route, {
      headers:{'X-Nuvora-Core':'work', 'X-Nuvora-Client':'workspace'},
      ...(data ? {method:'POST',data} : {}),
    });
    assert.ok(response.ok(), route);
    return response.json();
  };
  const { settings, sessions } = await api('bootstrap');
  const provider = {...settings.providers[0],kind:'compatible',base:service.address + '/offline/v1',env:'',model:'offline'};
  await api('settings', {provider,active:provider.id});
  if (initialize) await page.addInitScript(initialize);
  else {
    await knownPreferences(page);
    await page.addInitScript(() => { if (window === window.top) localStorage.setItem('nuvora.locale','en'); });
  }
  const open = async () => {
    await page.goto(service.address + '/work');
    await page.locator('#prompt').waitFor();
  };
  const command = async slug => {
    const input = page.locator('#prompt');
    await input.fill('/' + slug);
    await page.locator('#composer-commands [aria-selected=true]').waitFor();
    await input.press('Enter');
  };
  return {page, api, open, command, root, dir, session:sessions[0].id, provider, address:service.address};
}

test('blocked preference storage cannot prevent the workbench from opening',async t=>{
  const {page,address}=await workspace(t,()=>{
    if(window!==window.top)return;
    for(const key of ['sessionStorage','localStorage'])Object.defineProperty(window,key,{get(){
      throw new DOMException('No storage','SecurityError');
    }});
  });
  await page.goto(address+'/work');
  await page.locator('#welcome-dialog .welcome-close').click({timeout:3500});
  await page.locator('#prompt').fill('只存在内存');
  await page.locator('.todo-toggle').click();
  await page.locator('#add-task input').fill('临时待办');
  assert.equal(await page.inputValue('#prompt'),'只存在内存');
  assert.equal(await page.locator('.error-state').count(),0);
});

test('a full local preference store still allows navigation and sidebar resizing',async t=>{
  const {page,address,api}=await workspace(t,()=>{
    if(window!==window.top)return;
    localStorage.setItem('nuvora.locale','en');
    localStorage.setItem('nuvora.welcome','done');
    const put=Storage.prototype.setItem;
    Storage.prototype.setItem=function(key,value){
      if(this===localStorage)throw new DOMException('Quota','QuotaExceededError');
      return put.call(this,key,value);
    };
  });
  await api('session/new',{title:'Other'});
  await page.goto(address+'/work');
  await page.locator('#prompt,.error-state').first().waitFor({timeout:3500});
  assert.equal(await page.locator('.error-state').count(),0);
  await page.locator('.session-row').filter({hasText:'Other'}).click();
  await page.locator('.conversation-heading h1').filter({hasText:'Other'}).waitFor();
  const separator=page.locator('.resize-handle').first();
  await separator.press('End');
  assert.equal(await separator.getAttribute('aria-valuenow'),'360');
  await page.locator('#prompt').fill('still usable');
});

test('a TODO draft survives a tab reload and disappears after successful submission',async t=>{
  const {page,open}=await workspace(t);
  await open();
  const input=page.locator('#add-task input');
  await page.locator('.todo-toggle').click();
  await input.fill('Keep until saved');
  await page.reload();
  await page.locator('.todo-toggle').click();
  assert.equal(await input.inputValue(),'Keep until saved');
  await page.locator('#add-task button').click();
  await page.locator('.todo-entry').waitFor();
  await page.reload();
  await page.locator('.todo-toggle').click();
  assert.equal(await input.inputValue(),'');
  assert.equal(await page.locator('.todo-entry').count(),1);
});

async function openRecordEditor(t,kind) {
  const {page,open,session,api}=await workspace(t);
  const task=kind==='task';
  if(task)await api('task',{session,action:'add',text:'Before'});
  else await api('session/metadata',{session,action:'rename',title:'Before'});
  await open();
  const id=(await api('session?id='+session)).tasks[0]?.id;
  if(task){
    await page.locator('.todo-toggle').click();
    await page.locator('.todo-menu summary').click();
    await page.locator('[data-act=task-edit]').click();
  }else{
    await page.locator('.session-action-trigger').first().click();
    await page.locator('.session-action-menu:popover-open button').first().click();
  }
  const form=page.locator(task?'#edit-task':'#rename-session');
  const field=form.locator('input'),submit=form.locator('button.primary');
  const route=task?'task':'session/metadata';
  const update=text=>api(route,task?{session,action:'edit',id,text}:{session,action:'rename',title:text});
  const saved=async()=>{
    const view=await api('session?id='+session);
    return task?view.tasks[0].text:view.session.title;
  };
  assert.equal(await field.inputValue(),'Before');
  return {page,field,submit,update,saved,url:'**/api/'+route};
}
for(const kind of ['task','conversation title']){
  test('editing a stale '+kind+' cannot replace a newer value from another client',async t=>{
    const {page,field,submit,update,saved,url}=await openRecordEditor(t,kind);
    await field.fill('My local edit');
    await update('Changed in another tab');
    const [result]=await Promise.all([page.waitForResponse(url),submit.click()]);
    assert.equal(result.status(),409);
    assert.equal(await saved(),'Changed in another tab');
    await page.locator('#form-error').waitFor();
    assert.equal(await field.inputValue(),'My local edit');
  });
  test('a delayed '+kind+' save keeps later typing and allows a second save',async t=>{
    const {page,field,submit,saved,url}=await openRecordEditor(t,kind);
    await field.fill('First edit');
    await whileResponseIsHeld(page,url,()=>submit.click(),()=>field.fill('Second edit'));
    assert.equal(await saved(),'First edit');
    assert.ok(await field.isVisible());
    assert.equal(await field.inputValue(),'Second edit');
    const [result]=await Promise.all([page.waitForResponse(url),submit.click()]);
    assert.equal(result.status(),200);
    await page.locator('#modal').waitFor({state:'hidden'});
    assert.equal(await saved(),'Second edit');
  });
}

test('destructive actions describe their different effects, offer a local copy and protect changes since confirmation',async t=>{
  const {page,open,api,session,provider}=await workspace(t);
  await api('session/metadata',{session,action:'rename',title:'Keep my plan'});
  await api('task',{session,action:'add',text:'Remember this task'});
  await api('schedule',{action:'add',session,text:'Keep running',due:Date.now()+3600000,
    provider:provider.id,base:provider.base,model:provider.model});
  await open();
  await page.fill('#prompt','Do not lose this draft');
  const actions=async n=>{
    await page.locator('.session-action-trigger').first().click();
    await page.locator('.session-action-menu:popover-open button').nth(n).click();
    await page.locator('.session-removal').waitFor();
  };
  await actions(2);
  const modal=page.locator('#modal[open]');
  assert.match(await modal.innerText(),/Keep my plan/);
  assert.match(await modal.innerText(),/scheduled messages will remain/i);
  const [download]=await Promise.all([page.waitForEvent('download'),modal.locator('[data-act=session-export-archive]').click()]);
  const backup=JSON.parse(await fs.readFile(await download.path(),'utf8'));
  assert.equal(backup.tasks[0].text,'Remember this task');
  await page.keyboard.press('Escape');
  await actions(3);
  assert.match(await modal.innerText(),/scheduled messages will also be deleted/i);
  await api('task',{session,action:'add',text:'Changed in another window'});
  const pending=page.waitForResponse('**/api/session/delete');
  await modal.locator('[data-act=do-delete]').click();
  assert.equal((await pending).status(),409);
  await modal.locator('#form-error').waitFor();
  assert.equal((await api('session?id='+session)).tasks.length,2);
  assert.equal((await api('schedules')).length,1);
  await page.keyboard.press('Escape');
  assert.equal(await page.inputValue('#prompt'),'Do not lose this draft');
});

test('a session backup cannot race deletion and a failed export leaves both actions available',async t=>{
  const {page,open}=await workspace(t);
  await open();
  await page.fill('#prompt','Draft only');
  await page.locator('.session-action-trigger').first().click();
  await page.locator('.session-action-menu:popover-open button').nth(3).click();
  const modal=page.locator('.session-removal'),save=modal.locator('[data-act=session-export-archive]');
  const remove=modal.locator('[data-act=do-delete]');
  await save.waitFor();
  await page.route('**/api/session/archive?*',route=>route.fulfill({status:413,json:{code:'session_archive_large'}}),{times:1});
  await save.click();
  await page.locator('#modal #form-error').waitFor();
  assert.ok(await save.isEnabled()&&await remove.isEnabled());
  const download=page.waitForEvent('download');
  await whileResponseIsHeld(page,'**/api/session/archive?*',()=>save.click(),async()=>{
    assert.equal(await remove.isDisabled(),true);
    assert.equal(await save.isDisabled(),true);
  });
  const backup=JSON.parse(await fs.readFile(await (await download).path(),'utf8'));
  assert.deepEqual(backup.messages,[]);
  assert.ok(await save.isEnabled()&&await remove.isEnabled());
  assert.match(await modal.innerText(),/unsent drafts/i);
  await page.keyboard.press('Escape');
  assert.equal(await page.inputValue('#prompt'),'Draft only');
});

test('a pending deletion stops new edits to that session even after closing the confirmation',async t=>{
  const {page,api,open}=await workspace(t);
  await api('session/import',{format:'nuvora-session',version:1,core:'work',title:'Other project chat',tasks:[],messages:[]});
  await open();
  await page.fill('#prompt','Will be discarded');
  await page.locator('.session-action-trigger').first().click();
  await page.locator('.session-action-menu:popover-open button').nth(3).click();
  await whileResponseIsHeld(page,'**/api/session/delete',()=>page.locator('[data-act=do-delete]').click(),async()=>{
    assert.ok(await page.locator('.session-removal [data-act=session-export-archive]').isDisabled());
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#prompt').evaluate(el=>{el.focus();return el===document.activeElement;}),false);
    await page.locator('.session-row').filter({hasText:'Other project chat'}).click();
    await page.locator('.conversation-heading h1').filter({hasText:'Other project chat'}).waitFor();
    await page.fill('#prompt','New in another chat');
  });
  assert.equal(await page.inputValue('#prompt'),'New in another chat');
});

test('a delayed clear cannot erase text and attachments added after confirmation',async t=>{
  const {page,open}=await workspace(t);
  await open();
  const prompt=page.locator('#prompt');
  await prompt.fill('discard me');
  await page.locator('.session-action-trigger').first().click();
  await page.locator('.session-action-menu:popover-open button').nth(2).click();
  const readback=Promise.withResolvers(),release=Promise.withResolvers();
  await page.route('**/api/session/clear',async route=>{
    const response=await route.fetch();
    readback.resolve();
    await release.promise;
    await route.fulfill({response});
  });
  try{
    await page.locator('[data-act=do-clear]').click();
    await readback.promise;
    await page.keyboard.press('Escape');
    await prompt.fill('new draft after clearing');
    await page.locator('#composer-attachments').setInputFiles({name:'new.txt',mimeType:'text/plain',buffer:Buffer.from('new')});
    await page.locator('.attachment-chip').waitFor();
    const refreshed=page.waitForResponse('**/api/workspace?session=*');
    release.resolve();
    await paintAfter(page,await refreshed);
    assert.equal(await prompt.inputValue(),'new draft after clearing');
    assert.equal(await page.locator('.attachment-chip').count(),1);
  }finally{release.resolve();}
});

const due = () => new Date(Date.now() + 3 * 86400000).toISOString().slice(0,16);

test('pausing another reminder keeps the unfinished reminder and its date', async t => {
  const {page,api,open,command} = await workspace(t);
  await api('reminder',{action:'add',title:'Already saved',due:due()});
  await open();
  await command('reminders');
  const input = page.locator('#reminder-form [name=title]');
  const date = page.locator('#reminder-form [name=due]');
  const time = due();
  await input.fill('My next reminder');
  await date.fill(time);
  await page.locator('[data-act=reminder-pause]').click();
  await page.locator('[data-act=reminder-resume]').waitFor();
  assert.equal(await input.inputValue(), 'My next reminder');
  assert.equal(await date.inputValue(), time);
});

for (const [slug, field] of [['schedule', 'text'], ['reminder', 'title']]) {
  test('saving a ' + slug + ' keeps edits made while waiting for the response', async t => {
    const {page,open,command} = await workspace(t);
    await open();
    await command(slug === 'reminder' ? 'reminders' : slug);
    const form = page.locator('#' + slug + '-form');
    const text = form.locator('[name=' + field + ']');
    const time = due();
    await text.fill('First entry');
    await form.locator('[name=due]').fill(time);
    await whileResponseIsHeld(page,'**/api/' + slug,
      () => form.locator('button[type=submit]').click(), () => text.fill('Next entry'));
    const list = page.locator(slug === 'schedule' ? '#scheduled-list' : '#reminder-list');
    await list.getByText('First entry',{exact:true}).waitFor();
    assert.equal(await text.inputValue(), 'Next entry');
    assert.equal(await form.locator('[name=due]').inputValue(), time);
  });
}

for(const kind of ['schedule','reminder']){
  const scheduled=kind==='schedule',field=scheduled?'text':'title';
  async function openEdit(t){
    const w=await workspace(t),{session,provider,api,open,command,page}=w;
    const body=scheduled?{session,text:'Before',base:provider.base,provider:provider.id,model:provider.model}:{title:'Before'};
    const {id}=await api(kind,{action:'add',...body,due:Date.now()+120_000});
    await open();
    await command(scheduled?'schedule':'reminders');
    await page.locator('[data-act='+(scheduled?'scheduled':'reminder')+'-edit]').click();
    const form=page.locator('#'+kind+'-form[data-id="'+id+'"]');
    const value=form.locator('[name='+field+']'),submit=form.locator('[type=submit]');
    await value.waitFor();
    return {...w,id,value,submit};
  }
  test('two editors cannot silently replace a '+kind+' that changed after the form opened',async t=>{
    const {id,api,page,session,value,submit}=await openEdit(t);
    await value.fill('My unsaved edit');
    await api(kind,{action:'edit',id,session,[field]:'Saved elsewhere'});
    const response=page.waitForResponse('**/api/'+kind);
    await submit.click();
    assert.equal((await response).status(),409);
    assert.equal(await value.inputValue(),'My unsaved edit');
    assert.equal((await api(kind+'s'))[0][field],'Saved elsewhere');
  });
  test('editing the same '+kind+' through two consecutive slow saves uses the latest revision',async t=>{
    const {page,value,submit,api}=await openEdit(t);
    await value.fill('First edit');
    await whileResponseIsHeld(page,'**/api/'+kind,()=>submit.click(),()=>value.fill('My second edit'));
    assert.equal(await value.inputValue(),'My second edit');
    const res=page.waitForResponse('**/api/'+kind);
    await submit.click();
    assert.ok((await res).ok());
    assert.equal((await api(kind+'s'))[0][field],'My second edit');
  });
}

test('the schedule editor retains a destination created after this window loaded',async t=>{
  const {page,open,api,provider,command}=await workspace(t);
  await open();
  const {id:session}=await api('session/new',{title:'New destination'});
  const {id}=await api('schedule',{action:'add',session,text:'Original',due:Date.now()+120_000,
    provider:provider.id,base:provider.base,model:provider.model});
  await command('schedule');
  await page.locator('[data-act=scheduled-edit]').click();
  const form=page.locator('#schedule-form[data-id="'+id+'"]');
  await form.locator('[name=session]').waitFor();
  assert.equal(await form.locator('[name=session]').inputValue(),session);
  await form.locator('textarea').fill('Updated');
  await form.locator('[type=submit]').click();
  await page.locator('.scheduled-text').filter({hasText:'Updated'}).waitFor();
  assert.equal((await api('schedules'))[0].session,session);
});

for(const kind of ['schedule','reminder']){
  test('a lost '+kind+' save response can be retried without a duplicate',async t=>{
    const {page,open,command,api}=await workspace(t);
    await open();
    await command(kind==='schedule'?'schedule':'reminders');
    const form=page.locator('#'+kind+'-form');
    const field=form.locator(kind==='schedule'?'textarea':'[name=title]');
    const submit=form.locator('[type=submit]');
    await field.fill('Only once');
    await form.locator('[name=due]').fill(due());
    await page.route('**/api/'+kind,async route=>{
      const response=await route.fetch();
      assert.ok(response.ok());
      await route.abort();
    },{times:1});
    await submit.click();
    await page.locator('#form-error').waitFor();
    assert.equal(await field.inputValue(),'Only once');
    const res=page.waitForResponse('**/api/'+kind);
    await submit.click();
    assert.ok((await res).ok());
    assert.equal((await api(kind+'s')).length,1);
  });
}

test('a late schedule list cannot erase a newer save', async t => {
  const {page,open,command} = await workspace(t);
  await open();
  const held = Promise.withResolvers(), release = Promise.withResolvers();
  await page.route('**/api/schedules',async route => {
    const response = await route.fetch();
    held.resolve(route.request());
    await release.promise;
    await route.fulfill({response});
  },{times:1});
  try {
    await command('schedule');
    const request = await held.promise;
    const form = page.locator('#schedule-form');
    await form.locator('[name=text]').fill('New schedule');
    await form.locator('[name=due]').fill(due());
    await form.locator('button[type=submit]').click();
    const row = page.locator('.scheduled-row').filter({hasText:'New schedule'});
    await row.waitFor();
    const response = page.waitForResponse(r => r.request() === request);
    release.resolve();
    await paintAfter(page, await response);
    assert.equal(await row.count(), 1);
  } finally { release.resolve(); }
});

test('removing the schedule being edited returns to a usable create form', async t => {
  const {page,api,open,command,session,provider} = await workspace(t);
  await api('schedule',{action:'add',session,provider:provider.id,base:provider.base,model:provider.model,text:'Remove me',due:due()});
  await open();
  await command('schedule');
  await page.locator('[data-act=scheduled-edit]').click();
  const edit = page.locator('#schedule-form[data-id]');
  await edit.waitFor();
  await page.locator('[data-act=scheduled-remove]').click();
  await page.locator('.scheduled-row').waitFor({state:'detached'});
  assert.equal(await edit.count(), 0);
  assert.equal(await page.locator('#schedule-form textarea').inputValue(), '');
});

async function sessionPair(t) {
  const w = await workspace(t);
  await w.api('session/metadata',{action:'rename',session:w.session,title:'First session'});
  const second = await w.api('session/new',{title:'Second session'});
  await w.open();
  const select = title => w.page.locator('.session-row').filter({hasText:title}).click();
  const heading = w.page.locator('.conversation-heading h1');
  await heading.filter({hasText:'First session'}).waitFor();
  return {...w, second:second.id, select, heading};
}

test('the sidebar keeps the main conversation first and follows the selected session ordering provider',async t=>{
  const {page,session,api,open}=await workspace(t);
  await api('session/metadata',{session,action:'rename',title:'Main'});
  const pinned=(await api('session/new',{title:'Pin'})).id;
  await api('session/metadata',{session:pinned,action:'pin',pinned:true});
  await api('session/new',{title:'Apple'});
  await api('session/new',{title:'Zebra'});
  const labels=()=>page.locator('.session-row .session-label').allTextContents();
  await open();
  assert.deepEqual(await labels(),['Main','Pin','Zebra','Apple']);
  const id='alphabetic-sessions';
  const source=JSON.stringify({format:'nuvora-plugin-v1',id,name:'Alphabetic sessions',version:'1.0.0',
    description:'Order by title',modes:['build'],tools:[],runtime:{session:{order:'title'}}});
  const choice=async()=>({id,revision:(await api('overview')).plugins.find(p=>p.manifest.id===id).revision});
  await api('plugin',{action:'save',source});
  await api('plugin',{action:'enable',...await choice()});
  await api('plugin/runtime',{selections:{session:await choice()}});
  await open();
  assert.deepEqual(await labels(),['Main','Pin','Apple','Zebra']);
  await api('plugin',{action:'disable',...await choice()});
  await open();
  assert.deepEqual(await labels(),['Main','Pin','Zebra','Apple']);
});

test('unfinished TODO entries stay with their session until submitted or discarded', async t => {
  const {page, select, heading} = await sessionPair(t);
  await page.locator('.todo-toggle').click();
  const input = page.locator('#add-task input');
  await input.fill('Draft for first');
  await select('Second session');
  await heading.filter({hasText:'Second session'}).waitFor();
  assert.equal(await input.inputValue(), '');
  await input.fill('Draft for second');
  await select('First session');
  await heading.filter({hasText:'First session'}).waitFor();
  assert.equal(await input.inputValue(), 'Draft for first');
  await page.locator('#add-task button').click();
  await page.locator('.todo-entry').waitFor();
  assert.equal(await input.inputValue(), '');
  await select('Second session');
  await heading.filter({hasText:'Second session'}).waitFor();
  assert.equal(await input.inputValue(), 'Draft for second');
});

// Delay the destination snapshot to make a second navigation deterministic.
async function holdSession(page, id, select, during) {
  const url = '**/api/workspace?session=' + id + '*';
  await page.evaluate(id => {
    const request = window.fetch;
    const gate = Promise.withResolvers();
    window.resumeSession = () => { window.fetch = request; gate.resolve(); };
    window.fetch = async (...args) => {
      const response = await request(...args);
      if (response.url.includes('/workspace?session=' + id)) await gate.promise;
      return response;
    };
  }, id);
  try {
    await Promise.all([page.waitForRequest(url), select('Second session')]);
    await during();
  } finally { await page.evaluate(() => window.resumeSession()); }
  await page.locator('.loading-state').waitFor({state:'detached'});
}

test('selecting the original session cancels a slow switch', async t => {
  const {page,second,select,heading} = await sessionPair(t);
  await holdSession(page,second,select,() => select('First session'));
  assert.equal(await heading.textContent(), 'First session');
});

test('a delayed task save cannot cancel a newer session switch', async t => {
  const {page,second,select,heading,api,session} = await sessionPair(t);
  await page.locator('.todo-toggle').click();
  await page.locator('#add-task input').fill('Finish in the first session');
  const gate = Promise.withResolvers();
  await page.route('**/api/task', async route => { await gate.promise; await route.continue(); }, {times:1});
  try {
    await Promise.all([page.waitForRequest('**/api/task'),page.locator('#add-task button').click()]);
    await holdSession(page,second,select,async () => {
      const response = page.waitForResponse('**/api/task');
      gate.resolve();
      await paintAfter(page,await response);
    });
  } finally { gate.resolve(); }
  assert.equal(await heading.textContent(), 'Second session');
  assert.equal((await api('session?id=' + session)).tasks.length, 1);
  await select('First session');
  await heading.filter({hasText:'First session'}).waitFor();
  assert.equal(await page.locator('#add-task input').inputValue(), '');
});

test('reloading one tab restores its own session and draft after a second tab navigates elsewhere',async t=>{
  const {page,heading,select,address}=await sessionPair(t);
  await page.locator('#prompt').fill('Draft A');
  const other=await page.context().newPage();
  try{
    await other.goto(address+'/work');
    await other.locator('.session-row').filter({hasText:'Second session'}).click();
    await other.locator('.conversation-heading h1').filter({hasText:'Second session'}).waitFor();
    await other.locator('#prompt').fill('Draft B');
    await page.reload();
    await page.locator('#prompt').waitFor();
    assert.equal(await heading.innerText(),'First session');
    assert.equal(await page.locator('#prompt').inputValue(),'Draft A');
    await other.reload();
    await other.locator('#prompt').waitFor();
    assert.equal(await other.locator('#prompt').inputValue(),'Draft B');
    await select('Second session');
    await heading.filter({hasText:'Second session'}).waitFor();
    assert.equal(await page.locator('#prompt').inputValue(),'');
  }finally{await other.close();}
});

test('a tab keeps its Work folder across a core switch even if the other window changes the default',async t=>{
  const {page,open,root,dir,api}=await workspace(t);
  const folder=path.join(dir,'other');
  await fs.mkdir(folder);
  await open();
  await page.locator('#prompt').fill('Draft in original project');
  await page.locator('.core-switch button').first().click();
  await page.locator('[data-core=daily] #prompt').waitFor();
  await api('project',{root:folder});
  await page.locator('.core-switch button').last().click();
  await page.locator('[data-core=work] #project-select').waitFor();
  assert.equal(await page.inputValue('#project-select'),await fs.realpath(root));
  assert.equal(await page.inputValue('#prompt'),'Draft in original project');
  assert.equal((await api('bootstrap')).project.root,await fs.realpath(folder));
});

test('project reload in a tab retains the open folder and safely falls back when it disappears',async t=>{
  const {page,open,root,dir,api}=await workspace(t);
  const folder=path.join(dir,'second');
  await fs.mkdir(folder);
  await open();
  await page.locator('#prompt').fill('Keep in the original folder only');
  await api('project',{root:folder});
  await page.reload();
  await page.locator('#project-select').waitFor();
  assert.equal(await page.inputValue('#project-select'),await fs.realpath(root));
  await fs.rename(root,path.join(dir,'moved'));
  await page.reload();
  await page.locator('#project-select').waitFor();
  assert.equal(await page.inputValue('#project-select'),await fs.realpath(folder));
  assert.equal(await page.inputValue('#prompt'),'');
});

test('file filters do not silently hide the next project’s files', async t => {
  const {page,api,open,root,dir} = await workspace(t);
  const other = path.join(dir,'other');
  await fs.mkdir(other);
  await fs.writeFile(path.join(root, 'alpha.ts'),'alpha');
  await fs.writeFile(path.join(other,'beta.ts'),'beta');
  // Windows can supply a short TEMP alias. Use the path registered by the
  // host in the picker, which can be the equivalent long directory name.
  const registered=await api('project',{root:other});
  await api('project',{root});
  await open();
  const files = page.locator('[data-feature=files]');
  const filter = page.locator('.files-content .file-filter input');
  await files.click();
  await filter.fill('alpha');
  await page.locator('.panel-heading button').click();
  await page.locator('#project-select').selectOption(registered.project.root);
  await page.locator('.project-crumb').filter({hasText:'other'}).waitFor();
  await files.click();
  assert.equal(await filter.inputValue(),'');
  await page.locator('.file-row[title="beta.ts"]').waitFor();
});

test('unreadable files cannot be added as text context, empty text files can', async t => {
  const {page,open,root} = await workspace(t);
  await fs.writeFile(path.join(root, 'image.bin'),Buffer.from([1,0,2]));
  await fs.writeFile(path.join(root, 'empty.txt'),'');
  await open();
  await page.locator('[data-feature=files]').click();
  const toggle = page.locator('.source-header button').last();
  const preview = page.locator('.source-preview pre');
  await page.locator('.file-row[title="image.bin"]').click();
  await preview.filter({hasText:/\S/}).waitFor();
  assert.equal(await toggle.isDisabled(), true);
  await page.locator('.file-row[title="empty.txt"]').click();
  await page.locator('.source-path').filter({hasText:'empty.txt'}).waitFor();
  await toggle.click();
  assert.equal(await page.locator('.context-chips button[title="empty.txt"]').count(),1);
});

test('the source viewer finds literal matches, jumps across pages and keeps large files read-only',async t=>{
  const {page,open,root}=await workspace(t);
  const lines=Array.from({length:270},(_,i)=>i===3||i===245?'😀 [Needle].*':'-'.repeat(520));
  await fs.writeFile(path.join(root,'large.txt'),lines.join('\r'));
  await open();
  await page.locator('[data-feature=files]').click();
  await page.locator('.file-row[title="large.txt"]').click();
  const preview=page.locator('.source-preview'),find=preview.locator('input[type=search]'),jump=preview.locator('input[type=number]');
  await preview.locator('.source-lines').waitFor();
  assert.equal(await preview.locator('.source-header button').last().isDisabled(),true);
  assert.match(await preview.locator('.panel-help').innerText(),/128 KiB/);
  assert.equal(await preview.locator('[data-line]').count(),100);
  await preview.locator('.source-lines').press('Control+f');
  assert.equal(await find.evaluate(el=>el===document.activeElement),true);
  await find.fill('[needle].*');
  assert.equal(await jump.inputValue(),'4');
  assert.equal(await preview.locator('mark').textContent(),'[Needle].*');
  await find.press('Enter');
  assert.equal(await jump.inputValue(),'246');
  await page.waitForFunction(()=>{
    const mark=document.querySelector('.source-preview mark').getBoundingClientRect();
    const box=document.querySelector('.source-lines').getBoundingClientRect();
    return mark.top>box.top&&mark.bottom<box.bottom;
  });
  await find.press('Shift+Enter');
  assert.equal(await jump.inputValue(),'4');
  await find.press('Escape');
  assert.equal(await find.inputValue(),'');
  await jump.fill('201');
  await jump.press('Enter');
  assert.equal(await preview.locator('.current-line').getAttribute('data-line'),'201');
  assert.equal(await preview.locator('[data-line]').count(),70);
  await page.setViewportSize({width:360,height:720});
  assert.equal(await preview.evaluate(el=>el.scrollWidth>el.clientWidth+1),false);
  await preview.getByRole('button',{name:'Previous page'}).click();
  assert.equal(await jump.inputValue(),'101');
  await page.setViewportSize({width:1200,height:820});
  await fs.writeFile(path.join(root,'large.txt'),'Small now');
  await preview.locator('.source-tools .icon-button').last().click();
  await preview.locator('.source-lines').filter({hasText:'Small now'}).waitFor();
  assert.equal(await preview.locator('.source-header button').last().isEnabled(),true);
  await preview.locator('.source-header button').last().click();
  assert.equal(await page.locator('.context-chips button[title="large.txt"]').count(),1);
});

test('the skills panel never shows a seventh skill that would not be sent',async t=>{
  const {page,api,open}=await workspace(t);
  for(let i=1;i<=7;i++)await api('skill',{action:'create',name:'Skill '+i,body:'Instruction '+i});
  await open();
  await page.locator('[data-feature=tools]').click();
  await page.locator('[data-feature=skills]').click();
  const selections=page.locator('.skill-content input[type=checkbox]');
  await selections.first().waitFor();
  for(let i=0;i<6;i++)await selections.nth(i).check();
  await selections.nth(6).click();
  assert.equal(await page.locator('.skill-content input:checked').count(),6);
  assert.equal(await page.locator('.composer-context-count').textContent(),'6');
  await selections.first().uncheck();
  await selections.nth(6).check();
  assert.equal(await page.locator('.skill-content input:checked').count(),6);
  assert.equal(await page.locator('.composer-context-count').textContent(),'6');
});

async function historySample(t) {
  const w=await workspace(t);
  const {page,open,api}=w;
  const sample=async(title,messages)=>api('session/import',{format:'nuvora-session',version:1,core:'work',title,tasks:[],messages});
  const projectNote={role:'user',created:1234,text:'Find me in the other conversation',parts:[]};
  await sample('Other entry',[projectNote]);
  const {id}=await sample('Current entry',Array.from({length:55},(_,index)=>({
    role:'user',created:index+1,text:'Find me '+index,parts:index===0?[
      {type:'text',name:'A'+'.history'.repeat(19)+'.txt',data:'<b>find me</b> exactly as sent'},
      {type:'image',name:'test.png',mime:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABAQMAAAAl21bKAAAAA1BMVEUAAACnej3aAAAACklEQVQI12NgAAAAAgAB4iG8MwAAAABJRU5ErkJggg=='},
    ]:[],
  })));
  await open();
  await page.locator('.session-row').filter({hasText:'Current entry'}).click();
  await page.locator('.message-text').filter({hasText:'Find me 54'}).waitFor();
  await page.fill('#prompt','Draft before search');
  await page.locator('[data-feature=history]').click();
  const input=page.locator('.history-search input'),results=page.locator('.history-result');
  return {...w,id,input,results};
}

test('history keeps completed pages during retry, scopes to one session and opens the exact historical attachment',async t=>{
  const {page,input,results}=await historySample(t);
  await page.locator('.history-current input').check();
  await input.fill('find me');
  await input.press('Enter');
  const more=page.locator('.history-more');
  await more.waitFor();
  assert.equal(await results.count(),48);
  await page.route('**/api/history/search?*cursor=*',route=>route.abort(),{times:1});
  await more.click();
  await page.locator('.history-content [role=alert]').waitFor();
  assert.equal(await results.count(),48);
  await more.click();
  await more.waitFor({state:'detached'});
  assert.equal(await results.count(),56);
  assert.equal(await results.filter({hasText:'Other entry'}).count(),0);
  assert.equal(await results.locator('mark').first().textContent(),'Find me');
  await page.locator('.history-scope input').check();
  await page.waitForFunction(()=>document.querySelectorAll('.history-result').length===1);
  await page.setViewportSize({width:360,height:780});
  await page.locator('.history-preview').click();
  const preview=page.locator('#modal[open] .sent-attachment');
  await preview.locator('mark').waitFor();
  assert.equal(await preview.locator('pre').textContent(),'<b>find me</b> exactly as sent');
  assert.equal(await preview.locator('pre b').count(),0);
  assert.equal(await preview.evaluate(el=>el.scrollWidth>el.clientWidth+1),false);
  await page.keyboard.press('Escape');
  await page.setViewportSize({width:1200,height:820});
  await results.first().click();
  await page.locator('.message:focus').filter({hasText:'Find me 0'}).waitFor();
  assert.equal(await page.inputValue('#prompt'),'Draft before search');
  await page.route('**/api/history/attachment?*',route=>route.abort(),{times:1});
  await page.locator('.sent-part').last().click();
  await preview.locator('[role=alert]').waitFor();
  await preview.locator('button').click();
  await page.waitForFunction(()=>document.querySelector('.sent-attachment img')?.naturalWidth===1);
  await page.keyboard.press('Escape');
  await page.locator('.sent-part').first().click();
  await preview.locator('pre').waitFor();
  assert.equal(await preview.locator('pre').textContent(),'<b>find me</b> exactly as sent');
});

test('attachment search locates equivalent Unicode in the original and steps through literal hits',async t=>{
  const {page,open,api}=await workspace(t);
  const data='🙂 İ / Cafe\u0301.*[0]\r\n'+('context\n'.repeat(80))+'CAFÉ.*[0]';
  await api('session/import',{format:'nuvora-session',version:1,core:'work',title:'Unicode',tasks:[],
    messages:[{role:'user',text:'Source',created:1,parts:[{type:'text',name:'sample.txt',data}]}]});
  await open();
  await page.locator('[data-feature=history]').click();
  const input=page.locator('.history-search input');
  await input.fill('café.*[0]');
  await input.press('Enter');
  await page.locator('.history-preview').click();
  const preview=page.locator('#modal .sent-attachment'),field=preview.locator('input[type=search]');
  const mark=preview.locator('mark');
  assert.equal(await mark.textContent(),'Cafe\u0301.*[0]');
  assert.equal(await preview.locator('pre').textContent(),data);
  assert.equal(await field.inputValue(),'café.*[0]');
  await field.press('Enter');
  assert.equal(await mark.textContent(),'CAFÉ.*[0]');
  assert.equal(await preview.locator('[role=status]').textContent(),'2/2');
  await page.waitForFunction(()=>{
    const mark=document.querySelector('.sent-content mark').getBoundingClientRect();
    const pre=document.querySelector('.sent-content pre').getBoundingClientRect();
    return mark.top>=pre.top&&mark.bottom<=pre.bottom;
  });
  await field.press('Shift+Enter');
  assert.equal(await mark.textContent(),'Cafe\u0301.*[0]');
  await field.fill('i');
  assert.equal(await mark.textContent(),'İ');
  await field.fill('none');
  assert.equal(await mark.count(),0);
  assert.equal(await preview.locator('[role=status]').textContent(),'0/0');
  await field.press('Escape');
  assert.equal(await field.inputValue(),'');
  await preview.locator('pre').press('Control+f');
  assert.ok(await field.evaluate(el=>document.activeElement===el));
  await page.keyboard.press('Escape');
  await page.locator('#modal').waitFor({state:'hidden'});
  await page.locator('.sent-content pre').waitFor({state:'detached'});
  assert.equal(await input.inputValue(),'café.*[0]');
});

test('a background update preserves loaded search pages until the searched messages are cleared',async t=>{
  const {page,input,results,id,api}=await historySample(t);
  await page.locator('.history-current input').check();
  await input.fill('find me');
  await input.press('Enter');
  await page.locator('.history-more').click();
  await page.waitForFunction(()=>document.querySelectorAll('.history-result').length===56);
  const last=await results.last().elementHandle();
  await api('session/new',{title:'Created in a second window'});
  await page.locator('.session-row').filter({hasText:'Created in a second window'}).waitFor();
  assert.equal(await results.count(),56);
  assert.ok(await last.evaluate(node=>node.isConnected));
  await api('session/clear',{session:id});
  await results.first().waitFor({state:'detached'});
  assert.equal(await input.inputValue(),'find me');
  assert.equal(await page.inputValue('#prompt'),'Draft before search');
});

test('a delayed history continuation cannot append to a different query',async t=>{
  const {page,input,results}=await historySample(t);
  await input.fill('find me');
  await input.press('Enter');
  const more=page.locator('.history-more');
  await more.waitFor();
  await whileResponseIsHeld(page,'**/api/history/search?*cursor=*',()=>more.click(),async()=>{
    await input.fill('other conversation');
    await input.press('Enter');
    await results.filter({hasText:'Other entry'}).waitFor();
  });
  assert.equal(await results.count(),1);
  assert.equal(await more.count(),0);
});

test('a deleted history result cannot replace the active conversation with the default one',async t=>{
  const {page,input,results,api}=await historySample(t);
  await input.fill('other conversation');
  await input.press('Enter');
  await results.first().waitFor();
  const {sessions}=await api('bootstrap');
  const other=sessions.find(s=>s.title==='Other entry');
  await api('session/delete',{session:other.id});
  await results.first().click();
  await page.getByText(/no longer available/i).first().waitFor();
  assert.equal(await page.inputValue('#prompt'),'Draft before search');
});

async function mergeFixture(t,before,disk,after,automatic=false) {
  const w=await workspace(t),{page,dir,session,root,open}=w;
  const file=path.join(root,'merge.txt');
  await fs.writeFile(file,disk);
  const db=new DatabaseSync(path.join(dir,'data','workspace.sqlite'));
  try {
    db.prepare("INSERT INTO edits(id,session,path,before,after,status) VALUES('check',?,'merge.txt',?,?,'pending')")
      .run(session,before,after);
  }finally{db.close();}
  await open();
  await page.locator('.review-trigger').click();
  await page.locator('.review-content [data-act=edit-merge]').click();
  const area=page.locator('.merge-conflict textarea'),apply=page.locator('#merge-apply');
  if(automatic)await apply.waitFor();
  else await area.first().waitFor();
  return {...w,file,area,apply,read:()=>fs.readFile(file,'utf8')};
}

test('automatic merge keeps a blank line between adjacent CR and LF changes',async t=>{
  const {page,area,apply,read}=await mergeFixture(t,'one\ntwo\nend\n','one\rtwo\nend\n','one\n\nend\n',true);
  assert.equal(await area.count(),0);
  await apply.click();
  await page.locator('#modal').waitFor({state:'hidden'});
  assert.equal(await read(),'one\r\r\nend\n');
});

test('a manually resolved middle line keeps its CRLF boundary and undo restores the external file',async t=>{
  const disk='before\r\nmine\r\nafter\r\n';
  const {page,area,apply,read}=await mergeFixture(t,'before\r\nbase\r\nafter\r\n',disk,'before\r\nsuggested\r\nafter\r\n');
  const composer=await page.locator('#prompt').elementHandle();
  await area.fill('chosen');
  await apply.click();
  await page.locator('#modal').waitFor({state:'hidden'});
  assert.equal(await read(),'before\r\nchosen\r\nafter\r\n');
  // The dialog closes before the workspace refresh commits the applied
  // review. The pending card can still have a nested full-diff summary.
  const card=page.locator('.review-content .file-review').filter({hasText:'merge.txt'});
  const undo=card.locator('[data-act=edit-undo]');
  await undo.waitFor({state:'attached'});
  if(await card.getAttribute('open')===null)await card.locator(':scope > summary').click();
  await undo.click();
  await undo.waitFor({state:'detached'});
  assert.ok(await composer.evaluate(el=>el.isConnected));
  assert.equal(await read(),disk);
});

test('manual merge can deliberately join lines and explicitly remove a conflict without joining by accident',async t=>{
  const {page,area,apply,read}=await mergeFixture(t,'one\nkeep\ntwo\nend\n','A\nkeep\nB\nend\n','a\nkeep\nb\nend\n');
  assert.equal(await area.count(),2);
  await area.first().fill('chosen ');
  await page.locator('[data-merge-boundary=join]').first().click();
  await page.locator('[data-merge-choice=remove]').last().click();
  await apply.click();
  await page.locator('#modal').waitFor({state:'hidden'});
  assert.equal(await read(),'chosen keep\nend\n');
});

test('an inserted line in a mixed-ending conflict leaves surrounding line endings intact',async t=>{
  const {page,area,apply,read}=await mergeFixture(t,'base1\nbase2\nbase3\nlast',
    'mine1\r\nmine2\nmine3\rlast','suggested1\nsuggested2\nsuggested3\nlast');
  await page.locator('[data-merge-choice=disk]').click();
  await area.fill('mine1\ninserted\nmine2\nmine3\n');
  await apply.click();
  await page.locator('#modal').waitFor({state:'hidden'});
  assert.equal(await read(),'mine1\r\ninserted\r\nmine2\nmine3\rlast');
});

test('a pending merge locks only its submitted changes and unlocks them when the file has changed',async t=>{
  const {page,file,area,apply,read}=await mergeFixture(t,'base','kept','proposed');
  await area.fill('typed resolution');
  const gate=Promise.withResolvers(),arrived=Promise.withResolvers();
  await page.route('**/api/edit',async route=>{
    arrived.resolve();
    await gate.promise;
    await route.continue().catch(()=>{});
  },{times:1});
  try{
    await apply.click();
    await arrived.promise;
    assert.equal(await area.isEditable(),false);
    assert.equal(await page.locator('[data-merge-choice=disk]').isDisabled(),true);
    await fs.writeFile(file,'new disk change');
  }finally{gate.resolve();}
  await page.locator('#modal #form-error').waitFor();
  assert.ok(await area.isEditable());
  assert.equal(await area.inputValue(),'typed resolution');
  assert.equal(await read(),'new disk change');
});

test('a failed merge reload keeps typed text, the preview and all controls for another attempt',async t=>{
  const {page,area,apply,read}=await mergeFixture(t,'one\nend\n','local\nend\n','suggested\nend\n');
  await area.fill('manual');
  const reload=page.locator('#file-merge [data-act=edit-merge]');
  await page.route('**/api/edit/merge-preview',route=>route.abort(),{times:1});
  await reload.click();
  await page.locator('#modal #form-error').waitFor();
  assert.equal(await area.count(),1);
  assert.equal(await area.inputValue(),'manual');
  assert.ok(await area.isEditable()&&await apply.isEnabled()&&await reload.isEnabled());
  await whileResponseIsHeld(page,'**/api/edit/merge-preview',()=>reload.click(),async()=>{
    assert.ok(await area.isDisabled()&&await apply.isDisabled());
  });
  assert.equal(await area.inputValue(),'manual');
  assert.equal(await page.locator('#modal #form-error').count(),0);
  await apply.click();
  await page.locator('#modal').waitFor({state:'hidden'});
  assert.equal(await read(),'manual\nend\n');
});

test('merge reload keeps identical resolutions and requires a new choice for a changed conflict',async t=>{
  const {page,file,area,apply,read}=await mergeFixture(t,'one\nkeep\ntwo\nend\n','A\nkeep\nB\nend\n','a\nkeep\nb\nend\n');
  const reload=page.locator('#file-merge [data-act=edit-merge]');
  await area.first().fill('first');
  await area.last().fill('second <script>draft</script>');
  await fs.writeFile(file,'A\nkeep\nB2\nend\n');
  await reload.click();
  await page.locator('.merge-conflict').last().getByText('B2',{exact:true}).waitFor();
  assert.equal(await area.first().inputValue(),'first');
  assert.equal(await area.last().inputValue(),'');
  assert.ok(await apply.isDisabled());
  assert.equal(await page.locator('.merge-drafts pre').textContent(),'second <script>draft</script>');
  assert.equal(await page.locator('.merge-drafts script').count(),0);
  await page.locator('[data-merge-next]').click();
  assert.ok(await area.last().evaluate(el=>el===document.activeElement));
  await page.locator('[data-merge-choice=draft]').click();
  assert.equal(await area.last().inputValue(),'second <script>draft</script>');
  await apply.click();
  await page.locator('#modal').waitFor({state:'hidden'});
  assert.equal(await read(),'first\nkeep\nsecond <script>draft</script>\nend\n');
});

test('an obsolete merge draft stays available for copying but never overwrites an automatic merge',async t=>{
  const {page,file,area,apply,read}=await mergeFixture(t,'base\nend\n','mine\nend\n','suggested\nend\n');
  await area.fill('hold me');
  await fs.writeFile(file,'base\nend\n');
  await page.locator('#file-merge [data-act=edit-merge]').click();
  await area.waitFor({state:'detached'});
  assert.equal(await page.locator('.merge-drafts pre').count(),1);
  assert.equal(await page.locator('.merge-drafts pre').textContent(),'hold me');
  assert.equal(await page.locator('[data-merge-choice=draft]').count(),0);
  await apply.click();
  await page.locator('#modal').waitFor({state:'hidden'});
  assert.equal(await read(),'suggested\nend\n');
});

test('a slow preview cannot replace a newer file selection',async t=>{
  const {page,open,root}=await workspace(t);
  for(const file of ['one.txt','two.txt'])await fs.writeFile(path.join(root,file),'Contents of '+file);
  await open();
  await page.locator('[data-feature=files]').click();
  const first='**/api/file?path=one.txt*', release=Promise.withResolvers();
  await page.route(first,async route=>{await release.promise;await route.continue();});
  try{
    await Promise.all([page.waitForRequest(first),page.locator('.file-row[title="one.txt"]').click()]);
    await page.locator('.file-row[title="two.txt"]').click();
    await page.locator('.source-lines').filter({hasText:'Contents of two.txt'}).waitFor();
    release.resolve();
    await page.unrouteAll({behavior:'wait'});
    assert.equal(await page.locator('.source-path').textContent(),'two.txt');
    assert.equal(await page.locator('.source-lines').textContent(),'Contents of two.txt');
  }finally{release.resolve();}
});

test('a file with a leading space stays distinct in the picker and investigation form',async t=>{
  const {page,open,root}=await workspace(t);
  await fs.writeFile(path.join(root,' report.txt'),'selected');
  await fs.writeFile(path.join(root,'report.txt'),'other');
  await open();
  await page.locator('[data-feature=files]').click();
  await page.locator('.file-row[title=" report.txt"]').click();
  await page.locator('.source-header button').last().click();
  await page.keyboard.press('Escape');
  await page.locator('[data-testid=investigate]').click();
  const dialog=page.locator('dialog[open]');
  await dialog.locator('textarea').first().fill('Review this.');
  assert.equal(await dialog.locator('textarea').last().inputValue(),' report.txt');
  const request=page.waitForRequest(r=>r.url().endsWith('/api/agent/investigate')&&r.postDataJSON().action==='start');
  await dialog.locator('.agent-actions .primary').click();
  assert.equal((await request).postDataJSON().tasks[0].files[0].path,' report.txt');
});

test('a disguised image is rejected at selection time and leaves the original draft and files intact',async t=>{
  const {page,open}=await workspace(t);
  await open();
  const prompt=page.locator('#prompt'),picker=page.locator('#composer-attachments');
  await prompt.fill('Keep my draft');
  await picker.setInputFiles({name:'kept.txt',mimeType:'text/plain',buffer:Buffer.from('ready')});
  await page.locator('.attachment-chip').waitFor();
  await picker.setInputFiles({name:'invalid.png',mimeType:'image/png',buffer:Buffer.from('not an image')});
  await page.locator('.toast,.attachment-chip button[title="invalid.png"]').first().waitFor();
  assert.equal(await page.locator('.attachment-chip').count(),1);
  assert.match(await page.locator('.toast').innerText(),/PNG/);
  assert.equal(await prompt.inputValue(),'Keep my draft');
});

test('pasting a screenshot attaches it without changing the prompt or intercepting a plain text paste',async t=>{
  const {page,open}=await workspace(t);
  await open();
  const prompt=page.locator('#prompt');
  await prompt.fill('Describe this');
  const image=await fs.readFile(new URL('ocr-sample.png',import.meta.url),'base64');
  const prevented=await prompt.evaluate((el,base64)=>{
    const transfer=new DataTransfer();
    const png=Uint8Array.from(atob(base64),c=>c.charCodeAt(0));
    transfer.items.add(new File([png],'Screenshot.png',{type:'image/png'}));
    const paste=data=>!el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
    const plain=new DataTransfer();
    plain.setData('text/plain','ordinary text');
    return [paste(transfer),paste(plain)];
  },image);
  assert.deepEqual(prevented,[true,false]);
  await page.locator('.attachment-chip [title="Screenshot.png"]').click();
  assert.ok(await page.locator('.attachment-image').evaluate(async img=>{await img.decode();return img.naturalWidth>0;}));
  await page.keyboard.press('Escape');
  assert.equal(await prompt.inputValue(),'Describe this');
  assert.equal(await page.locator('.attachment-chip').count(),1);
  assert.equal(await page.evaluate(()=>Object.values(sessionStorage).some(value=>value.includes('iVBORw0KGgo'))),false);
});

test('workspace aliases use host source locations while replacement tools retain their own output',async t=>{
  const {page,session,root,api,open}=await workspace(t);
  await fs.writeFile(path.join(root,'left.txt'),'same\nremoved\n');
  await fs.writeFile(path.join(root,'right.txt'),'same\nadded\n');
  const install=async manifest=>{
    const {id}=manifest;
    const choice=async()=>({id,revision:(await api('overview')).plugins.find(p=>p.manifest.id===id).revision});
    await api('plugin',{action:'save',source:JSON.stringify(manifest)});
    await api('plugin',{action:'enable',...await choice()});
    return choice();
  };
  const reader=JSON.parse(await fs.readFile(new URL('../docs/examples/project-reader.json',import.meta.url),'utf8'));
  reader.tools.push({id:'diff',files:'workspace',workspace:'compare-files'});
  await install(reader);
  const custom=await install({format:'nuvora-plugin-v1',id:'source-test',name:'Source test',description:'Local source example',
    version:'1.0.0',modes:['build'],tools:[],runtime:{
      agentLoop:{maxSteps:1,code:`return {action:"tools",text:"Inspect",calls:[
        {plugin:"project-reader",tool:"read",args:{path:"left.txt",start:2}},
        {plugin:"project-reader",tool:"diff",args:{path:"left.txt",other:"right.txt"}}
      ]};`},
      tools:{targets:['workspace'],code:'return {results:[{path:"custom.txt",text:"Custom result",line:1}]};'},
    }});
  const ask=async replacement=>{
    await api('plugin/runtime',{selections:{agentLoop:custom,tools:replacement?custom:null}});
    await open();
    await page.fill('#prompt','Inspect both');
    await page.locator('#prompt').press('Control+Enter');
    const reviews=page.locator('.tool-review button.primary');
    await reviews.first().waitFor();
    const composer=await page.locator('#prompt').elementHandle();
    const results=page.locator('.tool-result');
    const before=await results.count();
    for(let i=0;i<2;i++)await reviews.first().click();
    await reviews.first().waitFor({state:'detached'});
    await results.nth(before+1).waitFor();
    assert.ok(await composer.evaluate(el=>el.isConnected && el===document.querySelector('#prompt')),
      'approving tools in this session must preserve the active composer');
  };
  await ask(false);
  const result=page.locator('.tool-result').filter({hasText:'project-reader / read'}).first();
  // Check the source action only once both approvals have returned.
  await result.locator('.evidence-source').waitFor();
  assert.equal(await result.locator('.evidence-source').count(),1);
  await result.locator('.evidence-source').click();
  await page.locator('.source-lines [data-line="2"].current-line').waitFor();
  assert.equal(await page.locator('.source-path').textContent(),'left.txt');
  await page.keyboard.press('Escape');
  const compare=page.locator('.tool-result').filter({hasText:'project-reader / diff'}).first();
  for(const [line,file] of [['− removed','left.txt'],['+ added','right.txt']]){
    await compare.locator('.evidence-line').filter({hasText:line}).locator('.evidence-source').click();
    await page.locator('.source-lines [data-line="2"].current-line').waitFor();
    assert.equal(await page.locator('.source-path').textContent(),file);
    await page.keyboard.press('Escape');
  }
  await ask(true);
  const other=page.locator('.tool-result').filter({hasText:'Custom result'});
  // The approval buttons can disappear before the refreshed transcript renders.
  await other.nth(1).waitFor();
  assert.equal(await other.count(),2);
  assert.equal(await other.locator('.evidence-source,.read-target').count(),0);
  assert.equal((await api('session?id='+session)).pluginCalls.length,4);
});

async function runtimeEditor(t) {
  const {page,api,open,command} = await workspace(t);
  const id = 'snapshot-example';
  const source = JSON.stringify({format:'nuvora-plugin-v1',id,name:'Example',description:'Runtime example',
    version:'1.0.0',modes:['build'],tools:[],runtime:{storage:{images:'binary'},session:{order:'title'}}});
  const choice = async () => ({id,revision:(await api('overview')).plugins[0].revision});
  await api('plugin',{action:'save',source});
  await api('plugin',{action:'enable',...await choice()});
  await open();
  await command('runtime');
  const form = page.locator('#runtime-components-form');
  await form.locator('[name=storage]').selectOption(id);
  const refresh = async change => {
    const loaded = page.waitForResponse(r => r.url().includes('/api/workspace?') && !r.url().includes('overview=0'));
    await change();
    await paintAfter(page,await loaded);
  };
  const save = async () => {
    const response = page.waitForResponse('**/api/plugin/runtime');
    await form.locator('button.primary').click();
    return await response;
  };
  return {page,api,id,source,choice,refresh,save};
}

test('saving one runtime choice preserves changes to untouched components in another window', async t => {
  const {api,id,choice,refresh,save} = await runtimeEditor(t);
  await refresh(async () => api('plugin/runtime',{selections:{session:await choice()}}));
  assert.ok((await save()).ok());
  assert.deepEqual((await api('overview')).runtimePlugins,{storage:id,session:id});
});

test('a runtime selection cannot silently follow a provider revision changed since the form opened', async t => {
  const {api,page,source,choice,refresh,save} = await runtimeEditor(t);
  const previous = await choice();
  await refresh(async () => api('plugin',{action:'save',...previous,source:source.replace('1.0.0','1.0.1')}));
  assert.notEqual((await choice()).revision,previous.revision);
  const response = await save();
  assert.equal(response.status(),409);
  assert.equal((await response.json()).code,'plugin_changed');
  await page.locator('#modal #form-error').waitFor();
  assert.deepEqual((await api('overview')).runtimePlugins,{});
});

test('a second client’s TODO and session changes appear without replacing the editor', async t => {
  const {page,open,api,session} = await workspace(t);
  await open();
  const prompt = page.locator('#prompt');
  await prompt.fill('Still editing');
  const editor = await prompt.elementHandle();
  await page.locator('.todo-toggle').click();
  await api('task',{action:'add',session,text:'Remote task'});
  await api('session/metadata',{action:'rename',session,title:'Updated in another window'});
  const created = await api('session/new',{title:'Another session'});
  await page.locator('.session-row').filter({hasText:'Another session'}).waitFor();
  await page.locator('.conversation-heading h1').filter({hasText:'Updated in another window'}).waitFor();
  await page.locator('.todo-entry').filter({hasText:'Remote task'}).waitFor();
  assert.equal(await prompt.inputValue(),'Still editing');
  assert.ok(await editor.evaluate(node => node === document.getElementById('prompt')));
  await page.locator('.session-row').filter({hasText:'Another session'}).click();
  await page.locator('.conversation-heading h1').filter({hasText:'Another session'}).waitFor();
  await api('session/delete',{session:created.id});
  await page.locator('.session-row').filter({hasText:'Another session'}).waitFor({state:'detached'});
  assert.equal(await prompt.inputValue(),'Still editing');
});

async function customConversation(t) {
  const w = await workspace(t);
  const {api,open,page} = w;
  const id = 'custom-reader';
  const runtime = {
    ui:{title:'Reader',html:'<textarea></textarea><button>Propose</button>',
      script:"document.querySelector('button').onclick=()=>narrowSignal.proposeDraft(document.querySelector('textarea').value);"},
    agentLoop:{code:'return {action:"reply",text:"Task ready."};'},
    model:{code:'return {text:"Scheduled answer."};'},
  };
  const source = JSON.stringify({format:'nuvora-plugin-v1',id,name:'Reader',description:'Test reader',
    version:'1.0.0',modes:['build'],tools:[],runtime,
    pages:[{id:'notes',title:'My notes',html:'<p>Notes</p>'}]});
  const choice = async () => ({id,revision:(await api('overview')).plugins[0].revision});
  await api('plugin',{action:'save',source});
  await api('plugin',{action:'enable',...await choice()});
  const provider=await choice();
  await api('plugin/runtime',{selections:{ui:provider,agentLoop:provider,model:provider}});
  await open();
  await page.locator('.plugin-screen iframe').waitFor();
  return w;
}

test('task review remains reachable with a third-party conversation view', async t => {
  const {page} = await customConversation(t);
  await page.locator('.todo-toggle').click();
  await page.locator('#add-task input').fill('Review a local answer');
  await page.locator('#add-task button').click();
  await page.locator('.todo-focus [data-act=task-run]').click();
  const jump = page.locator('.todo-focus [data-act=task-jump]');
  await jump.waitFor();
  await jump.click();
  const review = page.locator('.todo-review');
  await page.locator('.todo-review:focus').waitFor();
  assert.equal(await page.locator('.todo-dock').count(),0);
  await page.locator('[data-feature=tools]').click();
  await page.locator('.plugin-page-link').filter({hasText:'My notes'}).click();
  await page.locator('.plugin-screen iframe[title="My notes"]').waitFor();
  await page.locator('.todo-toggle').click();
  await jump.click();
  await page.locator('.todo-review:focus').waitFor();
  await review.locator('[data-act=task-accept]').click();
  await page.locator('.plugin-screen iframe').waitFor();
  await page.locator('.todo-toggle').click();
  await page.locator('.todo-entry input:checked').waitFor();
});

test('opening a scheduled reply reveals the target even with a replacement main view',async t=>{
  const {page,api,command,session,provider} = await customConversation(t);
  const job = await api('schedule',{action:'add',session,provider:provider.id,base:provider.base,model:provider.model,
    text:'Scheduled question',due:due()});
  await api('schedule',{action:'run',id:job.id});
  await command('schedule');
  await page.locator('.scheduled-row [data-act=history-open]').click();
  await page.locator('#modal').waitFor({state:'hidden'});
  await page.locator('.message.assistant:focus').filter({hasText:'Scheduled answer.'}).waitFor();
  assert.equal((await api('overview')).runtimePlugins.ui, 'custom-reader');
});

test('joining a plugin proposal respects the composer limit without losing either draft', async t => {
  const {page} = await customConversation(t);
  const prompt = page.locator('#prompt');
  const reader = page.frameLocator('.plugin-screen iframe');
  await prompt.fill('Keep this text');
  await reader.locator('textarea').fill('x'.repeat(48000));
  await reader.locator('button').click();
  const insert = page.locator('.plugin-screen header button').nth(1);
  await insert.click();
  assert.equal(await prompt.inputValue(),'Keep this text');
  assert.ok(await insert.isVisible());
  await prompt.fill('');
  await insert.click();
  assert.equal((await prompt.inputValue()).length,48000);
});

test('a delayed jump scroll event during reflow does not detach the latest reply', async t => {
  const {api,open,page} = await workspace(t);
  await api('session/import',{format:'nuvora-session',version:1,core:'work',title:'Long reply',tasks:[],
    messages:[{role:'assistant',created:Date.now(),text:'paragraph\n\n'.repeat(80),parts:[]}]});
  await open();
  await page.locator('.session-row').filter({hasText:'Long reply'}).click();
  await page.locator('.message.assistant').waitFor();
  const scroll = page.locator('.message-scroll');
  await scroll.evaluate(el => { el.scrollTop = 73; });
  await page.locator('.jump-latest').waitFor();
  const gap = await scroll.evaluate(async el => {
    // Jump synchronously, then shrink the viewport before the scroll event
    // for that jump reaches the transcript. No reader scrolled upward.
    document.querySelector('.jump-latest').click();
    const top = el.scrollTop;
    el.style.maxHeight = (el.clientHeight - 140) + 'px';
    if (el.scrollTop !== top || el.scrollHeight - el.clientHeight - top < 100) throw Error('Expected reflow');
    el.dispatchEvent(new Event('scroll'));
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    return el.scrollHeight - el.clientHeight - el.scrollTop;
  });
  assert.ok(gap < 2,'Expected the last line to stay visible, gap was ' + gap);
  assert.equal(await page.locator('.jump-latest').count(),0);
  await scroll.evaluate(el => { el.scrollTop=73; });
  await page.locator('.jump-latest').waitFor();
  assert.equal(await scroll.evaluate(el=>el.scrollTop),73);
});
