import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {chromium} from 'playwright-core';
import {knownPreferences,openUsageSummary} from './browser-preferences.mjs';
import {answer,fixture,invoke} from './kernel-fixture.mjs';

const errors=[];
let cleanup,browser,broken=false,automaticStart;
try {
  const f=await fixture({after(fn){cleanup=fn;}},(body,i)=>{
    if(automaticStart!==undefined){
      if(i===automaticStart)return invoke(body,'read-lines',{path:'app.ts'},'auto-read');
      if(i===automaticStart+2)return answer(body,'Automatic edit finished.');
      assert.equal(i,automaticStart+1);
    } else if(i>1)return answer(body,'The edit is still pending.');
    assert.ok(body.tools.some(t=>t.function.name==='edit_file'));
    const edit={path:'app.ts',oldText:'flag = 21',newText:broken?'flag =':'flag = 34'};
    const tool_calls=[{type:'function',id:'proposal',function:{name:'edit_file',arguments:JSON.stringify(edit)}}];
    return {choices:[{message:{role:'assistant',content:null,tool_calls},finish_reason:'tool_calls'}],
      usage:{prompt_tokens:2400,completion_tokens:49,prompt_tokens_details:{cached_tokens:2048}}};
  },{approval:'manual'});
  const executablePath=process.env.NUVORA_CHROMIUM;
  browser=await chromium.launch(executablePath?{executablePath}:{channel:'chrome'});
  const page=await browser.newPage({viewport:{width:1280,height:800},reducedMotion:'reduce'});
  page.setDefaultTimeout(15000);
  page.on('pageerror',error=>errors.push(error.message));
  await knownPreferences(page);
  await page.goto(f.address+'/work');
  await page.locator('#prompt').waitFor();
  await page.locator('.mode-switch button').last().click();
  const scope=page.getByTestId('edit-from-reads');
  await page.locator('.composer-options-trigger').click();
  assert.equal(await scope.isChecked(),true);
  await page.keyboard.press('Escape');
  await page.locator('[data-feature=files]').click();
  await page.locator('.file-row').filter({hasText:'app.ts'}).click();
  await page.locator('.source-header button').last().click();
  if(await page.locator('[data-motion-kind=panel]:not([data-state=leaving]) .context-panel').count())
    await page.locator('.panel-heading .icon-button').click();
  await page.locator('.context-panel').waitFor({state:'detached'});
  await page.locator('.composer-options-trigger').click();
  assert.equal(await scope.isChecked(),false);
  await scope.check();
  await scope.uncheck();
  await page.keyboard.press('Escape');
  await page.locator('#prompt').fill('Please change flag from 21 to 34 in app.ts.');
  await page.locator('#prompt').press('ControlOrMeta+Enter');
  await page.locator('.step-outcomes [data-edit-status=pending]').click();
  const composer=await page.locator('#prompt').elementHandle();
  const draft='Review the next update.';
  await composer.fill(draft);
  await composer.evaluate(el=>el.setSelectionRange(7,10));
  const retained=async()=>{
    assert.ok(await composer.evaluate(el=>el.isConnected && el===document.querySelector('#prompt')),
      'approving or undoing a file change must keep the composer mounted');
    assert.deepEqual(await composer.evaluate(el=>[el.value,el.selectionStart,el.selectionEnd]),[draft,7,10]);
  };
  assert.equal(await page.locator('.message.assistant .message-copy').count(),0);
  const review=page.locator('.file-review').filter({hasText:'app.ts'});
  const toggle=review.locator(':scope > summary');
  await toggle.waitFor();
  if(await review.getAttribute('open')===null)await toggle.click();
  await review.locator('.diff-remove code').filter({hasText:'flag = 21'}).waitFor();
  await review.locator('.diff-add code').filter({hasText:'flag = 34'}).waitFor();
  const read=()=>fs.readFile(path.join(f.root,'app.ts'),'utf8');
  assert.equal(await read(),'export const flag = 21;\n');
  await review.locator('[data-act=edit-apply]').click();
  await review.locator('[data-act=edit-undo]').waitFor({state:'attached'});
  await page.locator('.step-outcomes [data-edit-status=applied]').waitFor({state:'attached'});
  await retained();
  assert.equal(await read(),'export const flag = 34;\n');
  if(await review.getAttribute('open')===null)await toggle.click();
  await review.locator('[data-act=edit-undo]').click();
  await review.locator('[data-act=edit-undo]').waitFor({state:'detached'});
  await page.locator('.step-outcomes [data-edit-status=undone]').waitFor({state:'attached'});
  await retained();
  assert.equal(await read(),'export const flag = 21;\n');
  await composer.fill('');
  await page.locator('.panel-heading .icon-button').click();
  await page.reload();
  await page.locator('#prompt').waitFor();
  await page.locator('.step-outcomes [data-edit-status=undone]').waitFor();
  await openUsageSummary(page);
  const rate=page.locator('[data-usage=cache-hit]');
  assert.equal(await rate.innerText(),'85.3%');
  assert.equal(await rate.getAttribute('title'),'2,048 / 2,400');
  await rate.scrollIntoViewIfNeeded();
  assert.ok(await rate.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  if(process.env.NUVORA_UI_SCREENSHOTS) {
    await fs.mkdir(process.env.NUVORA_UI_SCREENSHOTS,{recursive:true});
    await page.screenshot({animations:'disabled',path:path.join(process.env.NUVORA_UI_SCREENSHOTS,'kernel-usage.png')});
  }
  assert.equal(f.requests.length,1);
  broken=true;
  await f.api('settings',{approval:'full'});
  await f.api('agent/control',{session:f.session,action:'configure',readOnly:false,steps:1});
  const events=await f.send({files:['app.ts'],text:'Please change the flag again.'});
  assert.equal(events.at(-1).data.reason,'review');
  assert.equal(f.requests.length,2);
  assert.equal((await f.send({text:'What happened?'})).at(-1).event,'done');
  await page.reload();
  const warning=page.locator('.inline-review [role=alert]');
  assert.match(await warning.innerText(),/app\.ts 1:\d+.*TS1109/);
  assert.ok(await warning.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  assert.equal((await f.view()).agent.resume,undefined);
  await page.locator('.step-outcomes [data-edit-status=pending]').click();
  assert.match(await page.locator('.review-content [role=alert]').innerText(),/TS1109/);
  const latest=page.locator('.file-review').filter({has:page.locator('[data-act=edit-reject]')});
  if(await latest.getAttribute('open')===null)await latest.locator(':scope > summary').click();
  assert.match(await latest.locator('[role=alert]').innerText(),/TS1109/);
  assert.ok(await latest.locator('[role=alert]').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  if(process.env.NUVORA_UI_SCREENSHOTS)
    await page.screenshot({animations:'disabled',path:path.join(process.env.NUVORA_UI_SCREENSHOTS,'kernel-review.png')});
  await latest.locator('[data-act=edit-reject]').click();
  await warning.waitFor({state:'detached'});
  await page.locator('.review-content [role=alert]').waitFor({state:'detached'});
  assert.equal(await read(),'export const flag = 21;\n');
  broken=false;
  automaticStart=f.requests.length;
  await f.api('settings',{approval:'auto'});
  await f.api('agent/control',{session:f.session,action:'configure',readOnly:false,steps:8});
  await page.reload();
  await page.locator('#prompt').waitFor();
  await page.locator('.mode-switch button').last().click();
  await page.locator('.composer-options-trigger').click();
  assert.equal(await scope.isChecked(),true);
  await page.keyboard.press('Escape');
  await page.locator('#prompt').fill('Without attaching files, set flag in app.ts to 34.');
  await page.locator('#prompt').press('ControlOrMeta+Enter');
  await page.getByText('Automatic edit finished.',{exact:true}).first().waitFor();
  assert.equal(await read(),'export const flag = 34;\n');
  const view=await f.view();
  assert.equal(view.pluginCalls.at(-1).decision,'auto_allow');
  assert.equal(view.edits.at(-1).status,'applied');
  assert.equal(view.edits.some(e=>e.status==='pending'),false);
  assert.equal(f.requests.length,automaticStart+3);
  // Unknown reads must not dilute the denominator or appear as misses.
  let closeDaily;
  try {
    const daily=await fixture({after(fn){closeDaily=fn;}},(body,i)=>answer(body,'OK',{
      prompt_tokens:510,completion_tokens:8,...(i?{prompt_tokens_details:{cached_tokens:0}}:{}),
    }),{core:'daily'});
    await daily.send();
    await page.goto(daily.address+'/daily');
    await page.locator('#prompt').waitFor();
    await openUsageSummary(page);
    assert.equal(await rate.count(),0);
    await daily.send();
    await page.reload();
    await page.locator('#prompt').waitFor();
    await openUsageSummary(page);
    assert.equal(await rate.innerText(),'0%');
    assert.match(await page.locator('.usage-cache-note').innerText(),/0 \/ 510/);
    await page.locator('.usage-summary [data-act=usage-report]').click();
    assert.match(await page.locator('[data-cache-coverage]').innerText(),/1 \/ 2.*0 \/ 510/);
  } finally {
    await closeDaily?.();
  }
  assert.deepEqual(errors,[]);
  console.log('Kernel browser passed including unselected edits and cache coverage.');
} finally {
  await browser?.close();
  await cleanup?.();
}
