import {knownPreferences,interfaceLanguage,interfaceTheme,openPreferences,openWorkspaceTool,openUsageSummary,whileResponseIsHeld} from './browser-preferences.mjs';
import {startServer} from '../dist/server/http.js';
import {serveSync} from '../dist/sync/service.js';
import {useStudioFixture} from './studio-origin-fixture.mjs';
import {chromium} from 'playwright-core';
import {examplePlugin} from '../dist/shared/plugins.js';
import {samplePdf,sampleDocx,wordBody} from './document-samples.mjs';
import {catalogFixtureResponse,catalogRelease,catalogTool} from './plugin-catalog-samples.mjs';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import http from 'node:http';import assert from 'node:assert/strict';
// Projects register under their real path, so the fixture must not start from a Windows short temp path.
const dir=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'nuvora-ui-')),root=path.join(dir,'demo');fs.mkdirSync(root);fs.writeFileSync(path.join(root,'sample.ts'),'export const value = 1;\n');
const fence=String.fromCharCode(96).repeat(3),errors=[],checks=[],taskRequests=[],documentRequests=[];let sends=0,finishUsage;
let pluginCatalogFixture=catalogRelease();
const model=http.createServer(async(req,res)=>{let body='';for await(const x of req)body+=x;if(req.url==='/v1/models'){res.writeHead(200,{'Content-Type':'application/json'});return res.end(JSON.stringify({data:[{id:'ui-fixture',supported_reasoning_levels:['high',{effort:'xhigh'},'max']}]}));}
 if(req.url.startsWith('/plugins/'))return catalogFixtureResponse(req,res,pluginCatalogFixture);
 const request=JSON.parse(body);assert.equal(request.model,'ui-fixture');
 const structured=(message,data)=>message+'\n'+fence+'nuvora\n'+JSON.stringify(data)+'\n'+fence;
 const system=String(request.messages[0].content);
 const current=system.match(/Current user-selected TODO: "([^"]+)"/)?.[1];
 if(request.messages.at(-1)?.content==='Verify live usage'){
   const emit=data=>'data: '+JSON.stringify(data)+'\n\n';
   res.writeHead(200,{'Content-Type':'text/event-stream'});
   finishUsage=()=>res.end(emit({choices:[{finish_reason:'stop'}]})+emit({choices:[],usage:{prompt_tokens:21,completion_tokens:4}})+'data: [DONE]\n\n');
   res.write(emit({choices:[{delta:{content:'A live reply.'}}],usage:{prompt_tokens:21,completion_tokens:2}}));
   return;
 }
 let text;
 if(current) {
   taskRequests.push({title:current,request});
   if(current==='Check cancellation'){
     res.writeHead(200,{'Content-Type':'text/event-stream'});
     res.write('data: '+JSON.stringify({choices:[{delta:{content:'Working…'}}]})+'\n\n');
     return;
   }
   text=current==='Write task report'
     ?structured('Report ready.',{edits:[{path:'task-report.txt',content:'Input verified.\n'}]})
     :'Second task ready for review.';
 } else if(String(request.messages.at(-1)?.content).includes('Document lookup token')){
   documentRequests.push(request.messages.at(-1).content);
   text='Read the attachment text.';
 } else if(String(request.messages.at(-1)?.content).includes('Context budget fixture')){
   text='Context fixture reply.';
 } else if(String(request.messages.at(-1)?.content).includes('New renderer plan')){
   text=structured('Renderer plan ready.',{tasks:['Renderer plan step']});
 } else if(String(request.messages.at(-1)?.content).includes('Merge review fixture separate')){
   text=structured('Review merged lines.',{edits:[{path:'sample.ts',content:'first base\nkeep\nlast proposal\n'}]});
 } else if(String(request.messages.at(-1)?.content).includes('Merge review fixture overlap')){
   text=structured('Review conflict resolution.',{edits:[{path:'sample.ts',content:'first proposal\nkeep\nlast base\n'}]});
 } else if(String(request.messages.at(-1)?.content).includes('Review grouped changes')){
   text=structured('Two related files.',{edits:[
     {path:'review/new.txt',content:'Keep <review> literal\n'},
     {path:'sample.ts',content:'export const value = 3;\n'},
   ]});
 } else if(String(request.messages.at(-1)?.content).includes('Apply authorized edit')){
   text=structured('The note is ready.',{edits:[{path:'authorized.txt',content:'An authorized edit\n'}]});
 } else if(String(request.messages.at(-1)?.content).includes('Review a sandboxed rename')){
   const move=(source,destination)=>({
     plugin:'nuvora-restricted-command',tool:'run',
     args:{program:'/usr/bin/mv',argv:JSON.stringify(['--',source,destination])},
   });
   text=structured('Review two fixture commands.',{plugins:[
     move('draft-note.txt','final-note.txt'),move('final-note.txt','draft-note.txt'),
   ]});
 } else if(String(request.messages.at(-1)?.content).includes('Reject grouped changes')){
   text=structured('Two optional files.',{edits:[
     {path:'optional-a.txt',content:'Optional A'},
     {path:'optional-b.txt',content:'Optional B'},
   ]});
 } else if(system.includes('Draft a reusable Skill')) {
   text=JSON.stringify({name:'Release summary',body:'Summarize the changes in one paragraph.'});
 } else if(system.includes('Answer the scheduled user request')) {
   assert.equal(request.messages.length,2);
   text='Saved scheduled reply.';
 } else text=system.includes('Draft a Narrow Signal plugin')?JSON.stringify({...examplePlugin,modes:['plan','build'],version:'1.1.0'}):
   system.includes('text-stats') && String(request.messages.at(-1)?.content).includes('selected')?structured('Run word count.',{plugins:[{plugin:'text-stats',tool:'count',args:{text:'Hello World'}}]}):
   sends++===0?structured('可以开始。',{tasks:['修改常量']}):
     structured('改动如下。',{edits:[{path:'sample.ts',content:'export const value = 2;\n'}]});
 res.writeHead(200,{'Content-Type':'text/event-stream'});res.write('data: '+JSON.stringify({choices:[{delta:{content:text}}]})+'\n\n');res.end('data: '+JSON.stringify({choices:[{finish_reason:'stop'}],usage:{prompt_tokens:12,completion_tokens:8,prompt_tokens_details:{cached_tokens:9}}})+'\n\ndata: [DONE]\n\n');});
await new Promise(r=>model.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+model.address().port+'/v1';
const nativeReminders={supported:()=>true,prepare:()=>true,notify:async()=>true};
let signInEnabled=false;
const startupStatus=()=>({supported:true,enabled:signInEnabled});
const nativeStartup={status:startupStatus,setEnabled:value=>{signInEnabled=value;return startupStatus();}};
let systemScheduled=false;
const schedulerStatus=async()=>({supported:true,enabled:systemScheduled});
const nativeScheduler={status:schedulerStatus,setEnabled:async value=>{systemScheduled=value;return schedulerStatus();}};
const app=await startServer({dir,root,nativeReminders,nativeStartup,nativeScheduler});let browser;
const inbox=[];
const adminToken=randomUUID();
const syncService=await serveSync({dir:path.join(dir,'sync-service'),host:'127.0.0.1',port:0,invite:'browser-sync-invite',admin:adminToken,
 mail:async message=>{inbox.push(message);}});
const syncBase='http://127.0.0.1:'+syncService.port;
const restoreStudio=useStudioFixture(syncBase);
try{
 const pathToChrome=process.env.NUVORA_CHROMIUM;
 browser=await chromium.launch(pathToChrome ? {executablePath:pathToChrome,headless:true} : {channel:'chrome',headless:true});
 const context=await browser.newContext({viewport:{width:1360,height:800}});

 const page=await context.newPage();await knownPreferences(page);page.setDefaultTimeout(10000);page.on('pageerror',error=>errors.push(error.message));
 const staleResults=[];
 const workspaceSelections={work:new Set(),daily:new Set()};
 page.on('request',request=>{
   const url=new URL(request.url());
   if(url.pathname==='/api/workspace'&&url.searchParams.has('session'))
     workspaceSelections[request.headers()['x-nuvora-core']]?.add(url.searchParams.get('session'));
 });
 const sentPayloads=[];
 page.on('request',request=>{if(request.url().endsWith('/api/prompt'))sentPayloads.push(request.postDataJSON());});
 const act=name=>page.locator('[data-act="'+name+'"]').filter({visible:true}).first();
 const closePanel=async()=>{if(await page.locator('[data-motion-kind=panel]:not([data-state=leaving]) .context-panel').count())await page.locator('.panel-heading .icon-button').click();await page.locator('.context-panel').waitFor({state:'detached'});};
 const closeModal=async()=>{if(await page.locator('#modal[open]').count())await act('close').click();await page.locator('#modal').waitFor({state:'hidden'});};
 const preferences=async tab=>{
   await closeModal();await closePanel();
   await openPreferences(page);
   if(tab)await page.locator('#modal [data-act=pref-tab][data-v="'+tab+'"]').click();
 };
 const advancedPlugins=async()=>{
   await closeModal();await closePanel();
   await openWorkspaceTool(page,'plugins');
   await page.locator('.plugin-content > button.full-width').click();
   await act('plugin-list').click();
   await page.locator('.plugin-tabs').waitFor();
 };
 const send=async text=>{
   const count=await page.locator('.message.assistant').count();
   await page.locator('#prompt').fill(text);await page.locator('#prompt').press('ControlOrMeta+Enter');
   await page.waitForFunction(n=>document.querySelectorAll('.message.assistant:not(.live-message)').length>n,count);
   await page.locator('.live-message').waitFor({state:'detached'});
 };
 await page.goto(app.address+'/work');await page.locator('#prompt').waitFor();
 assert.equal(await page.locator('.app-frame').count(),1);assert.equal(await page.locator('.shell').count(),0);
 assert.equal(await page.locator('.core-switch button').first().innerText(),'日常');
 await preferences('permissions');
 const permissions=page.locator('.permission-settings');
 await permissions.getByText('生效能力与范围',{exact:true}).waitFor();
 assert.equal(await permissions.locator('.permission-block').first().locator('.permission-row').count(),5);
 await permissions.getByText('builtin:workspace',{exact:true}).waitFor();
 await permissions.getByPlaceholder('工具来源 ID（如 text-stats）').fill('fixture-permission');
 await permissions.getByRole('button',{name:'保存规则'}).click();
 const fixtureRule=permissions.locator('.permission-row').filter({hasText:'fixture-permission'});
 await fixtureRule.getByRole('button',{name:'删除'}).click();
 await fixtureRule.waitFor({state:'detached'});
 await closeModal();
 assert.equal(await page.locator('.usage-summary').getAttribute('open'),null);
 assert.equal(await page.locator('.todo-dock').count(),0);
 const taskToggle=page.locator('[data-feature=tasks]');
 const column=page.locator('.conversation-column');
 await page.waitForFunction(()=>!document.querySelector('.work-area')?.getAnimations().some(animation=>animation.playState==='running'));
 const conversation=await column.boundingBox();
 await taskToggle.click();
 await page.locator('.todo-dock #add-task').waitFor();
 assert.deepEqual(await column.boundingBox(),conversation,'Opening tasks must leave the reading column in place');
 await page.locator('#add-task input').fill('Keep this unfinished task draft');
 await page.locator('#prompt').fill('A separate message draft');
 assert.equal(await page.locator('#add-task input').inputValue(),'Keep this unfinished task draft');
 await page.locator('#add-task input').fill('');await page.locator('#prompt').fill('');
 await page.locator('[data-feature=tasks]').click();await page.locator('.todo-dock').waitFor({state:'detached'});
 await page.locator('[data-feature=tasks]').click();await page.locator('.todo-dock').waitFor();
 await page.reload();await taskToggle.waitFor();
 assert.equal(await page.locator('.todo-dock').count(),0);
 assert.equal(await page.locator('.usage-summary').getAttribute('open'),null);
 assert.equal(await page.locator('#workspace-tools:popover-open').count(),0);
 assert.equal(await page.locator('#composer-options:popover-open').count(),0);
 checks.push('two-pane workspace, optional tools, independent drafts and tasks on demand');
 await interfaceLanguage(page, 'en');
 await preferences('models');
 await page.locator('#model-service').selectOption('local:ollama');
 const modelForm=page.locator('#model-form');
 await modelForm.locator('input[name=base]').fill(base);
 await modelForm.locator('[data-act=discover]').click();
 const options=locator=>locator.locator('option').evaluateAll(items=>items.map(item=>item.value));
 const advancedEffort=modelForm.locator('#provider-effort');
 await modelForm.locator('#service-model option[value="model:ui-fixture"]').waitFor({state:'attached'});
 await modelForm.locator('#model-id').fill('gpt-5');
 assert.deepEqual(await options(advancedEffort),['default','minimal','low','medium','high']);
 await modelForm.locator('#model-id').fill('gpt-6.2-astra');
 assert.deepEqual(await options(advancedEffort),['default','low','medium','high','xhigh','max']);
 await modelForm.locator('#provider-kind').selectOption('opencode');
 assert.equal(await advancedEffort.isDisabled(),true);
 await modelForm.locator('#provider-kind').selectOption('compatible');
 await modelForm.locator('#service-model').selectOption('model:ui-fixture');
 assert.deepEqual(await options(advancedEffort),['default','high','xhigh','max']);
 await modelForm.locator('.preferences-save button').click();
 await page.locator('#modal').waitFor({state:'hidden'});
 assert.equal(await page.locator('.model-select .model-name').innerText(),'ui-fixture');
 checks.push('Solid default route and native model discovery/save');
 const effort = page.getByRole('combobox',{name:'Reasoning effort'});
 assert.deepEqual(await options(effort),['default','high','xhigh','max']);
 await effort.selectOption('max');
 await effort.waitFor({state:'visible'});
 await page.waitForFunction(()=>document.querySelector('.composer-effort select:enabled')?.value==='max');
 await page.reload();
 assert.equal(await effort.inputValue(),'max');
 assert.deepEqual(await options(effort),['default','high','xhigh','max']);
 await effort.selectOption('default');
 await page.waitForFunction(()=>document.querySelector('.composer-effort select:enabled')?.value==='default');

 let stallCatalog = true;
 const catalogAccounts = [];
 let catalogOpened = 0;
 const catalogRoute = '**/api/chatgpt-plan';
 await page.route(catalogRoute,async route=>{
   if(route.request().method()==='GET') {
     catalogOpened++;
     return route.fulfill({json:{accounts:['fixture','second'].map(id=>({id,label:id,sharing:true,signedIn:true})),
       pending:false,persistent:true}});
   }
   catalogAccounts.push(route.request().postDataJSON().account);
   if(stallCatalog) {
     await new Promise(resolve=>setTimeout(resolve,450));
     return route.fulfill({status:504,json:{code:'chatGptModelsTimeout'}});
   }
   return route.fulfill({json:{models:[{slug:'chat-fixture',name:'Chat fixture',supportedEfforts:['low','xhigh']}]}});
 });
 assert.equal(await page.locator('.composer-chatgpt-trigger').count(),0);
 await preferences('models');
 const chatModels=page.locator('[data-chatgpt-plan]');
 assert.equal(await chatModels.count(),0);
 assert.equal(catalogOpened,0);
 await page.locator('#model-service').selectOption('chatgpt-plan');
 await chatModels.locator('[data-plan-action=models]').click();
 assert.equal(catalogOpened,1);
 await chatModels.getByText('Loading ChatGPT models…',{exact:true}).waitFor();
 await chatModels.getByText('Loading ChatGPT models timed out. Try again.',{exact:true}).waitFor();
 stallCatalog=false;
 await chatModels.locator('[data-plan-action=models]').click();
 await chatModels.locator('#plan-model option[value=chat-fixture]').waitFor({state:'attached'});
 await chatModels.locator('#plan-account').selectOption('second');
 await chatModels.locator('#plan-model option[value=chat-fixture]').waitFor({state:'attached'});
 assert.deepEqual(catalogAccounts,['fixture','fixture','second']);
 const modelSave = '**/api/settings';
 await page.route(modelSave,async route=>{
   const payload=route.request().postDataJSON();
   assert.equal(payload.provider.planAccount,'second');
   assert.equal(payload.provider.model,'chat-fixture');
   return route.fulfill({json:{active:payload.active,providers:[{...payload.provider,hasKey:true,planLabel:'second'}]}});
 });
 await chatModels.locator('#plan-model').selectOption('chat-fixture');
 assert.deepEqual(await options(chatModels.locator('#plan-effort')),['default','low','xhigh']);
 await chatModels.locator('#plan-effort').selectOption('xhigh');
 const savedPlanModel=page.waitForResponse(response=>response.url().endsWith('/api/settings') && response.request().method()==='POST');
 await chatModels.locator('[data-plan-action=use]').click();
 const planPayload=(await savedPlanModel).request().postDataJSON().provider;
 assert.equal(planPayload.model,'chat-fixture');
 assert.equal(planPayload.effort,'xhigh');
 assert.deepEqual(planPayload.supportedEfforts,['low','xhigh']);
 await closeModal();
 await page.unroute(modelSave);
 await page.unroute(catalogRoute);
 await page.reload();
 checks.push('composer reasoning saves and manually selected ChatGPT setup recovers from model catalog timeouts');
 const secondProject=path.join(dir,'another-project');fs.mkdirSync(secondProject);
 fs.writeFileSync(path.join(secondProject,'other.ts'),'export const other = true;\n');
 await page.locator('.project-picker .subtle-link').click();
 await page.locator('#project-form [name=root]').fill(secondProject);
 await page.locator('#project-form button.primary').click();
 await page.locator('.project-crumb > span').getByText('another-project',{exact:true}).waitFor();
 await page.locator('#project-select').selectOption(root);
 await page.locator('.project-crumb > span').getByText('demo',{exact:true}).waitFor();
 assert.equal(await page.locator('#project-select option:checked').getAttribute('value'),root);
 checks.push('project picker and dropdown update both the view and API project scope');
 await page.getByRole('button',{name:'Plan',exact:true}).click();
 await send('New renderer plan');
 await openUsageSummary(page);
 assert.equal(await page.locator('[data-usage=input]').innerText(),'12');
 assert.equal(await page.locator('[data-usage=output]').innerText(),'8');
 assert.equal(await page.locator('[data-usage=turns]').innerText(),'1');
 assert.equal(await page.locator('[data-usage=cache-hit]').innerText(),'75%');
 assert.equal(await page.locator('[data-usage=cache-hit]').getAttribute('title'),'9 / 12');
 await openUsageSummary(page);
 await page.locator('.usage-scope').selectOption('project');
 assert.equal(await page.locator('[data-usage=input]').innerText(),'12');
 await openUsageSummary(page);
 await page.locator('.usage-scope').selectOption('core');
 assert.equal(await page.locator('[data-usage=output]').innerText(),'8');
 await openUsageSummary(page);
 await page.locator('.usage-scope').selectOption('session');
 await page.keyboard.press('Escape');
 await whileResponseIsHeld(page,'**/api/plan',()=>page.locator('.plan-review .button.primary').click(),async()=>{
   assert.equal(await page.locator('.plan-review .button:disabled').count(),2);
 });
 if(await taskToggle.getAttribute('aria-expanded')==='false')await taskToggle.click();
 await page.locator('.tasks li').getByText('Renderer plan step',{exact:true}).waitFor();
 assert.equal(await page.locator('.task-list').count(),1);
 await page.locator('#add-task input').fill('Editable migration task');
 await page.locator('#add-task button').click();
 const task=page.locator('.todo-entry').filter({hasText:'Editable migration task'});
 await task.waitFor();
 assert.equal(await page.locator('#add-task input').inputValue(),'');
 await task.locator('.todo-menu summary').click();
 await task.locator('[data-act=task-edit]').click();
 await page.locator('#edit-task input').fill('Updated migration task');
 await page.locator('#edit-task button.primary').click();
 const todoInput=page.locator('#add-task input');
 const updatedTask=page.locator('.todo-entry').filter({hasText:'Updated migration task'});
 await updatedTask.waitFor();
 await todoInput.fill('Draft during a task update');
 await updatedTask.locator('input[type=checkbox]').check();
 await updatedTask.locator('input[checked]').waitFor();
 assert.equal(await todoInput.inputValue(),'Draft during a task update');
 await todoInput.fill('');
 await page.locator('#prompt').fill('Include this supplement when running the task.');
 await page.locator('.todo-focus [data-act=task-run]').click();
 await page.locator('[data-act=un-task]').waitFor();
 await page.locator('#composer button[type=submit]').click();
 await page.locator('.todo-review [data-act=task-accept]').waitFor();
 const boundTask=sentPayloads.at(-1).taskId;
 assert.ok(boundTask);
 assert.equal(sentPayloads.at(-1).text,'Include this supplement when running the task.');
 await act('task-retry-ask').click();
 await act('task-retry').click();
 await page.locator('[data-act=un-task]').waitFor();
 await page.locator('#prompt').fill('Redo with this detail.');
 await page.locator('#prompt').press('ControlOrMeta+Enter');
 await page.locator('.todo-review [data-act=task-accept]').waitFor();
 assert.equal(sentPayloads.at(-1).taskId,boundTask);
 assert.equal(sentPayloads.at(-1).text,'Redo with this detail.');
 await page.locator('.todo-review [data-act=task-accept]').click();
 await page.locator('.todo-review').getByText('Completed',{exact:true}).waitFor();
 await closePanel();
 await page.locator('.mode-switch button').last().click();
 checks.push('plan approval, task editing, sending a supplement, redo, and task completion');
 await page.locator('[data-feature=files]').click();
 await page.locator('.file-row').filter({hasText:'sample.ts'}).click();
 await page.locator('.source-header button').last().click();
 await closePanel();
 await send('Review grouped changes');
 await page.locator('.review-trigger').click();
 const batch=page.locator('.edit-group').filter({hasText:'review/new.txt'});
 const changed=batch.locator('.file-review').filter({hasText:'sample.ts'});
 await changed.locator('summary').click();
 await changed.locator('.diff-remove code').getByText(/value = 1/).waitFor();
 await changed.locator('.diff-add code').getByText(/value = 3/).waitFor();
 fs.writeFileSync(path.join(root,'sample.ts'),'External edit\n');
 await batch.getByRole('button',{name:'Apply pending edits (2)',exact:true}).click();
 await page.locator('#toast').getByText(/file changed on disk/i).waitFor();
 assert.equal(fs.readFileSync(path.join(root,'sample.ts'),'utf8'),'External edit\n');
 fs.writeFileSync(path.join(root,'sample.ts'),'export const value = 1;\n');
 await batch.getByRole('button',{name:'Apply pending edits (2)',exact:true}).click();
 await batch.getByRole('button',{name:'Undo applied edits (2)',exact:true}).waitFor();
 assert.equal(fs.readFileSync(path.join(root,'sample.ts'),'utf8'),'export const value = 3;\n');
 assert.equal(fs.readFileSync(path.join(root,'review/new.txt'),'utf8'),'Keep <review> literal\n');
 await batch.getByRole('button',{name:'Undo applied edits (2)',exact:true}).click();
 await batch.locator('summary small').getByText('Undone',{exact:true}).last().waitFor();
 assert.equal(fs.existsSync(path.join(root,'review/new.txt')),false);
 await closePanel();
 checks.push('native review panel, line diffs, external conflict, grouped apply and undo');
 // Operation approval lives beside the composer's plus button and saves immediately.
 const approvalTrigger=page.getByRole('button',{name:'Operation approval · Manual approval',exact:true});
 await approvalTrigger.click();
 const approvalMenu=page.locator('#composer-approval-options');
 await approvalMenu.waitFor();
 assert.deepEqual(await approvalMenu.locator('button strong').allTextContents(),
   ['Manual approval','Automatic approval','Full access']);
 await approvalMenu.getByRole('button',{name:/^Automatic approval/}).click();
 await page.getByRole('button',{name:'Operation approval · Automatic approval',exact:true}).waitFor();
 await send('Apply authorized edit');
 const authorizedFile=path.join(root,'authorized.txt');
 assert.equal(fs.readFileSync(authorizedFile,'utf8'),'An authorized edit\n');
 assert.equal(await page.locator('.inline-review').count(),0);
 await page.getByRole('button',{name:'File changes',exact:true}).click();
 const authorized=page.locator('.file-review').filter({hasText:'authorized.txt'});
 await authorized.getByText('Applied',{exact:true}).waitFor();
 await authorized.locator('summary').click();
 await authorized.locator('[data-act=edit-undo]').click();
 await authorized.getByText('Undone',{exact:true}).waitFor();
 assert.equal(fs.existsSync(authorizedFile),false);
 await closePanel();
 await page.getByRole('button',{name:'Operation approval · Automatic approval',exact:true}).click();
 await page.locator('#composer-approval-options').getByRole('button',{name:/^Manual approval/}).click();
 await page.getByRole('button',{name:'Operation approval · Manual approval',exact:true}).waitFor();
 checks.push('automatic file application, accessible change history and undo');
 const sandboxedCommands=page.getByRole('checkbox',{name:'Allow sandboxed command suggestions'});
 if(await sandboxedCommands.isVisible()){
   const draft=path.join(root,'draft-note.txt'),finalNote=path.join(root,'final-note.txt');
   fs.writeFileSync(draft,'Rename this fixture\n');
   await sandboxedCommands.check();
   await send('Review a sandboxed rename');
   assert.equal(sentPayloads.at(-1).restrictedCommands,true);
   const request=page.locator('.tool-review').filter({hasText:'nuvora-restricted-command'});
   await request.first().locator('button.primary').click();
   await page.locator('.review-trigger').click();
   const renameGroups=page.locator('.edit-group').filter({hasText:'final-note.txt'});
   const rename=renameGroups.first();
   const deletion=rename.locator('.file-review').filter({hasText:'draft-note.txt'});
   await deletion.getByText('File deletion',{exact:true}).waitFor();
   await deletion.locator('summary').click();
   await deletion.locator('.diff-remove code').getByText(/Rename this fixture/).waitFor();
   assert.equal(await deletion.locator('[data-act=edit-merge]').count(),0);
   assert.equal(fs.existsSync(draft),true);
   assert.equal(fs.existsSync(finalNote),false);
   await rename.getByRole('button',{name:'Apply pending edits (2)',exact:true}).click();
   await rename.getByRole('button',{name:'Undo applied edits (2)',exact:true}).waitFor();
   assert.equal(fs.existsSync(draft),false);
   assert.equal(fs.readFileSync(finalNote,'utf8'),'Rename this fixture\n');
   await closePanel();
   await request.locator('button.primary').click();
   await page.locator('.review-trigger').click();
   const correction=renameGroups.last();
   await correction.getByRole('button',{name:'Apply pending edits (2)',exact:true}).waitFor();
   assert.equal(await renameGroups.count(),2);
   await correction.getByRole('button',{name:'Apply pending edits (2)',exact:true}).click();
   await correction.getByRole('button',{name:'Undo applied edits (2)',exact:true}).waitFor();
   assert.equal(fs.readFileSync(draft,'utf8'),'Rename this fixture\n');
   await correction.getByRole('button',{name:'Undo applied edits (2)',exact:true}).click();
   await correction.getByText('Undone',{exact:true}).first().waitFor();
   assert.equal(fs.readFileSync(finalNote,'utf8'),'Rename this fixture\n');
   await rename.getByRole('button',{name:'Undo applied edits (2)',exact:true}).click();
   await deletion.getByText('Undone',{exact:true}).waitFor();
   assert.equal(fs.readFileSync(draft,'utf8'),'Rename this fixture\n');
   assert.equal(fs.existsSync(finalNote),false);
   await closePanel();
   await sandboxedCommands.uncheck();
   checks.push('two sandboxed renames from one reply have independent file review batches');
 }
 await preferences('skills');
 assert.equal(await page.locator('#modal .preferences-content select').count(),0);
 await act('skill-editor').click();
 await page.locator('#skill-save [name=name]').fill('Migration skill');
 await page.locator('#skill-save [name=body]').fill('Prefer concise migration summaries.');
 await page.locator('#skill-save button.primary').click();
 await page.locator('#modal .skill-list').getByText('Migration skill',{exact:true}).waitFor();
 await closeModal();
 assert.equal(await page.locator('.composer-tools > .composer-options-trigger').count(),1);
 assert.equal(await page.locator('.composer-tools > .attach-trigger').count(),1);
 await page.locator('.composer-options-trigger').click();
 await page.locator('[data-compose-picker=skills]').click();
 const skillPicker=page.locator('.compose-extension-list');
 await skillPicker.getByRole('checkbox',{name:/Migration skill/}).check();
 assert.equal(await skillPicker.locator('button').count(),0);
 await page.keyboard.press('Escape');
 await send('Document lookup token skill-check');
 assert.equal(sentPayloads.at(-1).skillIds.length,1);
 assert.ok(documentRequests.at(-1).includes('Document lookup token'));
 checks.push('native Skill creation, selection and send');
 await advancedPlugins();
 await page.locator('.plugin-developer-actions summary').click();
 await act('plugin-example').click();
 const buildOnlyPlugin=JSON.parse(await page.locator('#plugin-save textarea').inputValue());
 buildOnlyPlugin.modes=['build'];await page.locator('#plugin-save textarea').fill(JSON.stringify(buildOnlyPlugin));
 await page.locator('#plugin-save button.primary').click();
 await act('plugin-enable').click();
 await closeModal();
 const nativePlugin=page.locator('.plugin-select-row').filter({hasText:examplePlugin.id});
 assert.equal(await nativePlugin.locator('input[type=checkbox]').count(),0);
 await closePanel();
 await page.locator('.mode-switch button').first().click();
 assert.equal(await page.locator('.selection-chips button').count(),0);
 await page.locator('.mode-switch button').last().click();
 await page.locator('.composer-options-trigger').click();
 assert.equal(await page.locator('#composer-options [data-compose-picker=plugins]').count(),0);
 await page.keyboard.press('Escape');
 await send('Run the selected text plugin');
 const pending=page.locator('.tool-review').filter({hasText:'text-stats'});
 await pending.waitFor();
 assert.equal(await page.locator('.tool-result').filter({hasText:examplePlugin.id}).count(),0);
 await pending.locator('button.primary').click();
 await page.locator('.tool-result pre').getByText(/"words":\s*2/).waitFor();
 await send('Reject this selected plugin request');
 await page.locator('.tool-review').getByRole('button',{name:'Reject',exact:true}).click();
 await page.locator('.tool-result').last().getByText('Rejected',{exact:true}).waitFor();
 checks.push('plugin activation/selection, explicit approval and result');
 await advancedPlugins();
 await page.locator('.plugin-developer-actions summary').click();
 await act('theme-example').click();await page.locator('#plugin-save button.primary').click();
 const theme=page.locator('.plugin-row').filter({hasText:'Deep Blue'});
 await theme.locator('[data-act=plugin-enable]').click();
 await closeModal();
 const nativeTheme=page.locator('.plugin-select-row').filter({hasText:'Deep Blue'});
 assert.equal(await nativeTheme.getByRole('button',{name:'Apply theme',exact:true}).count(),0);
 await page.locator('html[data-plugin-theme]').waitFor();
 await nativeTheme.getByRole('button',{name:'Disable',exact:true}).click();
 await page.locator('html[data-plugin-theme]').waitFor({state:'detached'});
 await closePanel();
 checks.push('theme selection, application and removal on disabling');
 await advancedPlugins();
 await act('plugin-customize').click();
 const profileForm=page.locator('#plugin-customization-form');
 await profileForm.locator('[name=name]').fill('Fixture appearance');
 await profileForm.locator('summary').getByText('Light',{exact:true}).click();
 await profileForm.locator('[name="light.canvas"]').fill('#dbeafe');
 await profileForm.locator('[name=animation]').selectOption('slide');
 await profileForm.locator('[name=durationMs]').fill('5000');
 await profileForm.locator('[name=fit]').selectOption('contain');
 await profileForm.locator('[name=label]').fill('Fixture intro');
 await profileForm.locator('button[value=apply]').click();
 await page.locator('#plugin-customization-media').waitFor();
 await page.waitForFunction(()=>getComputedStyle(document.documentElement).getPropertyValue('--canvas').trim()==='#dbeafe');
 const introFile=page.waitForEvent('filechooser');
 await page.locator('[data-act=plugin-customization-upload][data-v=intro]').click();
 await (await introFile).setFiles([{name:'intro.png',mimeType:'image/png',buffer:fs.readFileSync(new URL('./ocr-sample.png',import.meta.url))}]);
 await page.locator('#plugin-customization-media').getByText('intro.png',{exact:true}).waitFor();
 assert.equal(await page.locator('#plugin-customization-media [data-v=introAudio]').count(),0);
 await preferences('personalization');
 assert.equal(await page.locator('[data-v=introSound], [data-v=introAudio]').count(),0);
 await act('intro-preview').click();
 const intro=page.locator('dialog.startup-intro[data-animation=slide][open]');
 await intro.locator('img.intro-media').waitFor();
 assert.equal(await intro.locator('.intro-media').evaluate(node=>getComputedStyle(node).objectFit),'contain');
 await intro.waitFor({state:'detached'});
 const launchPage=await context.newPage();
 try {
   await launchPage.goto(page.url());
   const launched=launchPage.locator('dialog.startup-intro[data-animation=slide][open]');
   await launched.locator('img.intro-media').waitFor();
   await launched.waitFor({state:'detached'});
   await launchPage.locator('#root:not([data-launching])').waitFor();
 } finally {await launchPage.close();}
 await advancedPlugins();
 await page.locator('#plugin-local-query').fill('fixture appearance');
 const profileRow=page.locator('.plugin-row').filter({hasText:'Fixture appearance'});
 assert.equal(await page.locator('.plugin-row:visible').count(),1);
 await profileRow.locator('[data-act=plugin-theme]').click();
 await page.waitForFunction(()=>getComputedStyle(document.documentElement).getPropertyValue('--canvas').trim()!=='#dbeafe');
 const importFile=page.waitForEvent('filechooser');
 await act('plugin-import').click();
 const importManifest={...examplePlugin,id:'import-review-fixture',name:'Imported fixture tool',runtime:{storage:{images:'binary'}},customization:{
   api:1,permission:'ui.customization',components:{
     composer:{style:{background:'#fedcba'},widget:{html:'<strong>Composer extension fixture</strong>',height:32}},
     reasoning:{reasoning:{control:'menu',label:'Focus'}},
   },
 }};
 await (await importFile).setFiles([{name:'fixture.nuvora-plugin.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(importManifest))}]);
 const importReview=page.locator('#plugin-import-install');
 await importReview.getByRole('heading',{name:/Imported fixture tool/}).waitFor();
 await importReview.getByRole('button',{name:'Install plugin',exact:true}).click();
 const importedPlugin=page.locator('.plugin-row').filter({hasText:'Imported fixture tool'});
 await importedPlugin.locator('[data-act=plugin-enable]').click();
 await importedPlugin.locator('[data-act=plugin-components-reset]').waitFor();
 const widget=page.locator('iframe[data-component-widget=composer]');
 await page.frameLocator('iframe[data-component-widget=composer]').getByText('Composer extension fixture',{exact:true}).waitFor();
 assert.equal(await page.locator('#composer').evaluate(node=>getComputedStyle(node).backgroundColor),'rgb(254, 220, 186)');
 await closeModal();
 await closePanel();
 await page.locator('.composer-effort-trigger').getByText('Focus',{exact:true}).waitFor();
 await page.locator('.composer-effort-trigger').click();
 await page.locator('#composer-effort-options').getByRole('button',{name:'High',exact:true}).click();
 await page.locator('.composer-effort-trigger').getByText('High',{exact:true}).waitFor();
 await page.locator('.composer-effort-trigger').click();
 await page.locator('#composer-effort-options').getByRole('button',{name:'Default',exact:true}).click();
 await preferences('runtime');
 const runtimeForm=page.locator('#runtime-components-form');
 await runtimeForm.locator('[name=storage]').selectOption(importManifest.id);
 await runtimeForm.locator('button.primary').click();
 await runtimeForm.locator('[name=storage]').waitFor();
 assert.equal(await runtimeForm.locator('[name=storage]').inputValue(),importManifest.id);
 await runtimeForm.locator('button[value=reset]').click();
 await page.waitForFunction(()=>document.querySelector('#runtime-components-form select[name=storage]')?.value==='');
 await advancedPlugins();
 await importedPlugin.locator('[data-act=plugin-components-reset]').click();
 await widget.waitFor({state:'detached'});
 await closeModal();await closePanel();
 checks.push('no-code appearance creation, plugin media, startup intro, local search, appearance reset and import review');
 documentRequests.length=0;
 while(await page.locator('.context-chips button').count())await page.locator('.context-chips button').first().click();
 await page.locator('.composer-options-trigger').click();
 const attachmentsChooser=page.waitForEvent('filechooser');
 await page.locator('#composer-options').getByRole('button',{name:'Attach files',exact:true}).click();
 await (await attachmentsChooser).setFiles([
   {name:'two-pages.pdf',mimeType:'application/pdf',buffer:samplePdf(['PDF preview text','Second PDF page'])},
   {name:'notes.docx',mimeType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    buffer:sampleDocx(wordBody('<w:p><w:pPr><w:pStyle w:val="Heading1"/><w:jc w:val="center"/><w:pageBreakBefore/></w:pPr>'+
      '<w:r><w:rPr><w:b/><w:sz w:val="36"/></w:rPr><w:t>Word preview &lt;content&gt;</w:t></w:r></w:p>'+
      '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Region</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Shanghai</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'))},
   {name:'ocr-sample.png',mimeType:'image/png',buffer:fs.readFileSync(new URL('./ocr-sample.png',import.meta.url))},
   {name:'scan.pdf',mimeType:'application/pdf',buffer:fs.readFileSync(new URL('./ocr-scanned.pdf',import.meta.url))},
 ]);
 await page.getByRole('button',{name:'two-pages.pdf',exact:true}).click();
 await page.locator('.attachment-preview').getByText('PDF preview text',{exact:true}).waitFor();
 assert.equal(await page.locator('#pdf-ocr-editor').isVisible(),false);
 assert.equal(await page.locator('[data-act=pdf-ocr-cancel]').isVisible(),false);
 await page.getByRole('button',{name:'Next page',exact:true}).click();
 await page.locator('.attachment-preview').getByText('Second PDF page',{exact:true}).waitFor();
 await page.getByRole('button',{name:'Send only this page',exact:true}).click();
 assert.equal(await page.locator('#pdf-send-count').innerText(),'Pages to send 1 / 2');
 assert.match(await page.locator('.attachment-preview-meta').innerText(),/Pages read 2 \/ 2/);
 await act('close').click();
 const attachmentStatus=name=>page.locator('.attachment-chip').filter({hasText:name}).locator('.attachment-selection');
 assert.equal(await attachmentStatus('two-pages.pdf').innerText(),'Pages to send 1');
 assert.equal(await attachmentStatus('scan.pdf').innerText(),'No pages selected to send');
 await page.getByRole('button',{name:'notes.docx',exact:true}).click();
 await page.locator('#word-preview').getByText('Word preview <content>',{exact:true}).waitFor();
 assert.equal(await page.locator('#word-preview h1.word-page-break strong').innerText(),'Word preview <content>');
 assert.equal(await page.locator('#word-preview h1').evaluate(el=>getComputedStyle(el).textAlign),'center');
 assert.deepEqual(await page.locator('#word-preview table tr td').allTextContents(),['Region','Shanghai']);
 await act('close').click();
 await page.getByRole('button',{name:'ocr-sample.png',exact:true}).click();
 assert.equal(await page.locator('[data-act=attachment-ocr-cancel]').isVisible(),false);
 await page.locator('#attachment-ocr-language').selectOption('chi_sim+eng');
 await page.getByRole('button',{name:'Recognize image text',exact:true}).click();
 const recognizedText=page.locator('#attachment-ocr-result textarea');
 await recognizedText.waitFor({timeout:35_000});
 assert.equal(await page.locator('[data-act=attachment-ocr-cancel]').isVisible(),false);
 const textFromImage=await recognizedText.inputValue();
 assert.match(textFromImage,/NUVORA OCR 4829/);
 assert.match(textFromImage,/本地文字识别/);
 await recognizedText.fill('Edited recognition Local Review 4829');
 await page.getByLabel('Send recognized text only').check();
 await act('close').click();
 assert.equal(await attachmentStatus('ocr-sample.png').innerText(),'Send recognized text only');
 await page.locator('#prompt').fill('Document lookup token');
 await page.locator('#composer button[type=submit]').click();
 await page.getByText('Select at least one page with text in the PDF preview.',{exact:true}).waitFor();
 assert.equal(await page.locator('.message-failure').count(),0);
 assert.equal(await page.locator('#prompt').inputValue(),'Document lookup token');
 const offOrigin=[];
 const checkPdfRequests=request=>{if(/^https?:/.test(request.url())&&!request.url().startsWith(app.address+'/'))offOrigin.push(request.url());};
 context.on('request',checkPdfRequests);
 await page.getByRole('button',{name:'scan.pdf',exact:true}).click();
 const raster=page.locator('#pdf-canvas canvas[data-page="1"]');
 await raster.waitFor({timeout:15_000});
 assert.equal(await raster.evaluate(canvas=>{
   const pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
   return pixels.some((value,offset)=>offset%4===0&&value<60);
 }),true);
 await page.locator('#pdf-ocr-language').selectOption('chi_sim+eng');
 await page.getByRole('button',{name:'Recognize this page',exact:true}).click();
 const pdfEditor=page.locator('#pdf-ocr-editor textarea');
 await pdfEditor.waitFor({timeout:30_000});
 assert.match(await pdfEditor.inputValue(),/NUVORA OCR 4829\s+本地文[字子]识别/);
 assert.match(await page.locator('#pdf-send-count').innerText(),/Pages to send 0 \/ 1/);
 await page.getByRole('button',{name:'Recognize pages without text (2)',exact:true}).click();
 await page.locator('#pdf-ocr-status').getByText('Pages with recognized text 2 / 2',{exact:true}).waitFor({timeout:50_000});
 assert.match(await page.locator('#pdf-send-count').innerText(),/Pages to send 0 \/ 3/);
 await page.locator('#pdf-preview-page').selectOption('2');
 assert.match(await pdfEditor.inputValue(),/NUVORA OCR 4829/);
 await pdfEditor.fill('Corrected scanned page 205');
 await page.getByRole('button',{name:'Send only this page',exact:true}).click();
 assert.equal(await page.locator('#pdf-send-count').innerText(),'Pages to send 1 / 3');
 await act('close').click();
 assert.equal(await attachmentStatus('scan.pdf').innerText(),'Pages to send 1');
 await page.getByRole('button',{name:'scan.pdf',exact:true}).click();
 assert.equal(await page.locator('#pdf-preview-page').inputValue(),'2');
 assert.equal(await pdfEditor.inputValue(),'Corrected scanned page 205');
 await act('close').click();
 context.off('request',checkPdfRequests);
 assert.deepEqual(offOrigin,[]);
 assert.equal(documentRequests.length,0);
 await page.locator('#prompt').fill('Document lookup token');
 await page.locator('#composer button[type=submit]').click();
 await page.getByText('Read the attachment text.',{exact:true}).last().waitFor();
 await page.locator('.message.assistant .message-details summary').last().click();
 await page.locator('.message.assistant .turn-usage').last().waitFor();
 assert.equal(await page.locator('.message.assistant .turn-usage').last().locator('[data-cache-hit] b').innerText(),'75%');
 assert.match(documentRequests[0],/\[PDF page 2\][\s\S]*Second PDF page[\s\S]*Word preview <content>[\s\S]*Region[\s\S]*Shanghai/);
 assert.doesNotMatch(documentRequests[0],/PDF preview text|data:image/);
 assert.match(documentRequests[0],/Edited recognition Local Review 4829/);
 assert.match(documentRequests[0],/\[File "scan\.pdf"\]\n\[PDF page 2\]\nCorrected scanned page 205$/);
 assert.doesNotMatch(documentRequests[0],/\[PDF page [13]\]|NUVORA OCR 4829|%PDF-/);
 checks.push('visual raster PDF preview, single-page plus batch OCR, corrected selected page and local requests only');
 checks.push('PDF page selection and Word table preview preserve the selected model context');

 await page.locator('[data-feature=history]').click();
 await page.locator('.history-scope input').check();
 await page.locator('.history-search input').fill('Corrected scanned page 205');
 await page.locator('.history-search button').click();
 await page.locator('.history-result').filter({hasText:'scan.pdf'}).click();
 await page.locator('.message:focus').waitFor();
 checks.push('native history search and exact message focus');
 await openUsageSummary(page);
 await page.locator('.usage-summary [data-act=context-budget]').click();
 await page.locator('#context-budget').waitFor();await closeModal();
 await openUsageSummary(page);
 await act('usage-report').click();
 await page.locator('#usage-report-result').waitFor();
 await page.locator('#usage-report-result .usage-table td').filter({hasText:'75%'}).first().waitFor();
 assert.match(await page.locator('#usage-report-result [data-cache-coverage]').innerText(),/Replies with cache counts.*Tokens/);
 checks.push('cache hit rate matches reported input in reply details, sidebar and per-model usage');
 const usageDownload=page.waitForEvent('download');
 await page.locator('#usage-export').click();assert.match((await usageDownload).suggestedFilename(),/\.csv$/);
 const reportFilters=page.locator('#usage-report-filters');
 await reportFilters.locator('[name=scope]').selectOption('core');
 assert.equal(await page.locator('#usage-report-result').textContent(),'');
 assert.ok(await page.locator('#usage-export').isDisabled());
 await reportFilters.locator('button[type=submit]').click();
 await page.locator('#usage-export:enabled').waitFor();
 await closeModal();
 checks.push('context budget preview and usage CSV in the new shell');
 const sessionControls=page.locator('.session-list-item:has(.session-row.selected) .session-action-trigger');
 const sessionMenu=page.locator('.session-action-menu:popover-open');
 const originalSessionControl=await sessionControls.getAttribute('popovertarget');
 const originalSessionRow=page.locator(`.session-list-item:has([popovertarget="${originalSessionControl}"]) .session-row`);
 const switchCore=async (name,path)=>{
   await page.getByRole('button',{name,exact:true}).click();
   await page.waitForURL(url=>url.pathname===path);
   await page.locator('#prompt').waitFor();
 };
 await sessionControls.click();
 assert.equal(await sessionMenu.evaluate(menu=>getComputedStyle(menu).animationName),'session-action-open');
 await sessionMenu.getByRole('button',{name:'Rename conversation',exact:true}).click();
 await page.locator('#rename-session input').fill('Migrated session');
 await page.locator('#rename-session button.primary').click();
 await page.getByRole('heading',{name:'Migrated session',exact:true}).waitFor();
 await sessionControls.click();await sessionMenu.getByRole('button',{name:'Local conversation backup',exact:true}).click();
 const archiveDownload=page.waitForEvent('download');
 await whileResponseIsHeld(page,'**/api/session/archive?*',()=>page.locator('[data-act=session-export-archive][data-v=json]').click(),async()=>{
   await closeModal();
   await switchCore('Daily','/daily');
 });
 const exported=await archiveDownload;
 const archive=fs.readFileSync(await exported.path());
 assert.equal(JSON.parse(archive).core,'work');
 if(!/^nuvora-work-.*\.json$/.test(exported.suggestedFilename()))staleResults.push('Export names the newly selected core');
 await switchCore('Work','/work');
 await page.getByRole('heading',{name:'Migrated session',exact:true}).waitFor();
 await sessionControls.click();await sessionMenu.getByRole('button',{name:'Local conversation backup',exact:true}).click();
 const archiveImported=await whileResponseIsHeld(page,'**/api/session/import',async()=>{
   const chooser=page.waitForEvent('filechooser');
   await act('session-import-archive').click();
   await (await chooser).setFiles({name:'session.json',mimeType:'application/json',buffer:archive});
 },()=>preferences('general'));
 const {id:importedSession}=await archiveImported.json();
 assert.ok(importedSession);
 if(workspaceSelections.work.has(importedSession))staleResults.push('Local import switches away from the current conversation');
 await page.locator('#modal[open] #general-form').waitFor();
 await closeModal();
 await originalSessionRow.click();
 checks.push('session rename, scoped JSON export during a core switch and background archive import');
 await preferences('general');
 const backgroundChooser=page.waitForEvent('filechooser');await act('background').click();
 await (await backgroundChooser).setFiles([{name:'background.png',mimeType:'image/png',buffer:fs.readFileSync(new URL('./ocr-sample.png',import.meta.url))}]);
 await page.locator('.project-banner .user-bg').waitFor();
 await page.locator('.theme-option').filter({has:page.locator('[name=theme][value=dark]')}).click();
 await page.locator('#general-form button.primary').click();
 await page.locator('html[data-theme=dark]').waitFor();
 await preferences('desktopPet');
 await page.locator('[data-act=personal-toggle][data-v=pet]').check();
 await closeModal();
 await page.locator('.pet-button').waitFor();
 const currentLocation=page.url();
 await page.locator('#prompt').fill('Retain this draft');
 await page.locator('.pet-button').click();await page.locator('#companion-status').waitFor();
 await act('companion-chat').click();
 await page.locator('#prompt:focus').waitFor();
 assert.equal(page.url(),currentLocation);
 assert.equal(await page.locator('#prompt').inputValue(),'Retain this draft');
 await page.locator('#prompt').fill('');
 await page.getByRole('button',{name:'Daily',exact:true}).click();
 await page.locator('.daily-appearance .user-bg').waitFor();
 await page.getByRole('button',{name:'Work',exact:true}).click();await page.locator('#project-select').waitFor();
 checks.push('shared appearance and in-place companion chat with preserved draft');
 const next=new Date(Date.now()+3600000-new Date().getTimezoneOffset()*60000);
 await preferences('personalization');await act('reminders').click();
 const recurringForm=page.locator('#reminder-form');
 await recurringForm.locator('[name=title]').fill('Weekly fixture reminder');
 await recurringForm.locator('[name=due]').fill(next.toISOString().slice(0,16));
 await recurringForm.locator('[name=repeat]').selectOption('weekly');
 await recurringForm.locator('button[type=submit]').click();
 const recurringReminder=page.locator('.reminder-row').filter({hasText:'Weekly fixture reminder'});
 await recurringReminder.getByText(/Weekly ·/).waitFor();
 await recurringReminder.getByRole('button',{name:'Pause',exact:true}).click();
 await recurringReminder.getByText(/Paused/).waitFor();
 await recurringReminder.getByRole('button',{name:'Edit schedule',exact:true}).click();
 await page.locator('#reminder-form[data-id]').waitFor();
 assert.equal(await recurringForm.locator('[name=repeat]').inputValue(),'weekly');
 await recurringForm.locator('[name=title]').fill('Edited fixture reminder');
 await recurringForm.locator('[name=repeat]').selectOption('daily');
 await recurringForm.locator('button[type=submit]').click();
 const updatedReminder=page.locator('.reminder-row').filter({hasText:'Edited fixture reminder'});
 await updatedReminder.getByText(/Daily ·.*Paused/).waitFor();
 await updatedReminder.getByRole('button',{name:'Resume',exact:true}).click();
 await updatedReminder.getByRole('button',{name:'Pause',exact:true}).waitFor();
 await updatedReminder.getByRole('button',{name:'Remove',exact:true}).click();
 await updatedReminder.waitFor({state:'detached'});
 checks.push('create, edit, pause and resume a repeating reminder');

 await act('scheduled-messages').click();
 const schedule=page.locator('#schedule-form');
 await schedule.locator('textarea').fill('Generate the scheduled report.');
 assert.equal(await schedule.locator('[name=session] option:checked').textContent(),'Migrated session');
 await schedule.locator('[name=due]').fill(next.toISOString().slice(0,16));
 await schedule.locator('button').click();
 await page.locator('.scheduled-row').getByText('Generate the scheduled report.').waitFor();
 const db=new DatabaseSync(path.join(dir,'workspace.sqlite'));
 db.prepare('UPDATE scheduled_messages SET due=? WHERE text=?').run(Date.now()-1000,'Generate the scheduled report.');
 db.close();
 await app.checkSchedules();
 await page.locator('.message.assistant').getByText('Saved scheduled reply.',{exact:true}).waitFor({state:'attached'});
 await page.getByRole('button',{name:'View reply',exact:true}).click();
 await page.locator('.message.assistant:focus').getByText('Saved scheduled reply.').waitFor();
 checks.push('scheduled message creation, live conversation refresh and linked reply');

 await preferences('personalization');await act('reminders').click();await act('scheduled-messages').click();
 await schedule.locator('textarea').fill('Daily scheduled fixture');
 await schedule.locator('[name=due]').fill(next.toISOString().slice(0,16));
 await schedule.locator('[name=repeat]').selectOption('daily');
 await schedule.locator('button[type=submit]').click();
 const repeating=page.locator('.scheduled-row').filter({hasText:'Daily scheduled fixture'});
 await repeating.getByRole('button',{name:'Pause',exact:true}).click();
 await repeating.getByText('Paused',{exact:true}).waitFor();
 await repeating.getByRole('button',{name:'Edit schedule',exact:true}).click();
 await page.locator('#schedule-form[data-id]').waitFor();
 assert.equal(await schedule.locator('[name=repeat]').inputValue(),'daily');
 await schedule.locator('textarea').fill('Edited daily scheduled fixture');
 await schedule.locator('button[type=submit]').click();
 const editedSchedule=page.locator('.scheduled-row').filter({hasText:'Edited daily scheduled fixture'});
 await editedSchedule.getByRole('button',{name:'Resume',exact:true}).click();
 const beforeManual=await editedSchedule.locator('small').first().textContent();
 await editedSchedule.getByRole('button',{name:'Run now',exact:true}).click();
 await editedSchedule.getByRole('button',{name:'View reply',exact:true}).waitFor();
 assert.equal(await editedSchedule.locator('small').first().textContent(),beforeManual);
 await editedSchedule.getByRole('button',{name:'Run history',exact:true}).click();
 const history=page.locator('#schedule-run-list');
 await history.getByText(/Manual run/).waitFor();
 await history.getByRole('button',{name:'View reply',exact:true}).click();
 await page.locator('.message.assistant:focus').getByText('Saved scheduled reply.').waitFor();
 checks.push('edit and pause a repeating prompt, run it without changing its next time, and open its history reply');


  await advancedPlugins();
 await act('plugin-catalog').click();
 const catalogPanel=page.locator('#plugin-catalog');
 const catalogCards=catalogPanel.locator('.catalog-plugin');
 const catalogQuery=page.locator('#plugin-catalog-query');
 const jsonCard=catalogCards.filter({has:page.getByRole('heading',{name:'JSON Formatter',exact:true})});
 await jsonCard.waitFor();
 await catalogQuery.fill('JSON Formatter');
 assert.equal(await catalogCards.count(),1);
 assert.equal(await catalogPanel.locator('select').count(),0);
 await catalogQuery.fill('plugin-that-does-not-exist');
 await catalogPanel.getByText('No matching plugins.',{exact:true}).waitFor();
 await catalogQuery.fill('JSON Formatter');
 await jsonCard.getByRole('button',{name:'Review installation'}).click();
 const reviewArea=page.locator('.plugin-package-review');
 await reviewArea.getByText('No project file access',{exact:true}).waitFor();
 await reviewArea.getByText('View manifest and code',{exact:true}).click();
 assert.match(await reviewArea.locator('.plugin-digest').innerText(),/SHA-256 · [a-f0-9]{64}/);
 await reviewArea.getByRole('button',{name:'Install plugin',exact:true}).click();
 await jsonCard.getByText('Installed',{exact:true}).waitFor();
 await catalogQuery.fill('');
 await catalogPanel.locator('#plugin-catalog-sources summary').click();
 const sourceForm=page.locator('#plugin-catalog-source-form');
 await sourceForm.locator('[name=name]').fill('Team fixture catalog');
 await sourceForm.locator('[name=url]').fill('http://127.0.0.1:'+model.address().port+'/plugins/index.json');
 await sourceForm.getByRole('button',{name:'Add source',exact:true}).click();
 const teamCard=catalogCards.filter({has:page.getByRole('heading',{name:catalogTool.name,exact:true})});
 await teamCard.getByRole('button',{name:'Review installation'}).click();
 await reviewArea.getByText(/Team fixture catalog · http/).waitFor();
 await reviewArea.getByRole('button',{name:'Install plugin',exact:true}).click();
 await teamCard.getByText('Installed',{exact:true}).waitFor();
 pluginCatalogFixture=catalogRelease({...catalogTool,version:'1.1.0',tools:catalogTool.tools.map(tool=>({...tool,files:'selected'}))});
 await catalogPanel.getByRole('button',{name:'Check for updates',exact:true}).click();
 await teamCard.getByRole('button',{name:'Review update',exact:true}).click();
 await reviewArea.getByText(/1\.0\.0 → 1\.1\.0/).waitFor();
 await reviewArea.getByText('Read selected project files',{exact:true}).waitFor();
 await reviewArea.getByText('View installed manifest · 1.0.0',{exact:true}).click();
 await reviewArea.getByText('No project file access',{exact:true}).waitFor();
 await reviewArea.getByRole('button',{name:'Update plugin',exact:true}).click();
 await teamCard.getByText('Installed',{exact:true}).waitFor();
 await catalogPanel.locator('#plugin-catalog-sources summary').click();
 await catalogPanel.getByRole('button',{name:'Remove source',exact:true}).click();
 await teamCard.waitFor({state:'detached'});
 await page.locator('#modal .plugin-tabs [data-act=plugin-list]').click();
 const teamLocal=page.locator('.plugin-row').filter({has:page.getByRole('heading',{name:catalogTool.name,exact:true})});
 await teamLocal.getByText(catalogTool.id+' · 1.1.0',{exact:true}).waitFor();
 checks.push('new workspace plugin catalog review, custom source, update and installation');

 await closeModal();await closePanel();
  const syncAuth={email:'desktop-test@example.invalid',password:'a test-only synchronization password',invite:'browser-sync-invite'};
 await preferences('sync');
 for(const [name,value] of Object.entries(syncAuth)){
   await page.locator('#sync-auth [name='+name+']').fill(value);
 }
 await page.locator('#sync-auth button[value=register]').click();
 await page.getByRole('button',{name:'Sync this conversation',exact:true}).click();
 await page.locator('#live-sync-status').getByText('Synced',{exact:true}).waitFor();
 await page.getByRole('button',{name:'Sync now',exact:true}).click();
 const shared=page.locator('.live-sync-threads [data-act=live-open]').first();
 await shared.waitFor();
 const sharedId=await shared.getAttribute('data-v');
 await act('close').click();
 const prompt=page.locator('#prompt');
 await prompt.fill('Draft stays while messages arrive');
 await prompt.evaluate(node=>{node.focus();node.setSelectionRange(6,11);});

 const remote=(route,body,token='')=>fetch(syncBase+'/v1/'+route,{
   method:'POST',headers:{'Content-Type':'application/json','X-Nuvora-Sync':'1',...(token?{Authorization:'Bearer '+token}:{})},body:JSON.stringify(body),
 });
 const account=await remote('login',syncAuth);
 assert.equal(account.status,200);
 const {token}=await account.json();
 const incoming=await remote('live/exchange',{id:sharedId,core:'work',after:0,messages:[
   {origin:randomUUID(),role:'user',text:'Arrived from the second device.',created:Date.now()},
 ]},token);
 assert.equal(incoming.status,200);
 await incoming.json();
 await page.locator('.message.user').getByText('Arrived from the second device.',{exact:true}).waitFor();
 assert.equal(await prompt.inputValue(),'Draft stays while messages arrive');
 assert.deepEqual(await prompt.evaluate(node=>[document.activeElement===node,node.selectionStart,node.selectionEnd]),[true,6,11]);
 await preferences('sync');
 await page.getByRole('button',{name:'Pause sync',exact:true}).click();
 await page.locator('#live-sync-status').getByText('Sync paused',{exact:true}).waitFor();
 checks.push('account sign-in, sharing, manual and automatic sync, and preserving a draft');

 const generalSettings=page.locator('#modal[open] #general-form');
 const generalTab=async()=>{
   await page.locator('#modal .preftab[data-v=general]').click();
   await generalSettings.waitFor();
 };
 await whileResponseIsHeld(page,'**/api/sync/push',()=>act('sync-push').click(),generalTab);
 if(!await generalSettings.isVisible())staleResults.push('Cloud backup reopens Sync after leaving its tab');
 await preferences('sync');
 const backup=act('sync-pull');
 await backup.waitFor();
 const syncingSessionControl=await sessionControls.getAttribute('popovertarget');
 const restored=await whileResponseIsHeld(page,'**/api/sync/pull',()=>backup.click(),generalTab);
 const {id:restoredSession}=await restored.json();
 assert.ok(restoredSession);
 if(!await generalSettings.isVisible()||workspaceSelections.work.has(restoredSession))staleResults.push('Cloud restore closes the current settings tab or changes the conversation');
 await closeModal();
 const syncingSessionRow=page.locator(`.session-list-item:has([popovertarget="${syncingSessionControl}"]) .session-row`);
 await syncingSessionRow.click();
 await preferences('sync');
 const leaveSyncForDaily=async()=>{
   await closeModal();
   await switchCore('Daily','/daily');
   await preferences('general');
   await generalSettings.waitFor();
 };
 const sharedOpened=await whileResponseIsHeld(page,'**/api/sync/live-open',()=>shared.click(),leaveSyncForDaily);
 const {session:openedSession}=await sharedOpened.json();
 if(!await generalSettings.isVisible()||workspaceSelections.daily.has(openedSession))staleResults.push('Opening a shared conversation disturbs the new core');
 await closeModal();
 await switchCore('Work','/work');

 const straySyncRequests=[];
 const observeSync=request=>{
   const route=new URL(request.url()).pathname;
   if(request.headers()['x-nuvora-core']==='daily'&&request.method()==='POST'&&route.startsWith('/api/sync/'))straySyncRequests.push(route);
 };
 page.on('request',observeSync);
 await preferences('general');
 await whileResponseIsHeld(page,'**/api/sync/state',()=>page.locator('#modal .preftab[data-v=sync]').click(),leaveSyncForDaily);
 page.off('request',observeSync);
 if(straySyncRequests.length)staleResults.push('A dismissed Sync tab continues loading from the new core');
 await closeModal();
 await switchCore('Work','/work');
 checks.push('cloud backup, cloud restore, shared chats and Sync settings stay in their original core');
 assert.deepEqual(staleResults,[]);

 await closeModal();await closePanel();
  const admin=await context.newPage();
 admin.on('pageerror',error=>errors.push(error.message));
 await admin.goto('http://127.0.0.1:'+syncService.port+'/admin');
 await admin.locator('#auth input').fill(adminToken);
 await admin.locator('#auth button').click();
 await admin.locator('#console').waitFor();
 await admin.locator('#plan input[name=id]').fill('browser-paid');
 await admin.locator('#plan input[name=name]').fill('浏览器测试方案');
 await admin.locator('#plan input[name=price]').fill('800');
 await admin.locator('#plan button[type=submit], #plan button:not([type])').click();
 await admin.locator('#plans').getByText('浏览器测试方案 · browser-paid').waitFor();
 await admin.locator('#users button').first().click();
 await admin.locator('#assign select').selectOption('browser-paid');
 await admin.locator('#assign button').click();
 await admin.locator('#entitlement').getByText(/浏览器测试方案/).waitFor();
 await admin.locator('#record input[name=reference]').fill('browser-external-payment');
 await admin.locator('#record input[name=amount]').fill('800');
 await admin.locator('#record button').click();
 await admin.locator('#ledger').getByText('browser-external-payment').waitFor();
 await admin.close();
 checks.push('sync admin plan creation, assignment and ledger');
 const mobileContext=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
 try{
   const phone=await mobileContext.newPage();
   phone.on('pageerror',error=>errors.push(error.message));
   const email='phone-browser@example.test', password='phone fixture password';
   const registration=await phone.request.post(syncBase+'/v1/register',{
     headers:{'X-Nuvora-Sync':'1'},data:{email,password,invite:'browser-sync-invite'},
   });
   assert.ok(registration.ok());
   await phone.goto(syncBase+'/mobile/');
   await phone.getByLabel('邮箱',{exact:true}).fill(email);
   await phone.getByLabel('密码',{exact:true}).fill(password);
   await phone.getByRole('button',{name:'登录',exact:true}).click();
   await phone.getByLabel('新会话名称').fill('日常手机测试');
   await phone.getByRole('button',{name:'新建',exact:true}).click();
   await phone.locator('#compose textarea').fill('手机同步测试');
   await phone.getByRole('button',{name:'发送',exact:true}).click();
   await phone.locator('#messages').getByText('手机同步测试').waitFor();
   await phone.getByRole('button',{name:'工作',exact:true}).click();
   await phone.locator('#threads').getByText('暂无云端会话').waitFor({state:'attached'});
   await phone.getByRole('button',{name:'日常',exact:true}).click();
   await phone.locator('#messages').getByText('手机同步测试').waitFor();
   await phone.getByRole('button',{name:'退出',exact:true}).click();
   await phone.getByLabel('邮箱',{exact:true}).waitFor();
   checks.push('mobile web sign-in, session creation, send, core separation and sign-out');
 }finally{await mobileContext.close();}

 await page.keyboard.press('ControlOrMeta+k');
 const palette=page.locator('.command-palette');await palette.waitFor();
 await palette.locator('input').fill('demo');await palette.locator('input').press('ArrowDown');
 await palette.locator('input').press('Enter');await palette.waitFor({state:'hidden'});
 // The interface is still in English here, and the handle label now follows the language.
 const separator=page.getByRole('separator',{name:'Resize sidebar',exact:true});
 const oldWidth=await separator.getAttribute('aria-valuenow');await separator.focus();await separator.press('ArrowRight');
 assert.notEqual(await separator.getAttribute('aria-valuenow'),oldWidth);
 for(const locale of ['zh-CN','zh-TW','ja','ko','de','fr','es','en']){
   await interfaceLanguage(page, locale);
   assert.equal(await page.locator('html').getAttribute('lang'),locale);
 }
 await page.setViewportSize({width:390,height:844});
 await page.locator('.mobile-menu').click();await page.locator('.nav-open').waitFor();await page.locator('.mobile-close').click();
 await page.waitForFunction(()=>document.querySelector('.sidebar').getBoundingClientRect().right<=0);
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 assert.ok(await page.locator('.app-frame').evaluate(node=>{
   const topbar=node.querySelector(':scope > .topbar').getBoundingClientRect();
   const workspace=node.querySelector(':scope > .main-stage').getBoundingClientRect();
   return Math.abs(workspace.top-topbar.bottom)<=1;
 }),'The workspace must start directly below the window bar with navigation closed');
 assert.ok(await page.locator('.composer-area').evaluate(node=>node.getBoundingClientRect().bottom<=innerHeight),'The composer must remain in the viewport');
 await page.setViewportSize({width:1440,height:900});
 await preferences('general');await act('remove-bg').click();await closeModal();
 assert.equal(await page.locator('.user-bg').count(),0);
 await page.locator('#prompt').fill('Verify live usage');
 await page.locator('#prompt').press('ControlOrMeta+Enter');
 await page.locator('.live-message').getByText('A live reply.',{exact:true}).waitFor();
 assert.equal(await page.locator('.live-message .turn-usage').count(),0);
 await page.locator('#prompt').fill('Next message typed while streaming');
 finishUsage();
 await page.locator('.live-message').waitFor({state:'detached'});
 const latest = page.locator('.message.assistant.message-enter').filter({hasText:'A live reply.'});
 await latest.waitFor();
 assert.equal(await latest.evaluate(node=>getComputedStyle(node).animationName),'reply-arrive');
 await page.reload();
 await page.locator('#prompt').waitFor();
 assert.equal(await page.locator('.message-enter').count(),0);
 assert.equal(await page.locator('#prompt').inputValue(),'Next message typed while streaming');
 checks.push('the next draft survives an earlier reply finishing and a page reload');
 if(process.env.NUVORA_UI_SCREENSHOTS){
   fs.mkdirSync(process.env.NUVORA_UI_SCREENSHOTS,{recursive:true});
   await page.screenshot({path:path.join(process.env.NUVORA_UI_SCREENSHOTS,'work-dark.png')});
   await interfaceTheme(page,'light');
   await page.screenshot({path:path.join(process.env.NUVORA_UI_SCREENSHOTS,'work-light.png')});
   await page.getByRole('button',{name:'Daily',exact:true}).click();await page.locator('#prompt').waitFor();
   await page.screenshot({path:path.join(process.env.NUVORA_UI_SCREENSHOTS,'daily-light.png')});
   await page.setViewportSize({width:390,height:844});
   await page.waitForFunction(()=>document.querySelector('.sidebar').getBoundingClientRect().right<=0);
   await page.screenshot({path:path.join(process.env.NUVORA_UI_SCREENSHOTS,'daily-narrow.png')});
 }
 checks.push('keyboard command search, persisted sidebar resize and narrow layout');
 await page.goto(app.address+'/home');await page.locator('.sitehero').waitFor();
 assert.equal(await page.locator('main a[href="/daily"]').count(),1);
 assert.equal(await page.locator('main a[href="/work"]').count(),1);
 assert.doesNotMatch(await page.locator('body').innerText(),/NUVORA CODE|TypeScript|node dist/);
 assert.equal(await page.locator('a[href="/download"]').count(),1);
 await page.locator('footer summary').click();
 await page.locator('#home-lang').selectOption('zh-CN');
 await page.locator('#home-lang:focus').waitFor();
 assert.match(await page.locator('footer').innerText(),/node dist/);
 await page.locator('footer summary').click();
 await page.emulateMedia({reducedMotion:'reduce'});
 for(const locale of ['zh-CN','en','de','uk']){
   await page.locator('#home-lang').selectOption(locale);
   assert.equal(await page.locator('.sitehero').evaluate(el=>getComputedStyle(el).animationName),'none');
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),locale);
 }
 checks.push('home opens both spaces directly and keeps optional source instructions out of the main view');
 const download=await page.request.get(app.address+'/download');assert.equal(download.status(),200);
 assert.ok((await download.body()).subarray(0,2).equals(Buffer.from('PK')));
 assert.deepEqual(errors,[]);console.log(JSON.stringify(checks,null,2));
}finally{restoreStudio();await browser?.close();await app.close();await syncService.close();await new Promise(r=>{model.close(r);model.closeAllConnections();});fs.rmSync(dir,{recursive:true,force:true});}
