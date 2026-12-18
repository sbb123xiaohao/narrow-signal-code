import { pluginLabels } from '../shared/plugin-labels.js';
import { availableRuntimeKinds } from '../shared/runtime-components.js';
import { runtimeLabel } from './runtime-settings.js';
import { err, lang, t } from './i18n.js';
import { E, api, btn, daily, dialog, downloadBlob, icon, modal, opts, titlebar, toast } from './ui.js';
import { getOver, provider, workspace } from './state.js';
import { confirmDialog, modalError } from './modals.js';
import { examplePlugin, exampleTheme, pluginManifestLimit } from '../shared/plugins.js';
import type { InstalledPlugin, OpenClawPlugin, PluginCall, PluginManifest } from '../shared/plugins.js';

const pretty = (value: unknown) => JSON.stringify(value, null, 2);
export function manifestSource(value:PluginManifest) {
  const readable=pretty(value);
  return new TextEncoder().encode(readable).length<=pluginManifestLimit ? readable : JSON.stringify(value);
}
const getPlugin = (id: string) => getOver().plugins.find(plugin => plugin.manifest.id === id);
const coreModes = () => daily ? ['chat'] : ['plan', 'build'];
let gateway: {base: string; hasKey: boolean} = {base: '', hasKey: false};
let inventory: OpenClawPlugin[] | null = null;
let editor: { id: string; revision: string; dialog: HTMLElement } | null = null;
let importReview: { manifest: PluginManifest; form: HTMLFormElement } | undefined;
let managerRun = 0;
let managerProject = '';

export function runtimeCapabilities(plugin: PluginManifest) {
  return availableRuntimeKinds([plugin]).filter(kind => plugin.runtime?.[kind]).map(runtimeLabel).join(' · ');
}

function localRow(row: InstalledPlugin) {
  const { manifest: plugin, enabled } = row;
  const theme = plugin.theme || plugin.customization;
  const selectedTheme = getOver().themePlugin === plugin.id;
  const components = Object.keys(plugin.customization?.components ?? {});
  const componentsActive = Object.values(getOver().componentPlugins ?? {}).includes(plugin.id);
  const nodeTools = plugin.tools.filter(tool => tool.runtime === 'node');
  const nodePermissions = [...new Set(nodeTools.flatMap(tool => tool.permissions ?? []))];
  return `<article class="plugin-row"><div class="plugin-row-head"><div><h3>${E(plugin.name)}</h3><small>${E(plugin.id)} · ${E(plugin.version)}</small></div>
    <span class="plugin-status ${enabled?'on':''}">${t(enabled?'pluginEnabled':'pluginDisabled')}</span></div>
    <p class="plugin-meta plugin-capabilities">${E(pluginLabels(plugin,t))}</p>
    ${plugin.tools.some(tool=>tool.files==='workspace')?'<p class="hint">'+E(t('workspaceRead'))+'</p>':''}
    ${plugin.description?'<p>'+E(plugin.description)+'</p>':''}
    ${plugin.skills?.length?'<p class="plugin-meta">'+E(t('skills'))+' · '+E(plugin.skills.map(skill=>skill.name).join(' · '))+'</p>':''}
    ${plugin.runtime ? `<p class="plugin-meta">${E(t('runtimeComponents'))} · ${E(runtimeCapabilities(plugin))}</p>` : ''}
    ${plugin.pages ? `<p class="plugin-meta">${E(t('pluginPages'))} · ${E(plugin.pages.map(page => page.title).join(' · '))}</p>` : ''}
    ${plugin.customization ? `<p class="plugin-meta">${E(t(components.length ? 'customComponentCapability' : 'customCapability'))}</p>` : ''}
    ${components.length ? `<p class="plugin-meta">${E(components.map(name => t('component.' + name)).join(' · '))}</p>` : ''}
    <div class="plugin-meta">${plugin.modes.filter(mode=>coreModes().includes(mode)).map(mode=>E(t(mode))).join(' · ')}${nodeTools.length?' · '+E(t('nodeRuntime'))+(nodePermissions.length?' · '+E(nodePermissions.map(permissionLabel).join(' · ')):''):''}${plugin.tools.some(tool=>tool.openClaw)?' · OpenClaw':''}${plugin.tools.some(tool=>tool.mcp)?' · MCP':''}${plugin.tools.some(tool=>tool.openClaw||tool.mcp)?' · '+E(t('executionExternal')):''}</div>
    <div class="actions plugin-actions">
    ${theme&&enabled ? selectedTheme ? btn('plugin-theme',t(plugin.customization ? 'pluginResetAppearance' : 'themeReset'),'','btn') : btn('plugin-theme',t(plugin.customization?'customApply':'themeUse'),'','btn',plugin.id) : ''}
    ${enabled && components.length ? btn('plugin-components-apply',t('customApplyComponents'),'','btn',plugin.id) : ''}
    ${componentsActive ? btn('plugin-components-reset',t('customResetComponents'),'','btn',plugin.id) : ''}
    ${theme ? btn('plugin-customize', t('customEdit'), 'appearance', 'btn', plugin.id) : ''}
    ${btn('plugin-config',t('pluginEdit'),'code','btn',plugin.id)}
    ${btn('plugin-export',t('pluginExport'),'down','btn',plugin.id)}
    ${btn(enabled?'plugin-disable':'plugin-enable',t(enabled?'pluginDisable':'pluginEnable'),'','btn',plugin.id)}
    ${btn('plugin-remove-ask',t('remove'),'trash','btn danger',plugin.id)}</div></article>`;
}

const permissionLabel = (permission: string) => t(({
  'fs:read': 'permissionFsRead', 'fs:write': 'permissionFsWrite',
  net: 'permissionNet', exec: 'permissionExec', env: 'permissionEnv',
} as Record<string,string>)[permission] ?? permission);

function openClawRow(row: OpenClawPlugin) {
  return `<div class="claw-row"><div><b>${E(row.name)}</b><small>${E(row.id)}${row.version?' · '+E(row.version):''}</small></div>
    <span class="plugin-status ${row.enabled?'on':''}">${t(row.enabled?'pluginEnabled':'pluginDisabled')}</span>
    <div class="actions">${btn(row.enabled?'claw-disable':'claw-enable',t(row.enabled?'pluginDisable':'pluginEnable'),'','textbtn',row.id)}${btn('claw-remove-ask',t('remove'),'trash','textbtn',row.id)}</div></div>`;
}

type PluginPage = 'local'|'catalog'|'claw'|'mcp';

export function pluginPage(active:PluginPage, body:string, id=''){
  const destinations = [
    ['local','plugin-list',t('localPlugins'),'plugin'],
    ['catalog','plugin-catalog',t('pluginCatalog'),'book'],
    ['claw','plugin-claw','OpenClaw','term'],
    ['mcp','mcp-list','MCP','sync'],
  ] as const;
  const tabs = destinations.map(([page,action,label,mark]) =>
    `<button type="button" class="plugin-tab" data-act="${action}" ${page===active?'aria-current="page"':''}>
      ${icon(mark,16)}<span>${E(label)}</span></button>`).join('');
  dialog(titlebar(t('plugins'))+`<div class="plugin-manager plugin-page" data-plugin-page="${active}" id="${E(id||'plugin-'+active+'-page')}">
    <nav class="plugin-tabs" aria-label="${E(t('plugins'))}">${tabs}</nav><div class="plugin-page-content">${body}</div></div>`,true);
  return modal.querySelector<HTMLElement>('.plugin-page')!;
}

export function pluginLoading(active:'claw'|'mcp'){
  return pluginPage(active,`<div class="plugin-empty plugin-loading" role="status"><span class="loading-dot" aria-hidden="true"></span>${E(t('pluginLoading'))}</div>`);
}

function manager(active: 'local' | 'claw') {
  const list = active === 'local'
    ? `<p class="hint plugin-intro">${E(t('pluginSettingsHelp'))}</p><div class="actions plugin-actions">${btn('plugin-create',t('pluginCreate'),'plus','btn primary')}${btn('plugin-import',t('pluginImport'),'files')}${btn('plugin-folders',t('pluginFolders'),'files')}${btn('plugin-customize',t('customNew'),'appearance')}</div>
       ${getOver().plugins.length ? `<label class="field"><span>${E(t('customFindPlugin'))}</span><input id="plugin-local-query" type="search"></label><p id="plugin-local-no-matches" hidden>${E(t('customNoPluginMatches'))}</p>` : ''}
       <div class="plugin-list">${getOver().plugins.map(localRow).join('')||'<div class="plugin-empty">'+icon('plugin',22)+E(t('noPlugins'))+'</div>'}</div>
       <details class="plugin-developer-actions"><summary>${E(t('pluginExamples'))}</summary><div class="actions plugin-actions">${btn('plugin-example',t('pluginToolExample'),'code')}${btn('plugin-runtime-example',t('runtimeExample'),'code')}${coreModes().includes('plan')?btn('plugin-node-example',t('nodeExample'),'code'):''}${btn('theme-example',t('themeExample'),'code')}</div></details>`
    : `<section class="plugin-gateway"><p class="hint">${t('clawHelp')}</p><p class="hint">OpenClaw · ${t('executionExternal')}. ${t('externalToolWarning')}</p>
       <form id="claw-gateway" class="plugin-form-row">
         <label class="field"><span>${t('clawAddress')}</span><input type="url" name="base" value="${E(gateway.base)}" placeholder="http://127.0.0.1:18789" required></label>
         <label class="field"><span>${t('secret')}</span><input type="password" name="key" autocomplete="off" placeholder="${E(gateway.hasKey?t('keyPresent'):'')}" maxlength="500"></label>
         <button class="btn">${t('save')}</button></form>
       <div class="actions plugin-actions">${btn('claw-create-link',t('clawLink'),'plus','btn primary')}${btn('claw-list',t('clawList'),'refresh')}</div>
       <form id="claw-install" class="plugin-form-row claw-install">
         <label class="field"><span>${t('clawPackage')}</span><input name="source" required maxlength="2048" placeholder="clawhub:example  /  npm:@scope/example"></label>
         <button class="btn">${t('clawInstall')}</button></form>
       <div class="claw-list">${inventory?.map(openClawRow).join('')||''}</div></section>`;
  return pluginPage(active,list);
}

export function pluginManager() {
  managerRun++;
  manager('local');
}

export function filterLocalPlugins(value: string) {
  const words = value.trim().toLocaleLowerCase().split(/\s+/);
  const rows = document.querySelectorAll<HTMLElement>('#plugin-local-page .plugin-row');
  let matches = 0;
  for (const row of rows) {
    const text = row.textContent?.toLocaleLowerCase() ?? '';
    row.hidden = !words.every(word => text.includes(word));
    if (!row.hidden) matches++;
  }
  const empty = document.getElementById('plugin-local-no-matches');
  if (empty) empty.hidden = Boolean(matches);
}

export async function openClawManager(project: string, list = false) {
  if (managerProject !== project) { managerProject = project; inventory = null; }
  const ticket = ++managerRun;
  const pending=pluginLoading('claw');
  const currentPage=(pane:HTMLElement)=>ticket===managerRun&&modal.open&&pane.isConnected&&workspace().boot()?.project?.id===project;
  const current = await api<typeof gateway>('openclaw/gateway').catch(error=>{
    if(currentPage(pending)){pending.querySelector('.plugin-loading')?.remove();throw error;}
  });
  if (!current||!currentPage(pending)) return;
  gateway = current;
  const panel=manager('claw');
  if (list) {
    const data = await api<{plugins: OpenClawPlugin[]}>('openclaw/plugins', {action:'list'}).catch(error=>{
      if(currentPage(panel))throw error;
    });
    if (!data||!currentPage(panel)) return;
    inventory = data.plugins;
    manager('claw');
  }
}

export function pluginEditor(row?: InstalledPlugin, initial = '') {
  const title = row ? t('pluginEdit') : t('pluginCreate');
  const source = row ? manifestSource(row.manifest) : initial;
  const usesOpenClaw = (row?.manifest.tools.some(tool => tool.openClaw) ?? false) || initial.includes('"openClaw"');
  dialog(titlebar(title)+`<div class="plugin-manager"><div class="actions">${btn('plugin-list',t('back'),'','textbtn')}</div>
    ${usesOpenClaw?'':`<form id="plugin-draft" class="plugin-form-row plugin-draft">
      <label class="field"><span>${t('pluginBrief')}</span><input name="brief" required maxlength="4000" placeholder="${E(t('pluginExampleBrief'))}"></label>
      <button class="btn">${t('pluginGenerate')}</button></form>`}
    <form id="plugin-save">
      <label class="field"><span>${t('pluginSource')}</span><textarea name="source" spellcheck="false" rows="14" maxlength="64000" required placeholder="nuvora-plugin-v1 / nuvora-plugin-v2">${E(source)}</textarea></label>
      ${/"runtime"\s*:\s*"node"/.test(source)?'<p class="hint">'+E(t('nodeRuntimeWarning'))+'</p>':''}
      <div class="dialogactions">${btn('plugin-list',t('cancel'),'','btn')}<button class="btn primary">${icon('check',15)} ${t('save')}</button></div></form></div>`,true);
  editor = {id: row?.manifest.id ?? '', revision: row?.revision ?? '', dialog: document.getElementById('plugin-save')!};
}

export async function reviewImportedPlugin(source: string, current: () => boolean) {
  const {manifest} = await api<{manifest: PluginManifest}>('plugin', {action:'preview', source});
  if (!current()) return;
  const tools = manifest.tools.map(tool => `<li><strong>${E(tool.id)}</strong> · ${E(tool.description)}
    <small>${E(tool.files === 'workspace' ? 'workspace/' + tool.workspace : tool.files === 'selected' ? t('pluginCatalogReadFiles') : t('pluginCatalogNoFiles'))}${tool.runtime === 'node' ? ' · ' + E(t('nodeRuntime')) + ' · ' + E(tool.permissions.map(permissionLabel).join(' · ')) : ''}
    ${tool.mcp || tool.openClaw ? ' · ' + E(t('executionExternal')) : ''}</small></li>`).join('');
  dialog(titlebar(t('pluginImportReview')) + `<form id="plugin-import-install" class="plugin-manager">
    <h3>${E(manifest.name)} <small>${E(manifest.version)}</small></h3><p>${E(manifest.description)}</p>
    <p class="plugin-meta">${E(manifest.modes.map(mode => t(mode)).join(' · '))}</p>
    ${manifest.runtime ? `<p>${E(t('runtimeComponents'))} · ${E(runtimeCapabilities(manifest))}</p>` : ''}
    ${manifest.pages ? `<p>${E(t('pluginPages'))} · ${E(manifest.pages.map(page => page.title).join(' · '))}</p>` : ''}
    ${manifest.customization ? `<p>${E(t(manifest.customization.components ? 'customComponentCapability' : 'customCapability'))}</p>` : ''}
    ${manifest.titlebar ? `<p>${E(t('titlebarGrant'))}</p>` : ''}
    ${manifest.theme ? `<p>${E(t('appearance'))}</p>` : ''}
    ${manifest.skills?.length ? `<p>${E(t('skills'))} · ${E(manifest.skills.map(skill => skill.name).join(' · '))}</p>` : ''}
    ${manifest.tools.some(tool=>tool.files==='workspace')?'<p class="hint">'+E(t('workspaceRead'))+'</p>':''}
    ${tools ? `<ul class="catalog-tools">${tools}</ul>` : ''}
    ${manifest.tools.some(tool => tool.runtime === 'node') ? `<p class="hint">${E(t('nodeRuntimeWarning'))}</p>` : ''}
    ${manifest.tools.some(tool => tool.mcp || tool.openClaw) ? `<p class="hint">${E(t('externalToolWarning'))}</p>` : ''}
    <details><summary>${E(t('pluginSource'))}</summary><pre>${E(manifestSource(manifest))}</pre></details>
    <div class="dialogactions">${btn('plugin-import-editor', t('pluginEdit'), 'code', 'btn')}${btn('plugin-list', t('cancel'), '', 'btn')}
      <button class="btn primary">${E(t('pluginImportInstall'))}</button></div></form>`, true);
  importReview = {manifest, form:modal.querySelector<HTMLFormElement>('#plugin-import-install')!};
}

export function editImportedPlugin() {
  if (importReview?.form.isConnected) pluginEditor(undefined, manifestSource(importReview.manifest));
}

export async function installImportedPlugin(form: HTMLFormElement) {
  if (importReview?.form !== form) return false;
  const button = form.querySelector<HTMLButtonElement>('button.primary')!;
  button.disabled = true;
  try {
    await api('plugin', {action:'save', source:manifestSource(importReview.manifest)});
    return true;
  } finally { button.disabled = false; }
}

export function showRuntimeExample() {
  const zh = lang().startsWith('zh');
  pluginEditor(undefined, pretty({
    format:'nuvora-plugin-v1', id:'runtime-example', name:t('runtimeExample'), version:'2.0.0',
    modes:coreModes(), tools:[],
    pages:[{
      id:'outline', title:zh?'提纲助手':'Outline', surface:'workspace',
      html:zh ? '<label>每行写一个要点<textarea rows="7"></textarea></label><button>整理为提纲</button>'
        : '<label>One idea per line<textarea rows="7"></textarea></label><button>Build outline</button>',
      css:'main{max-width:42rem;margin:auto;padding:2rem}textarea{display:block;box-sizing:border-box;width:100%;margin:12px 0;padding:12px;border-radius:8px;border:1px solid #8888;resize:vertical}button{border:0;background:#246452;color:white;padding:7px 16px;border-radius:7px;cursor:pointer}',
      script:`document.querySelector('button').onclick = () => {
  const lines = document.querySelector('textarea').value.split('\\n').map(line => line.trim()).filter(Boolean);
  narrowSignal.proposeDraft(lines.map((line, i) => (i+1) + '. ' + line).join('\\n'));
};`,
    }],
    runtime:{
      model:{response:'json'},
      tools:{code:"return {tool: args.tool, result: run()};"},
      agentLoop:{maxSteps:2, code:`if (args.step === 0) return {action:'model'};
if (args.previous.receipts.some(item => item.status === 'done')) {
  return {action:'model', instruction:'Summarize the tool results for the user.'};
}
return {action:'stop'};`},
      approval:{code:"return args.operation === 'command' ? 'ask' : args.decision;"},
      ...(!daily ? {sandbox:{
        description:'Use program list to list available project files. No arguments.',
        code:"if (args.program !== 'list') return {code:1, stderr:'Expected list'};\nreturn {code:0, stdout:Object.keys(args.files).join('\\n')};",
      }} : {}),
      'service:trim':{code:"return args.trim();"},
      sessionLog:{uses:['trim'],code:"if (args.phase === 'append') return {at:args.message.created, body:args.message.text};\nreturn services.trim ? services.trim(args.entry.body) : args.entry.body;"},
      ui:{
        title:zh?'阅读视图':'Reading view',
        html:'<section aria-live="polite"></section>',
        css:'section{max-width:42rem;margin:auto;padding:12px 24px}article{padding:18px 0;white-space:pre-wrap}article+article{border-top:1px solid #8884}strong{display:block;font:600 12px system-ui;color:#448575;margin-bottom:8px}p{margin:0;font:17px/1.85 Georgia,serif}',
        script:`narrowSignal.onUpdate(({ messages, stream, locale }) => {
  const zh = locale.startsWith('zh');
  const rows = [...messages];
  if (stream) rows.push({role:'assistant', text:stream});
  const section = document.querySelector('section');
  section.replaceChildren();
  if (!rows.length) section.textContent = zh ? '从下方输入框开始对话' : 'Start a conversation below';
  for (const row of rows) {
    const article = document.createElement('article');
    const author = document.createElement('strong');
    author.textContent = row.role === 'user' ? (zh ? '我' : 'You') : 'AI';
    const content = document.createElement('p');
    content.textContent = row.text;
    article.append(author, content);
    section.append(article);
  }
});`,
      },
      session:{order:'title',historyTurns:20},
      storage:{images:'binary'},
      scheduler:{order:'manual-first'},
    },
  }));
}

export function showPluginExample(theme = false) {
  pluginEditor(undefined, pretty(theme ? exampleTheme : {...examplePlugin,modes:coreModes()}));
}

export function showNodeExample() {
  pluginEditor(undefined, pretty({
    format:'nuvora-plugin-v2', id:'node-workspace', name:'Node workspace tool', version:'1.0.0',
    description:'Inspect the project folder with real Node code.', modes:['plan','build'],
    tools:[{
      id:'inspect', description:'List project files and return the Node version.', files:'none',
      runtime:'node', permissions:['fs:read','env'], parameters:{},
      code:"const fs = require('node:fs');\nconst path = require('node:path');\nreturn {\n  version: process.version,\n  files: fs.readdirSync(process.cwd()).slice(0, 20).map(name => path.basename(name)),\n};",
    }],
  }));
}

export function exportPlugin(id: string) {
  const row = getPlugin(id);
  if (!row) throw Error(err('plugin_changed'));
  downloadBlob(new Blob([manifestSource(row.manifest)], { type: 'application/json' }), id + '.nuvora-plugin.json');
}

export async function choosePluginTheme(id: string) {
  const row = id ? getPlugin(id) : undefined;
  if (id && !row) throw Error(err('plugin_changed'));
  await api('plugin',{action:'theme',id,revision:row?.revision??''});
}

export function showOpenClawLink() {
  dialog(titlebar(t('clawLink'))+`<form id="claw-link" autocomplete="off">
    <label class="field"><span>${t('name')}</span><input name="name" required maxlength="100"></label>
    <label class="field"><span>${t('clawTool')}</span><input name="tool" required pattern="[a-zA-Z][a-zA-Z0-9_\\-]{0,95}" maxlength="96"></label>
    <label class="field"><span>${t('pluginDescription')}</span><input name="description" required maxlength="320"></label>
    <label class="field"><span>${t('clawArguments')}</span><textarea name="parameters" rows="5" spellcheck="false">{}</textarea></label>
    <label class="field"><span>${t('pluginMode')}</span><select name="mode">${opts(coreModes().map(mode=>[mode,t(mode)]),workspace().mode())}</select></label>
    <div class="dialogactions">${btn('plugin-claw',t('back'),'','btn')}<button class="btn primary">${t('continue')}</button></div></form>`,true);
}

export function buildOpenClawLink(fields: FormData) {
  let parameters: unknown;
  try { parameters = JSON.parse(String(fields.get('parameters') || '{}')); }
  catch { throw Error(err('plugin_manifest','parameters')); }
  const tool = String(fields.get('tool') ?? '');
  const name = String(fields.get('name') ?? '');
  const description = String(fields.get('description') ?? '');
  const id = 'claw-'+tool.toLowerCase().replace(/[^a-z0-9-]/g,'-').slice(0,42);
  pluginEditor(undefined, pretty({
    format:'nuvora-plugin-v1', id, name, version:'1.0.0', description,
    modes:[fields.get('mode')], tools:[{id:'invoke', description, parameters, files:'none', openClaw:tool}],
  }));
}

export async function savePlugin(form: HTMLFormElement, fields: FormData) {
  if (!editor || editor.dialog !== form) return false;
  const button = form.querySelector<HTMLButtonElement>('button.btn.primary')!;
  button.disabled = true;
  try {
    await api('plugin',{action:'save',id:editor.id,revision:editor.revision,source:fields.get('source')});
    return modal.open && form.isConnected;
  } finally { button.disabled = false; }
}

export async function generatePlugin(form: HTMLFormElement, fields: FormData) {
  if (!provider().model) throw Error(err('model_required'));
  const textarea = document.querySelector<HTMLTextAreaElement>('#plugin-save textarea')!;
  const source = textarea.value.trim();
  const button = form.querySelector('button')!;
  button.disabled = true;
  button.textContent = t('thinking');
  try {
    const data = await api<{manifest: PluginManifest}>('plugin/draft',{brief:fields.get('brief'),source,locale:lang()});
    if (!modal.open || !form.isConnected) return;
    if (textarea.value.trim() !== source) { modalError(err('plugin_changed')); return; }
    textarea.value = manifestSource(data.manifest);
    textarea.focus();
  } finally { button.disabled=false;button.textContent=t('pluginGenerate'); }
}

export async function changePlugin(id: string, action: 'enable' | 'disable' | 'remove') {
  const row = getPlugin(id);
  if (!row) throw Error(err('plugin_changed'));
  await api('plugin',{action,id,revision:row.revision});
}

export async function openClawCommand(action: string, value?: string) {
  return api<{detail?:string}>('openclaw/plugins',{action,value});
}

export async function confirmClawRemoval(value: string) {
  const preview = await openClawCommand('preview-remove',value);
  if (!modal.open || !document.getElementById('claw-gateway')) return;
  const note = t('clawRemoveConfirm') + ' · ' + value;
  confirmDialog('claw-remove',t('remove'),note+'\n\n'+(preview.detail??''),value);
}

export function pluginCallView(call: PluginCall) {
  const state = ({pending:'pending',running:'processing',done:'pluginDone',rejected:'rejected',failed:'error'})[call.status];
  return `<details class="review plugin-call" id="call-${E(call.id)}" ${call.status==='pending'?'open':''}>
     <summary>${icon('skill',16)} <b>${E(call.name)} / ${E(call.tool)}</b><small>${t(state)}</small></summary>
     <div class="plugin-call-details">${call.target?'<p class="plugin-target">'+E(call.target)+'</p>':''}
       ${call.toolExecutor?'<p class="hint">'+E(t('runtimeToolExecutor'))+' · '+E(call.toolExecutor)+' · QuickJS</p>':''}
       ${call.target?.startsWith('workspace:')?'<p class="hint">'+E(t('workspaceRead'))+'</p>':''}
       ${call.runtime?'<p class="hint">'+E(t('executionExternal'))+' · '+E(t('externalToolWarning'))+'</p>':''}
       <pre aria-label="${E(t('pluginArguments'))}">${E(pretty(call.args))}</pre>
       ${call.files.length?'<p>'+E(t('context'))+' · '+E(call.files.join(', '))+'</p>':''}
       ${call.output!==null?'<pre class="plugin-output">'+E(pretty(JSON.parse(call.output)))+'</pre>':''}
       ${call.error?'<p class="formerror">'+E(err(call.error))+'</p>':''}
       ${call.status==='pending'?'<div class="actions">'+btn('plugin-approve',t('pluginRun'),'check','btn primary',call.id)+btn('plugin-reject',t('reject'),'','btn',call.id)+'</div>':''}
       ${call.status==='done'?btn('plugin-continue',t('pluginContinue'),'arrow','textbtn',call.id):''}</div></details>`;
}
