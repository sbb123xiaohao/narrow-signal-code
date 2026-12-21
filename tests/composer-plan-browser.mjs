import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startServer } from '../dist/server/http.js';
import { knownPreferences } from './browser-preferences.mjs';

// No real plan, network calls or credentials. Start with a login but no saved model.
const dir=await fs.mkdtemp(path.join(os.tmpdir(),'composer-plan-'));
const service=await startServer({dir});
const executablePath=process.env.NUVORA_CHROMIUM;
const browser=await chromium.launch(executablePath?{executablePath}:{channel:'chrome'});
const waiting=Promise.withResolvers(),started=Promise.withResolvers();
try {
  const page=await browser.newPage({viewport:{width:390,height:710},reducedMotion:'reduce'});
  page.setDefaultTimeout(9000);
  const errors=[],writes=[],catalogs=[],sends=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('request',req=>{if(req.url().endsWith('/api/prompt'))sends.push(req.url());});
  await knownPreferences(page);
  await page.addInitScript(()=>localStorage.setItem('nuvora.locale','en'));
  const accounts=['Personal','Work','Paused','Signed out'].map((label,i)=>({
    id:crypto.randomUUID(),label,sharing:i<3,signedIn:i<3,quotaPaused:i===2,
  }));
  let stalled=true,fail=true;
  await page.route('**/api/chatgpt-plan',async route=>{
    if(route.request().method()==='GET')return route.fulfill({json:{accounts}});
    const {account,action}=route.request().postDataJSON();
    assert.equal(action,'models');
    catalogs.push(account);
    if(stalled){
      stalled=false;
      started.resolve();
      await waiting.promise;
      await route.fulfill({json:{models:[{name:'Stale',slug:'stale'}]}}).catch(()=>{});
      return;
    }
    if(fail){
      fail=false;
      return route.fulfill({status:504,json:{code:'chatGptModelsTimeout'}});
    }
    return route.fulfill({json:{models:[{slug:'unrelated',name:'Other'},
      {slug:'test-sol',name:'Test Sol',context:120000,supportedEfforts:['low','high']}]}});
  });
  let reject=true;
  await page.route('**/api/settings',route=>{
    const write=route.request().postDataJSON();
    writes.push(write);
    if(reject){reject=false;return route.fulfill({status:403,json:{code:'chatgpt_scope'}});}
    const provider={...write.provider,hasKey:true,planLabel:accounts[1].label};
    const paused={...provider,id:'paused-model',model:'test',planAccount:accounts[2].id,planLabel:accounts[2].label,hasKey:false};
    return route.fulfill({json:{active:write.active,providers:[provider,paused]}});
  });
  await page.goto(service.address+'/daily');
  const draft=page.locator('#prompt'), add=page.locator('.model-add-control');
  const menu=page.locator('.composer-model-menu:popover-open');
  const sources=menu.locator('.composer-model-source');
  const search=menu.locator('.composer-model-search');
  const text='Preserve this draft.';
  await draft.fill(text);
  await add.click();
  await sources.first().waitFor();
  assert.equal(await sources.count(),2);
  assert.deepEqual(catalogs,[]);
  await sources.first().click();
  await started.promise;
  await menu.getByRole('button',{name:'Back',exact:true}).click();
  await sources.nth(1).click();
  await menu.getByRole('alert').waitFor();
  await menu.getByRole('button',{name:'Retry',exact:true}).click();
  await menu.locator('[data-model="test-sol"]').waitFor();
  waiting.resolve();
  await search.fill('test-SOL');
  assert.equal(await menu.locator('.composer-model-option').count(),1);
  await search.press('Control+Enter');
  assert.deepEqual(sends,[]);
  assert.equal(await draft.inputValue(),text);
  await search.press('Enter');
  await add.waitFor();
  await menu.waitFor({state:'hidden'});
  await page.getByRole('button',{name:'Add model',exact:true}).waitFor();
  assert.equal(writes.length,1);
  assert.equal(await draft.inputValue(),text);
  await add.click();
  await sources.nth(1).click();
  await menu.locator('[data-model="test-sol"]').waitFor();
  await search.fill('Test Sol');
  await search.press('ArrowDown');
  await page.keyboard.press('Enter');
  const trigger=page.locator('.model-select:enabled');
  await trigger.waitFor();
  assert.equal(await trigger.locator('.model-name').innerText(),'test-sol');
  assert.deepEqual(catalogs,[accounts[0].id,accounts[1].id,accounts[1].id,accounts[1].id]);
  assert.equal(writes.length,2);
  for(const write of writes){
    assert.equal(write.active,write.provider.id);
    assert.equal(write.provider.planAccount,accounts[1].id);
    assert.equal(write.provider.model,'test-sol');
    assert.equal(write.provider.context,120000);
    assert.equal(write.provider.kind,'chatgpt');
    assert.deepEqual(write.provider.supportedEfforts,['low','high']);
    assert.equal(write.copyKeyFrom,undefined);
    assert.equal(write.rememberKey,undefined);
  }
  await trigger.click();
  // An explicitly requested but paused model must not pick a near match.
  await search.fill('test');
  await menu.locator('[data-model="test"]:disabled').waitFor();
  await search.press('Enter');
  assert.equal(await menu.count(),1);
  assert.equal(writes.length,2);
  await search.fill('no match');
  await search.press('Enter');
  assert.equal(await search.inputValue(),'no match');
  assert.equal(await menu.locator('.composer-model-option').count(),0);
  await search.press('Escape');
  await menu.waitFor({state:'hidden'});
  assert.ok(await trigger.evaluate(button=>button===document.activeElement));
  assert.equal(await draft.inputValue(),text);
  assert.deepEqual(errors,[]);
  assert.deepEqual(sends,[]);
  console.log('Composer login accounts, stale and failed requests, keyboard, model metadata and draft passed.');
}finally{
  waiting.resolve();
  await browser.close();
  await service.close();
  await fs.rm(dir,{recursive:true,force:true});
}
