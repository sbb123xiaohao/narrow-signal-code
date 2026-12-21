import {knownPreferences,interfaceLanguage,openPreferences,openWorkspaceTool,openUsageSummary,paintAfter,whileResponseIsHeld} from './browser-preferences.mjs';
import { chooseSavedModel } from './composer-model-helpers.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from 'playwright-core';
import { workspaceToolSource } from '../dist/shared/plugins.js';
import { startServer } from '../dist/server/http.js';
import { fileURLToPath } from 'node:url';

// Project folders are shown under their real path, so the fixture must not start from a Windows short temp path.
const dir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'nuvora-core-ui-'));
const root = path.join(dir, 'project');
await fs.mkdir(root);
await fs.writeFile(path.join(root, 'sample.ts'), 'export const value = 1;\n');
const modelRequests = [], browserRequests = [], errors = [];

let mcpCall;
const model = http.createServer(async (req, res) => {
  let text = ''; for await (const part of req) text += part;
  const body = JSON.parse(text); modelRequests.push(body);
  const daily = body.model === 'daily-ui';
  const current = JSON.stringify(body.messages.at(-1).content);
  const fence = String.fromCharCode(96).repeat(3);
  const tail = daily
    ? {tasks:['Never a Daily work task'],edits:[{path:'daily-must-not-write.txt',content:'blocked'}]}
    : current.includes('Explore marker') ? {plugins:[{plugin:workspaceToolSource,tool:'read-lines',args:{path:'sample.ts'}}]}
    : current.includes('MCP marker') ? {plugins:[mcpCall]}
    : current.includes('Work marker') ? {plugins:[{plugin:'nuvora-project-checks',tool:'project-summary',args:{}}]} : undefined;
  const reply = (daily ? 'Daily isolation reply'
    : current.includes('Explore marker') ? 'Project read proposed'
    : current.includes('MCP marker') ? 'MCP tool proposed'
    : current.includes('Continue the current request') ? 'Read evidence reviewed'
    : current.includes('Selected Narrow Signal tool result') ? 'Work used the selected result' : 'Work isolation reply') +
    (tail ? '\n' + fence + 'nuvora\n' + JSON.stringify(tail) + '\n' + fence : '');
  res.writeHead(200, {'Content-Type':'text/event-stream'});
  res.end('data: ' + JSON.stringify({choices:[{delta:{content:reply}}]}) + '\n\n' +
    'data: ' + JSON.stringify({choices:[{finish_reason:'stop'}],usage:{prompt_tokens:11,completion_tokens:4}}) + '\n\ndata: [DONE]\n\n');
});
await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
let service, browser;
try {
  service = await startServer({dir, root});
  const folderPlugin = {
    format:'nuvora-plugin-v1',id:'folder-skills',name:'Folder skills',version:'1.0.0',
    description:'Skills discovered from a local folder.',modes:['plan','build'],tools:[],
    skills:[{id:'review',name:'Folder review',description:'Review project conventions.',body:'Review the project conventions.'}],
  };
  await fs.writeFile(path.join(dir,'plugins','folder-skills.json'),JSON.stringify(folderPlugin));
  const api = async (core, route, data) => {
    const response = await fetch(service.address + '/api/' + route, {
      method: data === undefined ? 'GET' : 'POST',
      headers: {'X-Nuvora-Client':'workspace','X-Nuvora-Core':core,'Content-Type':'application/json'},
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    assert.ok(response.ok, route + ': ' + await response.clone().text());
    return response.json();
  };
  const boots = {};
  for (const core of ['work','daily']) {
    const boot = await api(core, 'bootstrap'); boots[core] = boot;
    const provider = {...boot.settings.providers[0],kind:'compatible',model:core+'-ui',base:'http://127.0.0.1:'+model.address().port+'/v1',env:''};
    await api(core, 'settings', {provider,active:provider.id});
    await api(core, 'skill', {action:'create',name:core+'-only-skill',body:'Core-specific '+core+' instructions'});
  }
  assert.equal(boots.work.core, 'work'); assert.equal(boots.daily.core, 'daily');
  assert.notEqual(boots.work.project.id, boots.daily.project.id);
  const skillPlugin = {
    format:'nuvora-plugin-v1',id:'plan-skills',name:'Planning skills',description:'Reusable planning instructions',
    version:'1.0.0',modes:['plan'],tools:[],
    skills:[{id:'review',name:'Plan package skill',description:'Describe the proposed approach.',body:'Summarize the plan.'}],
  };
  await api('work','plugin',{action:'save',source:JSON.stringify(skillPlugin)});
  const [{revision}] = (await api('work','overview')).plugins;
  await api('work','plugin',{action:'enable',id:skillPlugin.id,revision});
  const workSession = boots.work.sessions[0].id, dailySession = boots.daily.sessions[0].id;
  for (const [core, other] of [['work',dailySession],['daily',workSession]]) {
    const response = await fetch(service.address+'/api/session?id='+other, {headers:{'X-Nuvora-Client':'workspace','X-Nuvora-Core':core}});
    assert.equal(response.status, 404, 'Sessions must never cross core boundaries');
  }
  for (const route of ['task','project/terminal']) {
    const response = await fetch(service.address+'/api/'+route, {method:'POST',headers:{'X-Nuvora-Client':'workspace','X-Nuvora-Core':'daily','Content-Type':'application/json'},body:JSON.stringify({session:dailySession,action:'add',text:'Not a Daily task'})});
    assert.equal(response.status, 400, 'Daily must reject '+route);
  }
  const executablePath = process.env.NUVORA_CHROMIUM;
  browser = await chromium.launch(executablePath ? {executablePath,headless:true} : {channel:'chrome',headless:true});
  const page = await browser.newPage({viewport:{width:1440,height:900}});
  await knownPreferences(page);page.setDefaultTimeout(10000);
  await page.addInitScript(() => {
    localStorage.setItem('nuvora.pet','on');
    localStorage.setItem('nuvora.petFollow','on');
  });
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if(request.url().includes('/api/'))browserRequests.push({route:new URL(request.url()).pathname,headers:request.headers(),body:request.postData()});
  });
  const closePanel = async () => {
    await page.locator('.panel-heading button').click();
    await page.locator('.context-panel').waitFor({state:'hidden'});
  };
  const closeDialog = () => page.locator('#modal [data-act=close]').first().click();
  const openReminders = async () => {
    await openPreferences(page);
    await page.locator('#modal .preftab[data-v=personalization]').click();
    await page.locator('#modal [data-act=reminders]').click();
    await page.locator('#reminder-form').waitFor();
  };
  const go = async core => {
    const started = browserRequests.length;
    await page.getByRole('button', {name:core==='daily'?'日常':'工作',exact:true}).click();
    await page.locator('#prompt').waitFor();
    await page.waitForFunction(core => location.pathname==='/'+core, core);
    const loads=browserRequests.slice(started).filter(request=>['/api/bootstrap','/api/overview','/api/session','/api/workspace'].includes(request.route));
    assert.deepEqual(loads.map(request=>request.route), ['/api/workspace']);
    assert.equal(loads[0].headers['x-nuvora-core'], core);
    assert.equal(loads[0].headers['x-nuvora-project'], '');
  };
  const sendAndCheckUsage = async (prompt, reply) => {
    await page.locator('#prompt').fill(prompt);
    await whileResponseIsHeld(page, '**/api/prompt', () => page.locator('#prompt').press('ControlOrMeta+Enter'), async () => {
      const live = page.locator('.live-message');
      await live.locator('.generation-status').waitFor();
      await page.locator('.composer-tools signal-pet[data-state=thinking]').waitFor();
      assert.equal(await live.locator('.turn-usage, .live-usage').count(), 0);
      assert.doesNotMatch(await live.innerText(), /本次生成 Token|等待服务商回传用量/);
    });
    const message = page.locator('.message.assistant:not(.live-message)').filter({hasText:reply});
    await message.getByText(reply,{exact:true}).waitFor();
    await page.locator('.composer-tools signal-pet[data-state=done]').waitFor();
    const toggle = message.locator('.message-details summary');
    await toggle.click();
    assert.match(await message.locator('.turn-tokens').innerText(), /11.*4/s);
    await toggle.click();
  };
  await page.goto(service.address+'/daily');
  await page.locator('#prompt').waitFor();
  assert.equal(await page.locator('.todo-dock').count(), 0);
  assert.equal(await page.locator('.usage-summary').getAttribute('open'), null);
  assert.equal(await page.locator('h1').innerText(), '主对话');
  assert.equal(await page.locator('.session-row[aria-current=page]').innerText(), '主对话');
  for (const selector of ['#project-select','.mode-switch','[data-feature=tasks]','[data-feature=files]','#work-checks','.inspector-trigger']) {
    assert.equal(await page.locator(selector).count(), 0, 'Daily must not expose '+selector);
  }
  await openWorkspaceTool(page,'skills');
  await page.locator('.skill-select-list').getByText('daily-only-skill',{exact:true}).waitFor();
  assert.equal(await page.locator('.skill-select-list').getByText('work-only-skill',{exact:true}).count(), 0);
  await closePanel();
  await openPreferences(page);
  await page.locator('#modal .preftab[data-v=models]').click();
  assert.equal(await page.locator('#model-id').inputValue(), 'daily-ui');
  await page.keyboard.press('Escape');
  await page.locator('#modal').waitFor({state:'hidden'});
  await page.locator('.model-select').click();
  const dailyModels = page.locator('.composer-model-menu:popover-open');
  const saved = dailyModels.locator('.composer-model-option[data-provider-id]');
  await saved.first().waitFor();
  const dailyProfiles = (await api('daily', 'bootstrap')).settings.providers;
  assert.deepEqual(await saved.evaluateAll(rows => rows.map(row => row.dataset.providerId).sort()),
    dailyProfiles.filter(p => p.model).map(p => p.id).sort());
  await page.keyboard.press('Escape');
  await dailyModels.waitFor({state:'hidden'});

  await openUsageSummary(page);
  await page.locator('.usage-scope').selectOption('core');
  await page.locator('#prompt').fill('Draft saved in Daily');
  await go('work');
  assert.equal(await page.locator('#prompt').inputValue(), '');
  await openUsageSummary(page);
  await page.locator('.usage-scope').selectOption('project');
  await page.locator('.mode-switch button').first().click();
  await page.locator('#prompt').fill('Draft saved in Work');
  await go('daily');
  assert.equal(await page.locator('#prompt').inputValue(), 'Draft saved in Daily');
  assert.equal(await page.locator('.usage-scope').inputValue(), 'core');
  await page.locator('#prompt').fill('');
  await openUsageSummary(page);
  await page.locator('.usage-scope').selectOption('session');
  await go('work');
  assert.equal(await page.locator('#prompt').inputValue(), 'Draft saved in Work');
  assert.equal(await page.locator('.usage-scope').inputValue(), 'project');
  assert.equal(await page.locator('.mode-switch button').first().getAttribute('aria-pressed'), 'true');
  await page.locator('#prompt').fill('');
  await page.reload(); await page.locator('#project-select').waitFor();
  assert.equal(await page.locator('.session-row[aria-current=page]').count(), 1);
  assert.notEqual(await page.locator('h1').innerText(), '主对话');
  assert.equal(await page.locator('.model-select .model-name').innerText(), 'work-ui');
  await page.locator('[data-feature=files]').click();
  await page.locator('.file-row').filter({hasText:'sample.ts'}).click();
  await page.locator('.source-header button').last().click();
  await closePanel();
  assert.equal(await page.locator('.context-chips button').count(), 1);
  await openWorkspaceTool(page,'skills');
  const packageSkill = page.locator('.skill-select-row').filter({hasText:'Plan package skill'});
  assert.equal(await packageSkill.count(),0);
  await closePanel();
  await page.locator('.mode-switch button').first().click();
  await openWorkspaceTool(page,'skills');
  await packageSkill.getByRole('checkbox').check();
  assert.match(await packageSkill.innerText(),/Describe the proposed approach/);
  assert.equal(await page.locator('.composer-context-count').innerText(),'2');
  await closePanel();
  await page.locator('.mode-switch button').last().click();
  assert.equal(await page.locator('.composer-context-count').innerText(),'1');
  await page.locator('.composer-options-trigger').click();
  assert.equal(await page.locator('#work-checks').count(),0);
  await page.keyboard.press('Escape');
  await sendAndCheckUsage('Work marker','Work isolation reply');
  assert.equal(modelRequests.at(-1).model, 'work-ui');
  const workRequest=browserRequests.filter(request=>request.route==='/api/prompt').at(-1);
  assert.equal(workRequest.headers['x-nuvora-core'],'work');
  assert.equal(JSON.parse(workRequest.body).mode,'build');
  assert.deepEqual(JSON.parse(workRequest.body).files,['sample.ts']);
  await page.locator('.tool-review button.primary').click();
  const continueButton = page.locator('.tool-result [data-act=plugin-continue]');
  const resultId = await continueButton.getAttribute('data-v');
  assert.ok(resultId);
  await continueButton.click();
  const selectedResult = page.locator('.selection-chips button').filter({hasText:'Narrow Signal Work / project-summary'});
  await selectedResult.waitFor();
  await page.locator('#prompt').press('ControlOrMeta+Enter');
  await page.locator('.message.assistant').getByText('Work used the selected result',{exact:true}).waitFor();
  assert.equal(JSON.parse(browserRequests.filter(request=>request.route==='/api/prompt').at(-1).body).toolResultId,resultId);
  assert.ok(JSON.stringify(modelRequests.at(-1).messages.at(-1)).includes(resultId));
  await selectedResult.waitFor({state:'detached'});

  await openWorkspaceTool(page,'plugins');
  await page.locator('.plugin-content > button').click();
  await page.locator('#modal [data-act=plugin-list]').click();
  await page.locator('[data-act=plugin-folders]').click();
  const folders=page.locator('#plugin-folders');
  await folders.getByText(path.join(dir,'plugins'),{exact:true}).waitFor();
  await folders.getByText(path.join(root,'.nuvora','plugins'),{exact:true}).waitFor();
  await folders.locator('.plugin-row').filter({hasText:'Folder skills'}).locator('[data-act=plugin-folder-review]').click();
  assert.equal(JSON.parse(await page.locator('#plugin-save textarea').inputValue()).id,folderPlugin.id);
  await page.locator('#plugin-save button.primary').click();
  await page.locator('.plugin-row').filter({hasText:'Folder skills'}).waitFor();
  assert.equal((await api('work','overview')).plugins.find(plugin=>plugin.manifest.id===folderPlugin.id).enabled,false);
  await page.locator('[data-act=mcp-list]').click();
  const configForm=page.locator('#mcp-config');
  await configForm.locator('[name=name]').fill('UI MCP');
  await configForm.locator('[name=id]').fill('ui-mcp');
  await configForm.locator('[name=command]').fill(process.execPath);
  await configForm.locator('[name=args]').fill(JSON.stringify([fileURLToPath(new URL('./mcp-server-fixture.mjs',import.meta.url))]));
  await configForm.locator('[name=cwd]').fill(root);
  await configForm.locator('button').click();
  const mcpPanel=page.locator('#mcp-manager');
  assert.match(await mcpPanel.innerText(),/未隔离/);
  await mcpPanel.locator('[data-act=mcp-connect]').click();
  await page.locator('#mcp-install input[value=echo]').check();
  await page.locator('#mcp-install button').click();
  const mcpPlugin=(await api('work','overview')).plugins.find(plugin=>plugin.manifest.tools.some(tool=>tool.mcp?.server==='ui-mcp'));
  assert.ok(mcpPlugin);
  await mcpPanel.locator('[data-act=mcp-browse]').click();
  const preview=page.locator('#mcp-preview');
  await preview.locator('select').selectOption({label:'Review'});
  await preview.locator('input').fill('<b>changes</b>');
  await preview.locator('button').click();
  const shown=page.locator('#mcp-context [data-preview]');
  assert.equal(await shown.locator('pre').innerText(),'user: Review <b>changes</b>');
  await preview.locator('input').fill('updated');
  assert.equal(await shown.locator('pre').count(),0);
  await preview.locator('button').click();
  await shown.locator('button').click();
  await page.locator('.composer-area').getByText('MCP-ui-mcp-Review.txt',{exact:true}).first().waitFor();
  await page.locator('.plugin-content > button').click();
  await page.locator('#modal [data-act=plugin-list]').click();
  const pluginRow=page.locator('.plugin-row').filter({hasText:'UI MCP'});
  await pluginRow.locator('[data-act=plugin-enable]').click();
  await closeDialog();
  assert.equal(await page.locator('.plugin-select-row').filter({hasText:'UI MCP'}).getByRole('checkbox').count(),0);
  await closePanel();
  mcpCall={plugin:mcpPlugin.manifest.id,tool:mcpPlugin.manifest.tools[0].id,args:{values:[{label:'UI nested value'}]}};
  await page.locator('#prompt').fill('MCP marker');
  await page.locator('#prompt').press('ControlOrMeta+Enter');
  await page.locator('.message.assistant').getByText('MCP tool proposed',{exact:true}).waitFor();
  const attached=JSON.parse(browserRequests.filter(request=>request.route==='/api/prompt').at(-1).body).attachments;
  assert.equal(attached[0].data,'user: Review updated');
  await page.locator('.composer-area').getByText('MCP-ui-mcp-Review.txt',{exact:true}).first().waitFor({state:'detached'});
  const mcpReview=page.locator('.tool-review').filter({hasText:'UI MCP'});
  assert.match(await mcpReview.innerText(),/未隔离/);
  await mcpReview.locator('button.primary').click();
  await page.locator('.tool-result').filter({hasText:'UI nested value'}).waitFor();

  await page.locator('.context-chips button[title="sample.ts"]').click();
  await page.locator('#prompt').fill('Explore marker');
  await page.locator('#prompt').press('ControlOrMeta+Enter');
  const explore=page.locator('.tool-review').filter({hasText:'read-lines'});
  await explore.getByText('项目探索',{exact:true}).waitFor();
  assert.match(await explore.innerText(),/包含未手动选择的文件/);
  const request=JSON.parse(browserRequests.filter(item=>item.route==='/api/prompt').at(-1).body);
  assert.equal(request.pluginIds,undefined);
  assert.deepEqual(request.files,[]);
  await explore.locator('button.primary').click();
  const read=page.locator('.tool-result').filter({hasText:'项目探索 / read-lines'});
  await read.getByText(/export const value/).waitFor();
  await read.locator('.evidence-source').first().click();
  await page.locator('.source-lines [data-line="1"].current-line').waitFor();
  assert.equal(await page.locator('.source-warning').count(),0);
  assert.equal(await page.locator('.context-chips button').count(),0);
  await fs.writeFile(path.join(root,'sample.ts'),'export const value = 2;\n');
  await page.locator('.source-tools .icon-button').last().click();
  await page.locator('.source-warning').waitFor();
  assert.match(await page.locator('.source-lines').textContent(),/value = 2/);
  await fs.writeFile(path.join(root,'sample.ts'),'export const value = 1;\n');
  await closePanel();
  await read.getByRole('button',{name:'加入编辑上下文'}).click();
  await page.locator('.context-chips button[title="sample.ts"]').waitFor();
  assert.match(await read.innerText(),/SHA-256 [a-f0-9]{12}/);
  await page.locator('#prompt').fill('Preserve my draft');
  await page.getByRole('button',{name:'继续本任务',exact:true}).click();
  await page.getByRole('button',{name:'继续本任务',exact:true}).waitFor({state:'hidden'});
  assert.equal(await page.locator('#prompt').inputValue(),'Preserve my draft');
  const resumed=JSON.parse(browserRequests.filter(item=>item.route==='/api/prompt').at(-1).body);
  assert.equal(resumed.resumeMessage,request.id);
  assert.equal(resumed.editSources.length,1);
  assert.match(JSON.stringify(modelRequests.at(-1).messages.at(-1)),/workspace\/sample.ts/);
  await page.locator('#prompt').fill('');
  await page.locator('.context-chips button[title="sample.ts"]').click();
  await read.locator('[data-act=plugin-continue]').click();
  assert.match(await page.locator('#prompt').inputValue(),/项目探索结果/);
  await page.locator('.selection-chips button').click();
  await page.locator('#prompt').fill('Explore marker again');
  await page.locator('#prompt').press('ControlOrMeta+Enter');
  await explore.getByRole('button',{name:'批准并继续本任务'}).click();
  await page.locator('.tool-result').filter({hasText:'项目探索 / read-lines'}).nth(1).waitFor();
  await page.waitForFunction(()=>!document.querySelector('.message.live,.tool-review'));
  await page.getByText('Read evidence reviewed',{exact:true}).nth(1).waitFor();

  await go('daily'); await page.reload(); await page.locator('#prompt').waitFor();
  assert.equal(await page.locator('h1').innerText(),'主对话');
  assert.equal(await page.locator('.context-chips button').count(),0);
  assert.equal(await page.locator('.message').count(),0);
  assert.equal(await page.locator('.model-select .model-name').innerText(),'daily-ui');
  await sendAndCheckUsage('Daily marker','Daily isolation reply');
  assert.equal(modelRequests.at(-1).model,'daily-ui');
  const dailyRequest=browserRequests.filter(request=>request.route==='/api/prompt').at(-1);
  assert.equal(dailyRequest.headers['x-nuvora-core'],'daily');
  assert.equal(JSON.parse(dailyRequest.body).mode,'chat');
  assert.deepEqual(JSON.parse(dailyRequest.body).files,[]);
  assert.equal(JSON.parse(dailyRequest.body).taskId,undefined);
  const dailyView=await api('daily','session?id='+dailySession);
  await openUsageSummary(page);
  assert.equal(await page.locator('[data-usage=input]').innerText(),'11');
  assert.equal(await page.locator('[data-usage=cache-hit]').count(),0);
  assert.equal(await page.locator('[data-usage=output]').innerText(),'4');
  assert.equal(await page.locator('.usage-scope option[value=project]').count(),0);
  assert.equal(dailyView.tasks.length,0); assert.equal(dailyView.edits.length,0);
  await assert.rejects(fs.stat(path.join(root,'daily-must-not-write.txt')));

  await openReminders();
  assert.equal(browserRequests.filter(request=>request.route==='/api/reminders').at(-1).headers['x-nuvora-core'],'daily');
  await closeDialog();
  await go('work');
  await openWorkspaceTool(page,'skills');
  await page.locator('.skill-select-list').getByText('work-only-skill',{exact:true}).waitFor();
  assert.equal(await page.locator('.skill-select-list').getByText('daily-only-skill',{exact:true}).count(),0);
  await closePanel();
  await openReminders();
  assert.equal(browserRequests.filter(request=>request.route==='/api/reminders').at(-1).headers['x-nuvora-core'],'work');
  await closeDialog();
  await page.locator('.message.assistant').getByText('Work isolation reply',{exact:true}).waitFor();
  assert.equal(await page.locator('.message.assistant').getByText('Daily isolation reply',{exact:true}).count(),0);

  let releaseDaily;
  let enteredDaily;
  const waitingForDaily = new Promise(resolve => { enteredDaily = resolve; });
  await page.route('**/api/workspace*', route => {
    const request = route.request();
    if (request.headers()['x-nuvora-core'] !== 'daily') return route.continue();
    return new Promise(resolve => {
      releaseDaily = () => route.continue().catch(() => {}).finally(resolve);
      enteredDaily();
    });
  });
  await page.getByRole('button', {name:'日常',exact:true}).click();
  await waitingForDaily;
  const abandoned = page.waitForEvent('requestfailed', request => request.url().includes('/api/workspace')
    && request.headers()['x-nuvora-core'] === 'daily');
  await go('work');
  assert.match((await abandoned).failure().errorText, /ERR_ABORTED/);
  await releaseDaily();
  await page.unroute('**/api/workspace*');
  assert.equal(await page.locator('.model-select .model-name').innerText(), 'work-ui');
  await page.locator('.message.assistant').getByText('Work isolation reply',{exact:true}).waitFor();

  const {settings} = await api('work', 'bootstrap');
  const originalModel = settings.providers.find(provider => provider.id === settings.active);
  const alternateModel = {...originalModel, id:'work-alternate', model:'work-alternate-ui'};
  await api('work', 'settings', {provider:alternateModel});
  await page.reload();
  const modelSelect = page.locator('.model-select');
  const waitForModel = model => page.waitForFunction(id => {
    const selector = document.querySelector('.model-select');
    return selector?.value === id && !selector.disabled;
  }, model.id);
  const prompt = page.locator('#prompt');
  await modelSelect.waitFor();
  await page.locator('[data-feature=tasks]').click();
  const todoInput = page.locator('#add-task input');
  const todoDraft = 'Unsubmitted TODO during a background refresh';
  await todoInput.fill(todoDraft);

  const historyURL = url => url.pathname === '/api/workspace' && url.searchParams.get('overview') === '0'
    && url.searchParams.get('session') === workSession;
  const capturedHistory = Promise.withResolvers();
  const releaseHistory = Promise.withResolvers();
  await page.route(historyURL, async route => {
    const response = await route.fetch();
    capturedHistory.resolve(await response.json());
    await releaseHistory.promise;
    await route.fulfill({response});
  }, {times:1});
  const otherMessage = 'Message added by another client';
  try {
    const [, response] = await Promise.all([
      page.waitForRequest(request => historyURL(new URL(request.url()))),
      fetch(service.address+'/api/prompt', {
        method:'POST',
        headers:{'X-Nuvora-Client':'workspace','X-Nuvora-Core':'work','Content-Type':'application/json'},
        body:JSON.stringify({id:crypto.randomUUID(),session:workSession,text:otherMessage,mode:'build',files:[],skillIds:[]}),
      }),
    ]);
    assert.ok(response.ok);
    assert.match(await response.text(), /"event":"done"/);
    assert.equal((await capturedHistory.promise).boot.settings.active, originalModel.id);
    await chooseSavedModel(page, alternateModel.id);
    await waitForModel(alternateModel);
    await todoInput.focus();
  } finally {
    releaseHistory.resolve();
  }
  await page.locator('.message.user').getByText(otherMessage, {exact:true}).waitFor();
  assert.equal(await todoInput.inputValue(), todoDraft);
  assert.ok(await todoInput.evaluate(input => input === document.activeElement));
  const modelAfterHistory = await modelSelect.evaluate(button => button.value);

  await page.reload();
  await waitForModel(alternateModel);
  const followUp = 'Send after changing the model';
  await prompt.fill(followUp);
  const releaseSettings = Promise.withResolvers();
  await page.route('**/api/settings', async route => {
    await releaseSettings.promise;
    await route.continue();
  }, {times:1});
  const sendButton = page.locator('.send-button');
  let sendDisabled, draftDuringSave;
  try {
    await Promise.all([
      page.waitForRequest('**/api/settings'),
      chooseSavedModel(page, originalModel.id),
    ]);
    assert.equal(await modelSelect.isDisabled(), true);
    sendDisabled = await sendButton.isDisabled();
    await prompt.press('ControlOrMeta+Enter');
    draftDuringSave = await prompt.inputValue();
  } finally {
    releaseSettings.resolve();
  }
  assert.deepEqual({modelAfterHistory, sendDisabled, draftDuringSave}, {
    modelAfterHistory:alternateModel.id, sendDisabled:true, draftDuringSave:followUp,
  });
  await waitForModel(originalModel);
  await sendButton.click();
  await page.locator('.message.user').getByText(followUp, {exact:true}).waitFor();
  assert.equal(modelRequests.at(-1).model, originalModel.model);

  const feature = name => page.locator('#modal [data-act="'+name+'"]').filter({visible:true});
  const modal = page.locator('#modal');
  await openPreferences(page);
  await modal.locator('.preftab[data-v=personalization]').click();
  await whileResponseIsHeld(page, '**/api/reminders', () => feature('reminders').click(), async () => {
    await page.keyboard.press('Escape');
    await modal.waitFor({state:'hidden'});
  });
  const remindersReopened = Boolean(await page.locator('#modal[open]').count());
  if (remindersReopened) await closeDialog();

  const futureDue = Date.now() + 600_000;
  await api('work', 'schedule', {action:'add', session:workSession, due:futureDue, text:'Scheduled dialog fixture',
    provider:originalModel.id, model:originalModel.model, base:originalModel.base});
  await openReminders();
  await feature('scheduled-messages').click();
  const scheduledRow = page.locator('.scheduled-row').filter({hasText:'Scheduled dialog fixture'});
  await scheduledRow.waitFor();
  await whileResponseIsHeld(page, '**/api/schedules', () => scheduledRow.locator('[data-act=scheduled-edit]').click(), async () => {
    await scheduledRow.locator('[data-act=scheduled-history]').click();
    await page.locator('#schedule-run-list').waitFor();
  });
  const scheduleHistoryKept = Boolean(await page.locator('#schedule-run-list').count());
  await closeDialog();
  await page.close();

  const noticePage = await browser.newPage({viewport:{width:1440,height:900}});
  noticePage.on('pageerror', error => errors.push(error.message));
  await knownPreferences(noticePage);
  await noticePage.clock.install();
  await noticePage.goto(service.address+'/work');
  await noticePage.locator('#prompt').waitFor();
  const title = 'Show the due reminder after switching cores';
  const {id:reminderId} = await api('work', 'reminder', {action:'add', title, due:futureDue});
  const db = new DatabaseSync(path.join(dir,'workspace.sqlite'));
  try { db.prepare('UPDATE reminders SET due=? WHERE id=?').run(Date.now()-1000, reminderId); }
  finally { db.close(); }
  const collected = Promise.withResolvers();
  const releaseAlert = Promise.withResolvers();
  await noticePage.route('**/api/reminder', async route => {
    const response = await route.fetch();
    collected.resolve(await response.json());
    await releaseAlert.promise;
    await route.fulfill({response});
  }, {times:1});
  try {
    const delivered = noticePage.waitForResponse('**/api/reminder');
    await Promise.all([noticePage.waitForRequest('**/api/reminder'), noticePage.clock.fastForward(15_000)]);
    assert.deepEqual((await collected.promise).map(row => row.id), [reminderId]);
    await noticePage.getByRole('button',{name:'日常',exact:true}).click();
    await noticePage.locator('.main-stage[data-core=daily] #prompt').waitFor();
    releaseAlert.resolve();
    await paintAfter(noticePage, await delivered);
  } finally {
    releaseAlert.resolve();
  }
  const dueReminderShown = Boolean(await noticePage.locator('#toast.on').filter({hasText:title}).count());
  assert.deepEqual({remindersReopened, scheduleHistoryKept, dueReminderShown}, {
    remindersReopened:false, scheduleHistoryKept:true, dueReminderShown:true,
  });

  // Use the actual draft, manager and provider picker so example code cannot drift from the runtime.
  const extensions = await browser.newPage({viewport:{width:1280,height:840}});
  extensions.setDefaultTimeout(10_000);
  extensions.on('pageerror', error => errors.push(error.message));
  await knownPreferences(extensions);
  await extensions.goto(service.address+'/daily');
  await extensions.locator('#prompt').waitFor();
  const openRuntime = async () => {
    await openPreferences(extensions);
    await extensions.locator('#modal .preftab[data-v=runtime]').click();
  };
  await openRuntime();
  await extensions.locator('#runtime-components-form [data-act=plugin-list]').click();
  await extensions.locator('.plugin-developer-actions summary').click();
  await extensions.locator('[data-act=plugin-runtime-example]').click();
  const example = JSON.parse(await extensions.locator('#plugin-save textarea').inputValue());
  assert.equal(example.runtime.sandbox,undefined);
  await extensions.locator('#plugin-save button.primary').click();
  const exampleRow = extensions.locator('.plugin-row').filter({hasText:example.id});
  await exampleRow.locator('[data-act=plugin-enable]').click();
  await exampleRow.locator('[data-act=plugin-disable]').waitFor();
  await extensions.keyboard.press('Escape');
  await extensions.locator('[data-feature=tools]').click();
  await extensions.locator('.plugin-page-link').filter({hasText:example.pages[0].title}).click();
  const screen = extensions.frameLocator('.plugin-screen iframe');
  await screen.locator('textarea').fill('First\nSecond');
  assert.equal(await extensions.locator('#prompt').count(),0);
  assert.equal(await extensions.locator('#workspace-sidebar').isVisible(),false);
  await screen.locator('button').click();
  await extensions.locator('.plugin-screen header button').nth(1).click();
  assert.equal(await extensions.locator('#prompt').inputValue(),'1. First\n2. Second');
  await openRuntime();
  const components = extensions.locator('#runtime-components-form');
  assert.equal(await components.locator('[name=sandbox]').count(),0);
  await components.locator('select[name="service:trim"]').selectOption(example.id);
  await components.locator('select[name=ui]').selectOption(example.id);
  await components.locator('button.primary').click();
  await screen.locator('article').first().waitFor({state:'attached'});
  assert.equal((await api('daily','overview')).runtimePlugins['service:trim'],example.id);
  await extensions.keyboard.press('Escape');
  assert.equal(await extensions.locator('.plugin-screen iframe').getAttribute('sandbox'),'allow-scripts');
  assert.equal(await extensions.locator('.message-scroll').count(),0);
  await extensions.locator('.plugin-screen header button').first().click();
  await extensions.locator('.message-scroll').waitFor();
  await extensions.locator('[data-feature=tools]').click();
  await extensions.locator('.plugin-page-link').filter({hasText:example.runtime.ui.title}).click();
  await screen.locator('article').first().waitFor();
  const selected = (await api('daily','overview')).plugins.find(p=>p.manifest.id===example.id);
  await api('daily','plugin',{action:'disable',id:example.id,revision:selected.revision});
  await extensions.locator('.plugin-screen').waitFor({state:'detached'});
  assert.equal(await extensions.locator('.plugin-page-link').count(),0);
  await extensions.close();

  assert.deepEqual(errors,[]);
  console.log('Core browser regression passed: workspace isolation, model selection, plugin and skill workflows, scheduling dialogs and reminder delivery.');
} finally {
  await browser?.close(); await service?.close();
  await new Promise(resolve=>{model.close(resolve);model.closeAllConnections();});
  await fs.rm(dir,{recursive:true,force:true});
}
