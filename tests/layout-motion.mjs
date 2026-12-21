import {knownPreferences,interfaceLanguage,openPreferences,openUsageSummary,whileResponseIsHeld} from './browser-preferences.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startServer } from '../dist/server/http.js';

const dir=await fs.mkdtemp(path.join(os.tmpdir(),'nuvora-layout-'));
const root=path.join(dir,'project');
await fs.mkdir(path.join(root,'src'),{recursive:true});
await fs.writeFile(path.join(root,'src','example.ts'),'export const example = true;\n');
let service,browser;
const errors=[],checks=[];
try {
  service=await startServer({dir,root});
  const executablePath=process.env.NUVORA_CHROMIUM;
  browser=await chromium.launch(executablePath?{executablePath,headless:true}:{channel:'chrome',headless:true});
  const page=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'no-preference'});
  await knownPreferences(page);page.setDefaultTimeout(10000);
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(service.address+'/work');await page.locator('#prompt').waitFor();
  await interfaceLanguage(page, 'en');
  for(const width of [320,390]){
    await page.setViewportSize({width,height:680});
    await page.waitForFunction(()=>document.querySelector('.sidebar')?.getBoundingClientRect().right<=0);
    for(const locale of ['en','uk']){
      await interfaceLanguage(page,locale);
      const obstructed=await page.locator('.topbar-actions').evaluate(actions=>
        [...actions.querySelectorAll('button,select')].flatMap(control=>{
          const bounds=control.getBoundingClientRect();
          if(!bounds.width||!bounds.height)return [];
          const hit=document.elementFromPoint(bounds.x+bounds.width/2,bounds.y+bounds.height/2);
          return bounds.left<0||bounds.right>innerWidth||!control.contains(hit)
            ? [control.getAttribute('aria-label')??control.className] : [];
        }));
      assert.deepEqual(obstructed,[],`Top bar controls at ${width}px in ${locale}`);
    }
  }
  await interfaceLanguage(page,'en');
  checks.push('search and TODO remain reachable at narrow widths across languages');
  const modal=page.locator('#modal');
  if(process.env.NUVORA_UI_SCREENSHOTS)await fs.mkdir(process.env.NUVORA_UI_SCREENSHOTS,{recursive:true});
  const screenshot=async name=>{
    if(!process.env.NUVORA_UI_SCREENSHOTS)return;
    await page.waitForFunction(()=>!document.querySelector('#modal').getAnimations({subtree:true}).some(animation=>animation.playState==='running'));
    await modal.screenshot({path:path.join(process.env.NUVORA_UI_SCREENSHOTS,name)});
  };
  const settle=()=>page.waitForFunction(()=>!document.querySelector('#modal').getAnimations().some(animation=>animation.playState==='running'));
  const open=async()=>{await openPreferences(page);await modal.waitFor();await settle();};
  const close=async()=>{await modal.locator('[data-act=close]').filter({visible:true}).first().click();await modal.waitFor({state:'hidden'});};
  const tab=async name=>{
    await modal.locator('.preftab[data-v="'+name+'"]').click();
    await page.waitForFunction(name=>document.querySelector('#modal')?.dataset.page===name&&document.querySelector('#modal .prefpage')?.getAttribute('aria-busy')==='false',name);
  };
  const geometry=()=>modal.evaluate(node=>{
    const r=node.getBoundingClientRect(),header=node.querySelector('.dialoghead').getBoundingClientRect();
    const view=node.querySelector('.prefpage'),nav=node.querySelector('.prefs-nav');
    const tab=node.querySelector('.preftab.active').getBoundingClientRect(),navigation=nav.getBoundingClientRect();
    return {x:r.x,y:r.y,width:r.width,height:r.height,outerScroll:node.scrollHeight,outerHeight:node.clientHeight,
      headerTop:header.top,headerBottom:header.bottom,viewTop:view.getBoundingClientRect().top,
      viewBottom:view.getBoundingClientRect().bottom,content:view.scrollHeight,navWidth:nav.clientWidth,
      activeLeft:tab.left,activeRight:tab.right,navLeft:navigation.left,navRight:navigation.right};
  });
  const sameFrame=(expected,actual)=>{
    for(const field of ['x','y','width','height'])assert.ok(Math.abs(expected[field]-actual[field])<1,field+' changed: '+JSON.stringify({expected,actual}));
    assert.ok(actual.outerScroll<=actual.outerHeight+1,'The dialog itself must not scroll');
    assert.ok(actual.headerTop>=actual.y,'The header must remain inside the frame');
    assert.ok(actual.viewBottom<=actual.y+actual.height+1,'Content must stay within the frame');
    assert.ok(actual.activeLeft>=actual.navLeft-1&&actual.activeRight<=actual.navRight+1,'The active settings tab must remain visible');
  };
  for(const viewport of [{width:1440,height:900},{width:1024,height:640},{width:390,height:844}]){
    await page.setViewportSize(viewport);
    if(viewport.width<780)await page.locator('.mobile-menu').click();
    await open();
    const first=await geometry();
    assert.ok(first.y>=0&&first.y+first.height<=viewport.height+1);
    for(const name of ['models','general','personalization','skills','sync']){await tab(name);sameFrame(first,await geometry());}
    await tab('models');
    assert.equal(await modal.locator('.preftab[data-v=catalog]').count(),0);
    await modal.getByRole('button',{name:'Add model',exact:true}).click();
    assert.equal(await modal.locator('#service-model').count(),0);
    const service=modal.locator('#model-service');
    assert.ok(await service.locator('option').count()>100);
    await service.selectOption('catalog:openai');
    assert.ok(await modal.locator('#service-model optgroup option').count()>0);
    sameFrame(first,await geometry());
    await page.locator('.prefpage').evaluate(node=>{node.scrollTop=node.scrollHeight;});
    sameFrame(first,await geometry());
    if(viewport.width===1440)await screenshot('settings-model-services.png');
    await tab('general');
    if(viewport.width===1440)await screenshot('settings-general.png');
    if(viewport.width===390){
      assert.ok(await modal.locator('.theme-option').evaluateAll(cards=>cards.every(card=>{
        const bounds=card.getBoundingClientRect(), preview=card.querySelector('.theme-preview').getBoundingClientRect();
        return preview.left>=bounds.left&&preview.right<=bounds.right;
      })));
      await screenshot('settings-narrow.png');
    }
    await close();
    if(viewport.width<780){
      const result=await page.evaluate(()=>{
        const sidebar=document.querySelector('.sidebar'),scrim=document.querySelector('.mobile-scrim');
        document.querySelector('.mobile-close').click();
        return {inert:sidebar.inert,closing:getComputedStyle(sidebar).visibility,
          scrim:getComputedStyle(scrim).pointerEvents,fade:scrim.getAnimations().some(a=>a.transitionProperty==='opacity'),
          focus:document.activeElement.matches('.mobile-menu')};
      });
      assert.deepEqual(result,{inert:true,closing:'visible',scrim:'none',fade:true,focus:true});
      await page.locator('.sidebar').waitFor({state:'hidden'});
    }
  }
  checks.push('settings frame remains fixed during provider and model selection and scrolling at three viewport sizes');
  await page.setViewportSize({width:1440,height:900});
  const toggleNavigation=()=>page.evaluate(()=>{
    const frame=document.querySelector('.app-frame'),content=document.querySelector('.sidebar-content');
    document.querySelector('.desktop-menu').click();
    return {inert:content.inert,visible:getComputedStyle(content).display!=='none',
      moving:frame.getAnimations().some(a=>a.transitionProperty==='--sidebar-open')};
  });
  const settleNavigation=()=>page.waitForFunction(()=>!document.querySelector('.app-frame').getAnimations().some(a=>a.transitionProperty==='--sidebar-open'));
  const sidebar=page.locator('.sidebar'),rail=page.locator('.activity-rail');
  const openWidth=(await sidebar.boundingBox()).width;
  assert.deepEqual(await toggleNavigation(),{inert:true,visible:true,moving:true});
  assert.equal(await sidebar.evaluate(el=>el.inert),false,'the activity rail stays interactive after widening');
  await settleNavigation();
  assert.equal((await sidebar.boundingBox()).width,(await rail.boundingBox()).width);
  assert.deepEqual(await toggleNavigation(),{inert:false,visible:true,moving:true});
  await settleNavigation();
  assert.equal((await sidebar.boundingBox()).width,openWidth);
  const handle=sidebar.locator('.resize-handle');
  await handle.press('ArrowRight');
  assert.equal((await sidebar.boundingBox()).width,openWidth+12);
  const grip=await handle.boundingBox();
  await page.mouse.move(grip.x+3,grip.y+24);
  await page.mouse.down();
  await page.mouse.move(grip.x-9,grip.y+24);
  assert.equal((await sidebar.boundingBox()).width,openWidth,'dragging must follow the pointer immediately');
  await page.mouse.up();
  checks.push('navigation slides in both directions, releases focus on close and resizes without delay');
  const budgetRoute='**/api/prompt/context*';
  await page.route(budgetRoute,route=>route.fulfill({json:{
    localLimit:true,model:'Example',blocker:'history',inputLimit:768,window:1024,estimatedInput:850,hasText:true,
    parts:{instructions:20,draft:30,history:800,retainedHistory:800,files:0,attachments:0}
  }}),{times:1});
  await openUsageSummary(page);
  await page.locator('.usage-summary [data-act=context-budget]').click();
  await page.locator('#context-budget [data-act=settings]').click();
  await modal.locator('#general-form [name=trim]:focus').waitFor();
  assert.equal(await modal.locator('[name=trim]').isChecked(),false);
  await close();
  checks.push('overlong history links to the correct preference without turning it on');
  const menuMotion=()=>page.evaluate(()=>['workspace-tools','composer-options','composer-approval-options'].map(id=>{
    const menu=document.getElementById(id);
    menu.showPopover();
    const open=getComputedStyle(menu).transitionDuration;
    menu.hidePopover();
    return {open,closed:getComputedStyle(menu).pointerEvents};
  }));
  for(const item of await menuMotion()){
    assert.match(item.open,/[1-9]/);
    assert.equal(item.closed,'none','closing menus must immediately release the controls beneath');
  }
  await open();
  const search = modal.locator('#preferences-search');
  const motion = modal.locator('[name=motion]');
  const draft = !await motion.isChecked();
  await motion.setChecked(draft);
  await search.fill('no-matching-control');
  assert.equal(await modal.locator('.preferences-empty').isVisible(),true);
  assert.equal(await modal.locator('.prefs-nav-group:visible').count(),0);
  await search.press('Escape');
  assert.equal(await search.inputValue(),'');
  assert.equal(await modal.locator('.preftab:visible').count(),11);
  await search.fill('BACKGROUND IMAGE');
  assert.equal(await modal.locator('.preftab:visible').getAttribute('data-v'),'general');
  await search.press('Enter');
  assert.equal(await modal.locator('[data-act=background]:focus').count(),1);
  assert.equal(await motion.isChecked(),draft,'same-page search must retain the draft');
  await search.fill('skip older messages');
  await search.press('Enter');
  assert.equal(await modal.locator('[name=trim]:focus').count(),1);
  assert.match(await modal.locator('label:has([name=trim]) small').innerText(),/full conversation stays saved/);
  await search.fill('ssh');
  await search.press('Enter');
  assert.equal(await modal.locator('.general-connections[open] #cloud-conn-endpoint:focus').count(),1);
  await modal.locator('.general-connections:not([data-reveal])').waitFor();
  assert.match(await modal.locator('.general-connections').evaluate(el=>getComputedStyle(el,'::details-content').transitionDuration),/[1-9]/);
  await search.fill('agent loop');
  await search.press('Enter');
  await modal.locator('#runtime-components-form [data-runtime-kind=agentLoop]:focus').waitFor();
  await search.fill('theme');
  await search.press('Enter');
  assert.equal(await modal.locator('[name=theme]:checked:focus').count(),1);
  await tab('sync');
  await search.fill('account');
  await modal.locator('[data-act=account-recover]').click();
  await modal.locator('#sync-recovery').waitFor();
  await modal.locator('[data-act=account-login]').click();
  await modal.locator('#sync-auth').waitFor();
  await close();
  checks.push('settings search finds controls, opens collapsed options, handles empty results and retains same-page drafts');
  const windowsPage=await browser.newPage({viewport:{width:780,height:700}});
  await knownPreferences(windowsPage);
  await windowsPage.addInitScript(()=>localStorage.setItem('nuvora.locale','zh-CN'));
  windowsPage.setDefaultTimeout(10000);
  const connections={platform:'windows',wslDistro:'Ubuntu',wslDistros:[],cloudConnections:[],activeCloudId:''};
  await windowsPage.route('**/api/workspace*',async route=>{
    const response=await route.fetch();
    const json=await response.json();
    json.boot.webSearchAvailable=false;
    json.boot.connections=connections;
    json.boot.restrictedCommands.platform='windows';
    await route.fulfill({response,json});
  });
  let probes=0;
  await windowsPage.route('**/api/connections',async route=>{
    probes++;
    await route.fulfill({json:{...connections,wslDistros:[{name:'Ubuntu',isDefault:true,state:'Running',version:2}]}});
  });
  await windowsPage.goto(service.address+'/work');
  await windowsPage.locator('#prompt').waitFor();
  if (await windowsPage.locator('.mobile-menu').isVisible()) await windowsPage.locator('.mobile-menu').click();
  await openPreferences(windowsPage);
  const settingsSearch=windowsPage.locator('#preferences-search');
  await settingsSearch.fill('Brave Search');
  await settingsSearch.press('Enter');
  const setup=windowsPage.locator('#search-service-form');
  await setup.locator('[value=brave]:focus').waitFor();
  await windowsPage.keyboard.press('Space');
  await setup.locator('[name=key]').waitFor();
  assert.doesNotMatch(await setup.innerText(),/BRAVE_SEARCH_API_KEY|environment variable/i);
  await setup.locator('[name=key]').fill('browser-test-key');
  await setup.locator('button.primary').click();
  await setup.locator('.search-connection').filter({hasText:'Brave Search'}).waitFor();
  assert.equal(await setup.locator('[name=key]').inputValue(),'');
  assert.equal((await setup.innerHTML()).includes('browser-test-key'),false);
  await setup.locator('[value=exa]').check();
  await setup.locator('button[value=forget]').click();
  await setup.locator('button[value=forget]').waitFor({state:'detached'});
  assert.equal(await setup.locator('[value=auto]').isChecked(),true,'forget never saves an unconfirmed service');
  await setup.locator('[value=exa]').check();
  await setup.locator('button.primary').click();
  await setup.locator('.search-connection').filter({hasText:'Exa'}).waitFor();
  await setup.locator('[value=auto]').check();
  await setup.locator('button.primary').click();
  await setup.locator('.search-connection').filter({hasText:'请选择可用的搜索服务'}).waitFor();
  assert.equal(await setup.locator('h3').innerText(),'联网搜索');
  assert.doesNotMatch(await setup.innerText(),/ChatGPT|模型/i);
  await settingsSearch.fill('当前套餐');
  await settingsSearch.press('Enter');
  await setup.locator('[value=auto]:focus').waitFor();
  await setup.getByRole('button',{name:'管理套餐授权'}).click();
  await windowsPage.locator('[data-chatgpt-plan]').waitFor();
  await windowsPage.locator('.preftab[data-v=general]').click();
  await settingsSearch.fill('wsl');
  assert.equal(probes,0,'opening or filtering settings must not probe WSL');
  await settingsSearch.press('Enter');
  const distro=windowsPage.locator('[name=wslDistro]');
  await distro.waitFor();
  assert.equal(await distro.inputValue(),'Ubuntu');
  await distro.selectOption('');
  await windowsPage.locator('.general-connections summary').click();
  await windowsPage.locator('.general-connections summary').click();
  await distro.waitFor();
  assert.equal(probes,1);
  assert.equal(await distro.inputValue(),'');
  assert.equal(await windowsPage.locator('.prefpage').evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);
  await windowsPage.close();
  checks.push('Windows fixture loads distributions on demand and preserves pending changes on collapse');

  const sourcesPage=await browser.newPage({viewport:{width:390,height:720}});
  await knownPreferences(sourcesPage);
  sourcesPage.on('pageerror',error=>errors.push(error.message));
  await sourcesPage.route('**/api/workspace*',async route=>{
    const response=await route.fetch();
    const snapshot=await response.json();
    const message={id:'search',role:'assistant',text:'Searching',created:Date.now(),parts:[],input:null,output:null,cost:null};
    snapshot.view.messages=[message,{...message,id:'answer',text:'Found the documentation.'}];
    snapshot.view.pluginCalls=[{id:'example',message:message.id,plugin:'nuvora-web-search',tool:'search',
      mode:'chat',args:{query:'A very long query '.repeat(10)},files:[],target:'web:exa',status:'done',error:null,
      output:JSON.stringify({results:[
        {title:'Unsafe',url:'file:///secret'},
        {title:'Documentation',url:'https://example.com/docs',snippet:'## Public **guide**'},
      ]})}];
    await route.fulfill({response,json:snapshot});
  });
  await sourcesPage.goto(service.address+'/daily');
  const sources=sourcesPage.locator('#message-search .web-evidence');
  const summary=sources.locator('summary');
  await summary.waitFor();
  assert.match(await summary.innerText(),/Exa [\s\S]*1/);
  assert.equal(await sources.locator('a').isVisible(),false);
  await summary.press('Enter');
  const result=sources.locator('a');
  assert.equal(await result.count(),1);
  assert.equal(await result.getAttribute('href'),'https://example.com/docs');
  assert.equal(await result.getAttribute('rel'),'noopener noreferrer');
  assert.equal(await sources.locator('li p').innerText(),'Public guide');
  assert.equal(await sources.locator('[data-act=plugin-continue]').count(),0);
  assert.equal(await sourcesPage.locator('.tool-result').count(),0);
  assert.ok(await sources.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await sourcesPage.close();
  checks.push('web sources stay with the correct reply, open by keyboard and keep unsafe links out');
  await page.setViewportSize({width:1440,height:900});await open();await tab('models');
  await modal.locator('#model-service').selectOption('local:ollama');
  const beforeError=await geometry();
  await page.route('**/api/models',route=>route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({code:'provider_error',detail:'Long provider error '+ 'message '.repeat(250)})}));
  await modal.locator('[data-act=discover]').click();
  await page.locator('#form-error').getByText(/Long provider error/).waitFor();
  assert.equal(await page.locator('.prefpage #form-error').count(),1);
  sameFrame(beforeError,await geometry());
  await page.unroute('**/api/models');await close();
  checks.push('long asynchronous provider errors stay within the scrollable settings pane');
  await open();
  const nativeExit=await modal.evaluate(node=>{node.close();return {open:node.open,display:getComputedStyle(node).display,running:node.getAnimations().some(animation=>animation.playState==='running')};});
  assert.equal(nativeExit.open,false);assert.notEqual(nativeExit.display,'none');assert.equal(nativeExit.running,true);
  await modal.waitFor({state:'hidden'});
  checks.push('native dialogs preserve immediate close semantics while their visual exit finishes');

  const syncTab=()=>modal.locator('.preftab[data-v=sync]').click();
  let statusReads=0;
  const countSyncStatus=request=>{ if(request.url().endsWith('/api/sync/live-state'))statusReads++; };
  page.on('request',countSyncStatus);
  await open();
  await whileResponseIsHeld(page,'**/api/sync/state',syncTab,async()=>{
    await page.locator('.preferences-loading').waitFor();
    await tab('general');
  });
  assert.equal(await modal.getAttribute('data-page'),'general');
  await page.locator('#general-form').waitFor();
  await whileResponseIsHeld(page,'**/api/sync/state',syncTab,close);
  assert.equal(await page.locator('#modal[open]').count(),0);
  page.off('request',countSyncStatus);
  assert.equal(statusReads,0);
  checks.push('late settings requests preserve the current page and stop after leaving Sync');

  await page.route('**/api/models',route=>route.fulfill({contentType:'application/json',body:JSON.stringify({models:Array.from({length:30},(_,index)=>'discovered-model-'+index)})}));
  const settledDialog=selector=>page.waitForFunction(selector=>{
    const dialog=document.querySelector(selector);
    return dialog?.open&&!dialog.getAnimations().some(animation=>animation.playState==='running');
  },selector);
  await open();await tab('models');
  await modal.locator('#model-service').selectOption('local:ollama');
  const quick=await modal.boundingBox();
  await modal.locator('[data-act=discover]').click();
  await modal.locator('#service-model option[value="model:discovered-model-0"]').waitFor({state:'attached'});
  await modal.locator('select[name=kind]').selectOption('anthropic');
  const changed=await modal.boundingBox();
  assert.ok(Math.abs(quick.height-changed.height)<1&&Math.abs(quick.y-changed.y)<1);
  const save=await modal.locator('.preferences-save button').boundingBox();
  assert.ok(save.y>=changed.y&&save.y+save.height<=changed.y+changed.height,'Save must remain within the model settings frame');
  const checkExit=async selector=>{
    const result=await page.locator(selector).evaluate(dialog=>{
      dialog.querySelector('.icon-button').click();
      return {open:dialog.open,visible:getComputedStyle(dialog).display!=='none',
        animating:dialog.getAnimations().some(animation=>animation.playState==='running')};
    });
    assert.deepEqual(result,{open:false,visible:true,animating:true});
    await page.locator(selector).waitFor({state:'hidden'});
  };
  await close();
  await page.unroute('**/api/models');
  checks.push('model settings stay bounded during discovery and protocol changes, then animate out before unmounting');

  await page.locator('[data-feature=files]').click();
  await page.waitForFunction(()=>document.querySelector('[data-motion-kind=panel]')?.getAttribute('data-state')==='open');
  const panelExit=await page.evaluate(()=>{document.querySelector('.panel-heading button').click();return {present:Boolean(document.querySelector('.context-panel')),state:document.querySelector('[data-motion-kind=panel]')?.dataset.state};});
  assert.equal(panelExit.present,true);assert.equal(panelExit.state,'leaving');
  await page.locator('.context-panel').waitFor({state:'detached'});
  await page.keyboard.press('ControlOrMeta+k');
  await settledDialog('.command-palette');
  await checkExit('.command-palette');
  await page.locator('[data-feature=files]').click();
  await page.waitForFunction(()=>document.querySelector('[data-motion-kind=panel]')?.getAttribute('data-state')==='open');
  await page.evaluate(()=>{document.querySelector('.panel-heading button').click();document.querySelector('[data-feature=files]').click();});
  await page.waitForFunction(()=>document.querySelector('[data-motion-kind=panel]')?.getAttribute('data-state')==='open');
  assert.equal(await page.locator('.context-panel').count(),1);
  const folder=page.locator('.file-folder').first();
  const expanded=await folder.evaluate(node=>node.getBoundingClientRect().height);
  await folder.locator('summary').first().click();
  await page.waitForFunction(()=>!document.querySelector('.file-folder').getAnimations({subtree:true}).some(animation=>animation.playState==='running'));
  assert.ok(await folder.evaluate(node=>node.getBoundingClientRect().height)<expanded);
  await folder.locator('summary').first().click();
  await page.locator('.file-row').getByText('example.ts',{exact:true}).waitFor();
  await page.locator('.panel-heading button').click();await page.locator('.context-panel').waitFor({state:'detached'});
  checks.push('panels and command search have exit transitions; rapid reopening leaves one interactive instance');

  const selectedCoreMoves=await page.evaluate(()=>new Promise(resolve=>{
    const switcher=document.querySelector('.core-switch');
    const timeout=setTimeout(()=>resolve(false),1500);
    switcher.addEventListener('transitionrun',event=>{
      if(event.pseudoElement!=='::before'||event.propertyName!=='transform')return;
      clearTimeout(timeout);resolve(true);
    });
    switcher.querySelector('button').click();
  }));
  assert.ok(selectedCoreMoves,'The selection plate should slide on core change');
  await page.locator('.core-switch[data-active=daily]').waitFor();
  await page.locator('#prompt').waitFor();
  await page.locator('.core-switch button').last().click();
  await page.locator('.core-switch[data-active=work]').waitFor();
  await page.locator('#prompt').waitFor();
  checks.push('core selection slides to the new destination and the workspace remains usable');

  const background=selector=>page.locator(selector).evaluate(node=>getComputedStyle(node).backgroundColor);
  const waitForCanvas=color=>page.waitForFunction(expected=>
    getComputedStyle(document.querySelector('.main-stage')).backgroundColor===expected,color);
  const assertDarkTheme=async()=>{
    await page.locator('html[data-theme=dark]').waitFor();
    await waitForCanvas('rgb(34, 34, 32)');
    for(const selector of ['.sidebar','.topbar'])assert.equal(await background(selector),'rgb(27, 27, 25)');
    assert.equal(await background('.composer'),'rgb(41, 41, 39)');
  };
  const saveTheme=async theme=>{
    await modal.locator('.theme-option').filter({has:page.locator('input[name=theme][value="'+theme+'"]')}).click();
    await modal.locator('#general-form button.primary').click();
    await modal.waitFor({state:'hidden'});
  };
  await open();await tab('general');
  const darkPreview='.theme-preview[data-preview=dark]';
  assert.equal(await background('.theme-preview[data-preview=light]'),'rgb(255, 255, 255)');
  assert.equal(await background(darkPreview),'rgb(34, 34, 32)');
  assert.equal(await background(darkPreview+' .theme-preview-sidebar'),'rgb(27, 27, 25)');
  await saveTheme('dark');
  await page.reload();await page.locator('#prompt').waitFor();
  await assertDarkTheme();
  await open();await tab('general');
  assert.equal(await background('#modal'),'rgb(41, 41, 39)');
  assert.equal(await background('.prefs-sidebar'),'rgb(34, 34, 32)');
  await page.waitForFunction(()=>getComputedStyle(document.querySelector('#modal'),'::backdrop').backgroundColor==='rgba(11, 12, 15, 0.46)');
  await screenshot('settings-dark.png');
  await close();

  await page.locator('.core-switch button').first().click();
  await page.locator('.core-switch[data-active=daily]').waitFor();await page.locator('#prompt').waitFor();
  await assertDarkTheme();
  await page.emulateMedia({colorScheme:'light'});
  await open();await tab('general');await saveTheme('system');
  await page.locator('html[data-theme=light]').waitFor();
  await waitForCanvas('rgb(255, 255, 255)');
  await page.emulateMedia({colorScheme:'dark'});await assertDarkTheme();
  await page.locator('.core-switch button').last().click();
  await page.locator('.core-switch[data-active=work]').waitFor();await page.locator('#prompt').waitFor();
  checks.push('dark workspace surfaces persist on reload, across both cores and when following the system');

  async function setMotion(enabled){
    await open();await tab('general');await page.locator('#general-form [name=motion]').setChecked(enabled);
    await page.locator('#general-form button.primary').click();await modal.waitFor({state:'hidden'});
  }
  async function instantPanel(){
    assert.deepEqual(await toggleNavigation(),{inert:true,visible:false,moving:false});
    assert.deepEqual(await toggleNavigation(),{inert:false,visible:true,moving:false});
    await page.locator('[data-feature=files]').click();await page.locator('.context-panel').waitFor();
    const exit=await page.evaluate(()=>{document.querySelector('.panel-heading button').click();return Boolean(document.querySelector('.context-panel'));});
    assert.equal(exit,false,'Reduced-motion closing must not wait for animation');
    for (const menu of await menuMotion()) assert.equal(menu.open,'0s');
    await open();await tab('general');
    assert.equal(await modal.locator('.general-connections').evaluate(el=>getComputedStyle(el,'::details-content').transitionDuration),'0s');
    assert.equal(await modal.locator('[name=motion]').evaluate(el=>getComputedStyle(el,'::after').transitionDuration),'0s');
    await close();
  }
  await setMotion(false);await instantPanel();
  assert.equal(await page.locator('.core-switch').evaluate(node=>getComputedStyle(node,'::before').transitionDuration),'0s');
  await open();
  assert.equal(await modal.evaluate(node=>getComputedStyle(node).transitionDuration),'0s');
  assert.equal(await modal.evaluate(node=>getComputedStyle(node,'::backdrop').transitionDuration),'0s');
  await close();
  await setMotion(true);await page.emulateMedia({reducedMotion:'reduce'});await instantPanel();
  checks.push('both application and system reduced-motion preferences bypass animation');
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify(checks,null,2));
} finally {
  await browser?.close();await service?.close();await fs.rm(dir,{recursive:true,force:true});
}
