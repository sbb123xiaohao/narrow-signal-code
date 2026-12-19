import assert from 'node:assert/strict';
import {openWorkspaceTool} from './browser-preferences.mjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {_electron as electron} from 'playwright-core';

const dir=await fs.mkdtemp(path.join(os.tmpdir(),'nuvora-titlebar-'));
const fixture=fileURLToPath(new URL('./titlebar-fixture.cjs',import.meta.url));
const sample=JSON.parse(await fs.readFile(new URL('../docs/examples/titlebar-focus.json',import.meta.url),'utf8'));
// Exercise a background-only style and long labels at the minimum window width.
delete sample.titlebar.style.foreground;
sample.titlebar.style.background='#101010';
sample.titlebar.items[0].label='Focus · Keep this long label in bounds';
sample.titlebar.items.push({id:'counter',label:'Counter',slot:'right',widget:{
  html:'<button id="count">0</button>',
  css:'button{padding:0}',
  script:'document.querySelector("button").onclick=event=>event.target.textContent="1";document.body.dataset.bridge=String(Boolean(window.nuvoraWindow));',
  width:48,
}});
const headless=process.platform==='linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY;
const args=[fixture,'--user-data-dir='+path.join(dir,'profile'),...(headless?['--ozone-platform=headless']:[])];
const launch=(extra=[])=>electron.launch({args:[...args,...extra],env:{...process.env,NUVORA_HOME:path.join(dir,'workspace')}});
let app;
try{
  app=await launch();
  const page=await app.firstWindow();
  page.setDefaultTimeout(8000);
  await page.locator('.topbar[data-platform]').waitFor();
  assert.equal(await page.locator('.bar-fullscreen').count(),0);
  const origin=new URL(page.url()).origin;
  const headers={'X-Nuvora-Client':'workspace','X-Nuvora-Core':'daily'};
  const api=async(route,data)=>{
    const r=data?await page.request.post(origin+'/api/'+route,{headers,data}):await page.request.get(origin+'/api/'+route,{headers});
    assert.ok(r.ok(),await r.text());return r.json();
  };
  await api('bootstrap');
  await api('plugin',{action:'save',source:JSON.stringify(sample)});
  const row=async()=>(await api('overview')).plugins.find(p=>p.manifest.id===sample.id);
  await api('plugin',{action:'enable',id:sample.id,revision:(await row()).revision});
  await page.evaluate(()=>localStorage.setItem('nuvora.welcome','done'));
  await page.goto(origin+'/daily');
  await page.locator('#prompt').waitFor();
  const openPlugins=async()=>{
    if(await page.locator('.mobile-menu').isVisible() && !await page.locator('.app-frame.nav-open').count())
      await page.locator('.mobile-menu').click();
    await openWorkspaceTool(page,'plugins');
  };
  await openPlugins();const grant=page.locator('.plugin-select-actions .settings-check input').first();
  assert.equal(await page.locator('.extension-slot').count(),0);
  await grant.check();
  await page.locator('.slot-center button').waitFor();
  const widget=page.frameLocator('iframe[title="Counter"]');
  await widget.locator('button').click();
  assert.equal(await widget.locator('button').innerText(),'1');
  assert.equal(await widget.locator('body').getAttribute('data-bridge'),'false');
  assert.equal(await page.locator('.topbar').evaluate(e=>getComputedStyle(e).height),'48px');
  assert.equal(await page.locator('.topbar').evaluate(e=>getComputedStyle(e).color),'rgb(255, 255, 255)');
  await page.locator('.panel-heading .icon-button').click();
  await page.locator('.slot-center button').click();
  await page.locator('.command-palette[open]').waitFor();
  await page.keyboard.press('Escape');
  await openPlugins();
  await page.locator('.plugin-content > .subtle-link').click();
  assert.equal(await page.locator('.extension-slot').count(),0);
  await grant.check();
  await page.reload();await page.locator('.slot-left').waitFor();
  await api('plugin',{action:'save',id:sample.id,revision:(await row()).revision,source:JSON.stringify(sample)});
  await page.reload();await page.locator('#prompt').waitFor();
  assert.equal(await page.locator('.extension-slot').count(),0);
  await openPlugins();await grant.check();await page.locator('.slot-left').waitFor();
  if(process.platform!=='win32'){
    assert.equal(await page.locator('.window-buttons button').count(),3);
    assert.ok(await page.locator('.window-buttons').evaluate(n=>n.matches(':popover-open')));
    await page.locator('.panel-heading .icon-button').click();
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(440,570));
    await page.waitForFunction(()=>innerWidth<520);
    assert.ok(await page.evaluate(()=>{
      const menu=document.querySelector('.mobile-menu');
      const slot=document.querySelector('.slot-left');
      const actions=document.querySelector('.topbar-actions');
      const buttons=document.querySelector('.window-buttons');
      return menu.getBoundingClientRect().width===32 && !slot.matches(':empty') &&
        getComputedStyle(slot).getPropertyValue('app-region')==='no-drag' &&
        actions.getBoundingClientRect().right<=buttons.getBoundingClientRect().left;
    }));
    await page.locator('.command-button').click();
    const modal=page.locator('.command-palette[open]');
    await modal.locator('.window-buttons').waitFor();
    await modal.locator('.window-buttons button').first().click();
    assert.ok(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isMinimized()));
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].restore());
    await page.keyboard.press('Escape');
    await page.locator('.topbar .window-buttons:popover-open').waitFor();

    await page.locator('.mobile-menu').click();
    await page.locator('[data-feature=preferences]').click();
    const preferences=page.locator('#modal[open]');
    await preferences.locator('.window-buttons').waitFor();
    await preferences.locator('[data-act=close]').filter({visible:true}).click();
    await preferences.waitFor({state:'hidden'});
    if(!await page.locator('.app-frame.nav-open').count())await page.locator('.mobile-menu').click();
    await page.locator('.core-switch button').last().click();
    await page.locator('#empty-conversation-title').waitFor();
    assert.equal(await page.locator('.app-frame.nav-open').count(),0);
    await page.locator('.command-button').click();
    await page.locator('.command-palette[open]').waitFor();
    await page.keyboard.press('Escape');
  }
  await app.close();app=await launch(['--safe-titlebar']);
  const safe=await app.firstWindow();safe.setDefaultTimeout(8000);await safe.locator('.topbar[data-platform]').waitFor();await safe.goto(new URL('/daily',safe.url()).href);
  await safe.locator('#prompt').waitFor();
  assert.equal(await safe.evaluate(()=>window.nuvoraWindow.safeMode),true);
  assert.equal(await safe.locator('.extension-slot').count(),0);
  assert.equal(await safe.locator('.bar-fullscreen').count(),0);
  if(process.platform!=='win32'){
    const maximize=safe.locator('.window-buttons button').nth(1);
    const label=await maximize.getAttribute('aria-label');
    await maximize.click();
    await safe.waitForFunction(original=>document.querySelectorAll('.window-buttons button')[1].getAttribute('aria-label')!==original,label);
    assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isMaximized()),true);
    // Ozone headless can report a 1×1 monitor after maximize. Exercise keyboard restore.
    await maximize.press('Enter');
    await safe.waitForFunction(original=>document.querySelectorAll('.window-buttons button')[1].getAttribute('aria-label')===original,label);
  }
  console.log('Desktop bridge, plugin grant, slots, search, reset, revision change, reload and safe startup passed on '+process.platform);
}finally{await app?.close();await fs.rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
