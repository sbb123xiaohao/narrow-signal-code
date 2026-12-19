import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright-core';
import {knownPreferences, openPreferences, interfaceTheme, interfaceLanguage} from './browser-preferences.mjs';
import {startServer} from '../dist/server/http.js';
import {ReleaseManager} from '../dist/server/releases.js';
import {updateControl} from '../dist/server/update-control.js';
import {desktopUpdates} from '../dist/desktop/updates.js';

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'desktop-updates-'));
const manager = new ReleaseManager({dir, bundled: '1.2.0'});
const signed = updateControl(manager, () => assert.fail('unexpected restart'));
const opened = [], requests = [], errors = [];
let browser, service, send;
const manual = desktopUpdates(signed, async url => {opened.push(url);}, async url => {
  requests.push(url.href);
  return send();
});
try {
  const startup = {supported:true,enabled:false};
  service = await startServer({dir, updater:manual, sourceDownloads:false,
    nativeStartup:{status:()=>startup,setEnabled:enabled=>({...startup,enabled})},
    nativeScheduler:{status:async()=>startup,setEnabled:async enabled=>({...startup,enabled})}});
  const executablePath = process.env.NUVORA_CHROMIUM;
  browser = await chromium.launch(executablePath ? {executablePath,headless:true} : {channel:'chrome',headless:true});
  const page = await browser.newPage({viewport:{width:1366,height:850}, locale:'zh-CN', reducedMotion:'no-preference'});
  page.setDefaultTimeout(9000);
  await knownPreferences(page);
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(service.address+'/about');
  await page.locator('.sitehero a[href="/work"]').waitFor();
  assert.equal(await page.locator('a[href="/download"], footer details, pre').count(),0);
  assert.equal((await page.request.get(service.address+'/download')).status(),404);
  await page.goto(service.address+'/work');
  await page.locator('[data-feature=preferences]').waitFor();
  // Only the native shell advertises desktop update search results.
  await page.evaluate(()=>{window.nuvoraWindow = {introFullscreen:async()=>{}};});
  const modal = page.locator('#modal');
  const panel = modal.locator('.release-panel');
  const state = panel.getByRole('status');
  const action = name => panel.locator('[data-v="'+name+'"]');
  const settled = () => page.waitForFunction(()=>!document.querySelector('#modal').getAnimations({subtree:true})
    .some(a=>a.playState==='running' && a.effect?.getTiming().iterations!==Infinity));
  const shot = async name => {
    await settled();
    assert.ok(await modal.locator('.prefpage').evaluate(el=>el.scrollWidth<=el.clientWidth+1), name);
    if (!process.env.NUVORA_UI_SCREENSHOTS) return;
    await fs.mkdir(process.env.NUVORA_UI_SCREENSHOTS,{recursive:true});
    await modal.screenshot({path:path.join(process.env.NUVORA_UI_SCREENSHOTS,name+'.png')});
  };
  const open = async (query='软件更新') => {
    if (await page.locator('.mobile-menu').isVisible() && !await page.locator('.app-frame.nav-open').count()) {
      await page.locator('.mobile-menu').click();
    }
    await openPreferences(page);
    const search = modal.locator('#preferences-search');
    await search.fill(query);
    await search.press('Enter');
    await panel.locator('[data-release-heading]:focus').waitFor();
    await settled();
  };
  await page.route('**/api/desktop/update',route=>route.abort(),{times:1});
  await open();
  await state.getByText(/无法读取版本信息/).waitFor();
  await action('retry').click();
  await action('check').waitFor();
  assert.ok(await action('check').evaluate(el=>document.activeElement===el));
  assert.match(await panel.innerText(), /当前版本 1\.2\.0/);
  assert.doesNotMatch(await panel.innerText(), /签名公钥|发布地址|环境变量|update_/);
  assert.deepEqual(requests,[]);
  assert.deepEqual(opened,[]);
  await shot('updates-ready');
  const marker = await modal.locator('[data-act=personal-toggle]').first().elementHandle();
  await marker.focus();
  await page.keyboard.press('Space');
  assert.ok(await marker.evaluate(el=>el===document.activeElement),'the switch must keep focus during its transition');
  await page.keyboard.press('Space');
  const hold = Promise.withResolvers();
  send = () => hold.promise;
  await action('check').click();
  await state.getByText('正在检查更新…').waitFor();
  assert.equal(await state.locator('svg').evaluate(el=>getComputedStyle(el).animationName),'spin');
  assert.equal(await action('check').getAttribute('aria-disabled'),'true');
  await action('check').evaluate(el=>el.click());
  await shot('updates-checking');
  hold.resolve(Response.json({draft:false, prerelease:false, tag_name:'v1.10.0'}));
  await state.getByText(/发现新版本.*1\.10\.0/).waitFor();
  assert.equal(await action('releases').innerText(),'前往 GitHub 下载');
  assert.equal(requests.length,1);
  assert.ok(await marker.evaluate(el=>el.isConnected),'a version check must not replace unrelated controls');
  assert.ok(await action('check').evaluate(el=>el===document.activeElement));
  assert.equal(await action('download').count(),0);
  assert.equal(await action('restart').count(),0);
  await shot('updates-available');
  await action('releases').click();
  await panel.locator('.actions[aria-busy=false]').waitFor();
  assert.deepEqual(opened,['https://github.com/sbb123xiaohao/narrow-signal-code/releases/latest']);
  send = () => {throw new Error('private network error');};
  await action('check').click();
  await state.getByText(/检查网络连接/).waitFor();
  assert.equal(await action('releases').innerText(),'在 GitHub 查看版本');
  assert.doesNotMatch(await state.innerText(),/private network|https?:|update_/);
  await shot('updates-offline');
  const pending = Promise.withResolvers();
  send = () => pending.promise;
  await action('check').click();
  await modal.locator('[data-v=general].preftab').click();
  pending.resolve(Response.json({draft:false,prerelease:false,tag_name:'v1.2.0'}));
  await modal.locator('[data-v=personalization].preftab').click();
  await state.getByText('暂无可用更新').waitFor();
  assert.equal(requests.length,3);
  await interfaceTheme(page,'dark');
  await page.setViewportSize({width:390,height:780});
  await open('检查更新');
  await shot('updates-mobile-dark');
  await interfaceLanguage(page,'en');
  await page.setViewportSize({width:1180,height:800});
  let downloads=0;
  await page.route('**/api/desktop/update',async route=>{
    const request = route.request();
    const action = request.method()==='GET' ? '' : request.postDataJSON().action;
    if (action==='rollback') return route.fulfill({status:409,json:{code:'update_schema',detail:'internal'}});
    if (action==='download' && ++downloads===1) return route.fulfill({status:502,json:{code:'update_unavailable'}});
    return route.fulfill({json:{current:'1.2.0',bundled:'1.0.0',automatic:true,configured:true,canRollback:true,
      available:'1.2.1',staged:action==='download'?'1.2.1':undefined}});
  });
  await open('Check for updates');
  assert.equal(await action('releases').count(),0);
  await action('download').click();
  await state.getByText(/Couldn’t download the update/).waitFor();
  await action('download').click();
  await action('restart').waitFor();
  assert.ok(await action('restart').evaluate(el=>document.activeElement===el));
  await shot('updates-signed');
  await action('rollback').click();
  await state.getByText(/can’t open this workspace/).waitFor();
  assert.doesNotMatch(await state.innerText(),/internal/);
  await action('restart').click();
  await state.getByText(/Restarting/).waitFor();
  assert.equal(await action('restart').getAttribute('aria-disabled'),'true');
  assert.deepEqual(errors,[]);
  console.log('Desktop update settings passed, including offline, busy, signed, manual, keyboard and narrow layouts.');
} finally {
  await browser?.close();
  await service?.close();
  await fs.rm(dir,{recursive:true,force:true});
}
