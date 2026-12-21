import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startServer } from '../dist/server/http.js';
import { interfaceLanguage, knownPreferences, openPreferences } from './browser-preferences.mjs';

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nuvora-pet-'));
const root = path.join(dir, 'A very long project name that needs to fit in the sidebar');
await fs.mkdir(root);
let browser, service;
try {
  service = await startServer({dir, root});
  const executablePath = process.env.NUVORA_CHROMIUM;
  browser = await chromium.launch(executablePath ? {executablePath} : {channel: 'chrome'});
  const page = await browser.newPage({reducedMotion: 'no-preference'});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await knownPreferences(page);
  await page.addInitScript(() => {
    localStorage.setItem('nuvora.pet', 'on');
    localStorage.setItem('nuvora.petFollow', 'on');
    localStorage.setItem('nuvora.intro', 'off');
    localStorage.setItem('nuvora.locale', 'zh');
  });
  page.setDefaultTimeout(10000);
  const api = async (core, route, body) => {
    const response = await fetch(service.address + '/api/' + route, {
      method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
      headers: {'X-Nuvora-Client':'workspace', 'X-Nuvora-Core':core, 'Content-Type':'application/json'},
    });
    assert.ok(response.ok, route);
    return response.json();
  };
  const openPets = async () => {
    await openPreferences(page);
    await page.locator('.preftab[data-v=desktopPet]').click();
    await page.locator('.pet-preview').waitFor();
  };
  const close = async () => {
    await page.keyboard.press('Escape');
    await page.locator('#modal').waitFor({state:'hidden'});
  };
  const go = async core => {
    await page.goto(service.address + '/' + core);
    await page.locator('.pet-button signal-pet').waitFor();
  };
  await page.clock.setFixedTime(new Date(2026,6,2,23,30));
  await go('daily');
  assert.equal(await page.locator('#empty-conversation-title').innerText(),'你好，夜猫子！');
  assert.equal(await page.locator('#launch-greeting').count(),0);
  await page.reload();
  assert.equal(await page.locator('#empty-conversation-title').innerText(),'你要做什么？');
  for (const core of ['work', 'daily']) {
    const {settings} = await api(core, 'bootstrap');
    const provider = {...settings.providers[0], kind:'compatible', base:service.address+'/mock/v1', env:'', model:'long-model-name-'.repeat(6), effort:core==='work'?'max':'xhigh'};
    await api(core, 'settings', {provider, active:provider.id});
    await go(core);
    assert.equal(await page.locator('.composer-effort select').inputValue(),provider.effort);
    const model = page.locator('.model-select');
    assert.equal(await model.locator('.model-name').innerText(),provider.model);
    for (const width of [320, 390, 480, 580, 712, 780, 781, 800, 930, 1010, 1120, 1440]) {
      await page.setViewportSize({width,height:680});
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const issues = await page.evaluate(() => {
        const toolbar = document.querySelector('.composer-bottom');
        const bounds = toolbar.getBoundingClientRect();
        const selectors = '.model-select,select:not(.composer-model-menu *)';
        const controls = toolbar.querySelectorAll('.composer-tools > button,.pet-button,.mode-switch button,.send-button,'+selectors);
        const problems = [];
        for (const el of controls) {
          const r = el.getBoundingClientRect();
          const hit = document.elementFromPoint(r.x+r.width/2, r.y+r.height/2);
          if (!el.contains(hit) || r.width<24 || r.left<bounds.left-1 || r.right>bounds.right+1) problems.push(el.outerHTML.slice(0,90));
          if(el.matches('.mode-switch button') && el.scrollWidth>el.clientWidth+1) problems.push('mode cut off');
        }
        const send = toolbar.querySelector('.send-button').getBoundingClientRect();
        for (const picker of toolbar.querySelectorAll(selectors)) {
          const r = picker.getBoundingClientRect();
          if (Math.abs(r.y+r.height/2-send.y-send.height/2)>1) problems.push('vertical alignment');
          const text = picker.querySelector('selectedcontent');
          if (text && (!text.textContent || text.getBoundingClientRect().right>r.right-10)) problems.push('picker icon');
        }
        const project = document.querySelector('#project-select');
        if (project && project.getBoundingClientRect().right>project.parentElement.getBoundingClientRect().right+1) problems.push('project width');
        return problems;
      });
      assert.deepEqual(issues, [], core+' at '+width);
      if (width===320 || width===390 || width===1440) {
        await model.click();
        const menu = page.locator('.composer-model-menu:popover-open');
        await menu.locator('.composer-model-option[data-provider-id]').first().waitFor();
        const fits = await menu.evaluate(element=>{
          const box=element.getBoundingClientRect();
          return box.left>=-1 && box.top>=-1 && box.right<=innerWidth+1 && box.bottom<=innerHeight+1 &&
            element.scrollWidth<=element.clientWidth+1;
        });
        assert.ok(fits,core+' model menu at '+width);
        await page.keyboard.press('Escape');
        await menu.waitFor({state:'hidden'});
      }
    }
    const chooser = page.waitForEvent('filechooser');
    await page.locator('.attach-trigger').click();
    await (await chooser).setFiles([]);
    await page.locator('.composer-options-trigger').click();
    await page.locator('#composer-options:popover-open').waitFor();
    await page.keyboard.press('Escape');
  }

  await openPreferences(page);
  await page.locator('.preftab[data-v=models]').click();
  await page.locator('#service-model').waitFor();
  for(const width of [1270,701,440,320,820]){
    await page.setViewportSize({width,height:530});
    await page.waitForFunction(()=>{
      const nav=document.querySelector('.prefs-nav').getBoundingClientRect();
      const tab=document.querySelector('.preftab.active').getBoundingClientRect();
      return tab.left>=nav.left-1 && tab.right<=nav.right+1 && tab.top>=nav.top-1 && tab.bottom<=nav.bottom+1;
    });
    assert.ok(await page.locator('.prefpage').evaluate(el=>el.scrollWidth<=el.clientWidth+1),'long model name at '+width);
  }
  await close();
  await page.setViewportSize({width:1440,height:760});
  await openPets();
  assert.equal(await page.locator('[data-act=personal-upload][data-v=pet]').count(), 0);
  await page.locator('[data-act=plugin-pet-example]').click();
  await page.locator('#plugin-import-install button.primary').click();
  await page.locator('[data-act=plugin-enable][data-v=pocket-cat]').click();
  await page.locator('[data-act=plugin-disable][data-v=pocket-cat]').waitFor();
  await page.locator('[data-act=plugin-customize][data-v=pocket-cat]').click();
  await page.locator('#plugin-customization-media [data-act=plugin-customization-upload][data-v=background]').waitFor({state:'attached'});
  assert.equal(await page.locator('[data-act=plugin-customization-upload][data-v=intro]').count(), 1);
  assert.equal(await page.locator('[data-act=plugin-customization-upload][data-v=pet]').count(), 0);
  await close();
  await openPets();
  await page.locator('#pet-frequency').selectOption('rarely');
  assert.equal(await page.evaluate(()=>localStorage.getItem('nuvora.petFrequency')),'rarely');
  const selectedPet=await page.locator('#pet-source').inputValue();
  assert.match(selectedPet,/\.pocket-cat$/);
  await page.locator('.pet-preview signal-pet img').waitFor();
  assert.equal((await api('daily','overview')).themePlugin, '');
  for (const state of ['thinking','done','error','hello','stretch','rest','idle']) {
    await page.locator('[data-act=pet-preview][data-v='+state+']').click();
    const preview = page.locator('.pet-preview signal-pet[data-state='+state+'] img');
    await preview.waitFor();
    assert.equal(await preview.evaluate(img => img.getAnimations().length),1);
    assert.equal(await page.locator('.pet-button signal-pet').getAttribute('data-state'),'idle');
  }
  await page.waitForFunction(() => document.querySelector('.pet-preview img').naturalWidth===128);
  const first = await page.locator('.pet-preview img').evaluate(img => getComputedStyle(img).transform);
  await page.waitForFunction(value => getComputedStyle(document.querySelector('.pet-preview img')).transform!==value,first);
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.waitForFunction(() => document.querySelector('.pet-preview img').getAnimations().length===0);
  await page.emulateMedia({reducedMotion:'no-preference'});
  await close();
  await go('work');
  await page.locator('.pet-button img').waitFor();
  await openPets();
  assert.equal(await page.locator('#pet-source').inputValue(),selectedPet);
  await page.locator('#pet-source').selectOption(':builtin');
  await page.locator('.pet-button .signal-face').waitFor();
  await page.locator('#pet-source').selectOption(selectedPet);
  await page.locator('.pet-button img').waitFor();
  await close();
  await go('daily');
  await page.locator('.pet-button img').waitFor();
  await page.setViewportSize({width:1280,height:850});
  await page.locator('#prompt').fill('Keep the main draft');
  const mainName=await page.locator('.session-row.selected').innerText();
  await page.locator('.sidebar-new:not(.history-shortcut)').click();
  await page.waitForFunction(()=>document.querySelectorAll('.session-row').length===2 && !document.querySelector('#prompt')?.value);
  await page.locator('#prompt').fill('Keep my side draft');
  await page.locator('#composer-attachments').setInputFiles({name:'side.txt',mimeType:'text/plain',buffer:Buffer.from('Only for this session')});
  await page.locator('.attachment-chip').waitFor();
  await page.locator('.pet-button').click();
  await page.locator('[data-act=companion-chat]').click();
  await page.locator('#prompt:focus').waitFor();
  assert.equal(await page.locator('.session-row.selected').innerText(), mainName);
  assert.equal(await page.locator('#prompt').inputValue(),'Keep the main draft');
  assert.equal(await page.locator('.attachment-chip').count(),0);
  assert.equal((await api('daily','bootstrap')).sessions.length,2);
  await page.locator('.session-row:not(.selected)').click();
  await page.locator('.attachment-chip').waitFor();
  assert.equal(await page.locator('#prompt').inputValue(),'Keep my side draft');
  await page.locator('.session-row:not(.selected)').click();
  await page.waitForFunction(()=>document.querySelector('#prompt')?.value==='Keep the main draft');
  await page.locator('.session-row:not(.selected)').click();
  await page.locator('.attachment-chip').waitFor();
  await page.locator('.session-row:not(.selected)').click();
  await page.waitForFunction(()=>document.querySelector('#prompt')?.value==='Keep the main draft');
  const draft = 'Test local error and stop';
  await page.locator('#prompt').fill(draft);
  await page.route('**/api/prompt', route => route.fulfill({status:502, json:{code:'provider_format'}}), {times:1});
  await page.locator('.send-button').click();
  await page.locator('.pet-button signal-pet[data-state=error] img').waitFor();
  assert.equal(await page.locator('#prompt').inputValue(), draft);
  const request = Promise.withResolvers();
  await page.route('**/api/prompt', route => request.resolve(route), {times:1});
  await page.locator('.send-button').click();
  await page.locator('.pet-button signal-pet[data-state=thinking] img').waitFor();
  await page.locator('.stop-button').click();
  await (await request.promise).abort();
  await page.locator('.pet-button signal-pet[data-state=idle] img').waitFor();
  assert.equal(await page.locator('#prompt').inputValue(), draft);
  await page.locator('.pet-button').click();
  const head = page.locator('.companion-portrait .signal-head');
  await head.click();
  await page.locator('.companion-portrait signal-pet[data-state=pat][data-effect=heart]').waitFor();
  assert.ok(['喵～','再摸一下？','是你呀！'].includes(await page.locator('#companion-status').innerText()));
  const box=await head.boundingBox();
  await page.mouse.move(box.x+5,box.y+box.height/2);
  await page.mouse.down();
  await page.mouse.move(box.x+box.width-5,box.y+box.height/2,{steps:5});
  await page.mouse.up();
  await page.locator('.companion-portrait signal-pet[data-state=stroke]').waitFor();
  await head.click({delay:750});
  await page.locator('.companion-portrait signal-pet[data-state=hold]').waitFor();
  await page.locator('[data-act=companion-action][data-v=stretch]').click();
  await page.locator('.companion-portrait signal-pet[data-state=stretch]').waitFor();
  await page.locator('[data-act=companion-action][data-v=rest]').click();
  await page.locator('.companion-portrait signal-pet[data-state=rest]').waitFor();
  await page.locator('[data-act=companion-action][data-v=rest]').click();
  await page.locator('.companion-portrait signal-pet[data-state=idle]').waitFor();
  await close();
  await openPets();
  await page.locator('.pet-plugin-help [data-act=plugin-list]').click();
  await page.locator('[data-act=plugin-disable][data-v=pocket-cat]').click();
  await page.locator('.pet-button .signal-face').waitFor();
  await close();
  await interfaceLanguage(page,'en');
  await openPreferences(page);
  await page.locator('.preftab[data-v=plugins]').click();
  await page.setViewportSize({width:390,height:740});
  const oneLine = async () => {
    const label=page.locator('.plugin-setting > button > span');
    await label.waitFor();
    assert.equal(await label.evaluate(el=>{
      const range=document.createRange();
      range.selectNodeContents(el);
      return range.getClientRects().length;
    }),1,'the plugin action stays on one line in a narrow window');
  };
  await oneLine();
  await page.locator('.plugin-setting [data-act=plugin-enable]').click();
  await page.locator('.plugin-setting [data-act=plugin-disable]:focus').waitFor();
  await oneLine();
  await page.locator('.pet-button img').waitFor();
  await page.locator('.plugin-setting [data-act=plugin-disable]').click();
  await page.locator('.plugin-setting [data-act=plugin-enable]:focus').waitFor();
  await page.locator('.pet-button .signal-face').waitFor();
  await close();
  await go('work');
  await page.setViewportSize({width:520,height:380});
  await page.locator('#prompt').fill('/');
  await page.locator('.slash-menu').waitFor();
  await page.locator('#prompt').press('ArrowUp');
  assert.ok(await page.locator('.slash-menu').evaluate(el=>{
    const menu=el.getBoundingClientRect();
    const last=el.querySelector('[role=option]:last-child');
    const row=last.getBoundingClientRect();
    return menu.top>=document.querySelector('.conversation-heading').getBoundingClientRect().bottom &&
      menu.bottom<=document.querySelector('#composer').getBoundingClientRect().top &&
      last.getAttribute('aria-selected')==='true' && row.top>=menu.top && row.bottom<=menu.bottom;
  }),'shortcuts fit above the input and scroll to the keyboard selection');
  await page.keyboard.press('Escape');
  await page.locator('#prompt').fill('Long draft\n'.repeat(24));
  await page.locator('#composer-attachments').setInputFiles(Array.from({length:6},(_,i)=>({
    name:i+'very-long-attachment-name-'.repeat(6)+'.txt',mimeType:'text/plain',buffer:Buffer.from('preview'),
  })));
  await page.locator('.attachment-chip').nth(5).waitFor({state:'attached'});
  for (const [width,height] of [[440,510],[780,390],[900,510]]) {
    await page.setViewportSize({width,height});
    await page.waitForFunction(()=>{
      const send=document.querySelector('.send-button'),r=send.getBoundingClientRect();
      return r.bottom<=innerHeight && send.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)) &&
        document.querySelector('.transcript').clientHeight>40;
    });
    assert.equal(await page.locator('.jump-latest').count(),0);
    assert.equal(await page.locator('.attachment-chip').first().evaluate(el=>el.clientHeight<=40),true);
  }
  await page.locator('.attachment-chip').last().locator('button').last().click();
  assert.equal(await page.locator('.attachment-chip').count(),5);
  assert.deepEqual(errors, []);
  console.log('Composer layout, file picker, pet plugin selection, frame playback, reduced motion, isolation and fallback passed.');
} finally {
  await browser?.close();
  await service?.close();
  await fs.rm(dir,{recursive:true,force:true,maxRetries:4});
}
