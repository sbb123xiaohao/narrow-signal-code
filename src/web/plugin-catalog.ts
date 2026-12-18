import { pluginLabels } from '../shared/plugin-labels.js';
import {err,t} from './i18n.js';
import {api,btn,dialog,E,modal,titlebar} from './ui.js';
import {pluginPage, runtimeCapabilities} from './plugins.js';
import {workspace} from './state.js';
import {builtinCatalogId} from '../shared/plugin-catalog.js';
import type {CatalogListing,CatalogSource,CatalogStatus,PluginCatalogListing,PluginCatalogReview} from '../shared/plugin-catalog.js';
import type {PluginManifest} from '../shared/plugins.js';

const pageSize=36;
const statusKey:Record<CatalogStatus,string>={
  available:'',installed:'pluginCatalogInstalled',update:'',incompatible:'pluginCatalogIncompatible',
  'other-source':'pluginCatalogOtherSource','newer-installed':'pluginCatalogNewer','reissued':'pluginCatalogReissued',
};
const kindKey={tool:'pluginCatalogTool',theme:'pluginCatalogTheme',combined:'pluginCatalogCombined',skill:'skills'};
const builtinLabels:Record<string,string>={'text-stats':'pluginCatalogText','deep-blue':'pluginCatalogBlue',
  'json-format':'pluginCatalogJson','selected-file-stats':'pluginCatalogFiles'};
const sourceName=(source:CatalogSource)=>source.id===builtinCatalogId?t('pluginCatalogBuiltin'):source.name;
const label=(row:CatalogListing)=>row.source===builtinCatalogId&&builtinLabels[row.id]?t(builtinLabels[row.id]):row.name;
const key=(row:CatalogListing)=>row.source+':'+row.id;
let view={project:'',listing:null as PluginCatalogListing|null,query:'',shown:pageSize};

function sourcePanel(list:PluginCatalogListing|null,open:boolean){
  const rows=list?.sources.map(source=>`<div class="catalog-source"><div><b>${E(sourceName(source))}</b>${source.url?`<small>${E(source.url)}</small>`:''}</div>
    ${source.url?btn('plugin-catalog-remove',t('pluginCatalogRemoveSource'),'trash','textbtn',source.id):''}</div>`).join('')??'';
  return `<details id="plugin-catalog-sources" ${open?'open':''}><summary>${E(t('pluginCatalogSources'))}</summary>
    <div class="catalog-source-list">${rows}</div>
    <form id="plugin-catalog-source-form" class="plugin-form-row">
      <label class="field"><span>${E(t('name'))}</span><input name="name" required maxlength="64"></label>
      <label class="field"><span>${E(t('pluginCatalogIndex'))}</span><input name="url" type="url" placeholder="https://example.org/plugins/index.json" required maxlength="1000"></label>
      <button class="btn">${E(t('pluginCatalogAddSource'))}</button></form></details>`;
}

function rows(){
  const list=view.listing;
  if(!list)return '';
  const names=new Map(list.sources.map(source=>[source.id,sourceName(source)]));
  const query=view.query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const entries=list.entries.filter(row=>{
    const text=[label(row),row.id,row.name,row.description,t(kindKey[row.kind]),names.get(row.source)].join(' ').toLowerCase();
    return query.every(word=>text.includes(word));
  }).sort((a,b)=>Number(b.status==='update')-Number(a.status==='update'));
  const cards=entries.slice(0,view.shown).map(row=>{
    const action=row.status==='available'?'pluginCatalogReviewInstall':row.status==='update'?'pluginCatalogReviewUpdate':'';
    const version=row.status==='update'?row.installedVersion+' → '+row.version:row.version;
    return `<article class="plugin-row catalog-plugin"><div class="plugin-row-head"><div><h3>${E(label(row))}</h3>
      <small>${E(row.id)} · ${E(version)} · ${E(names.get(row.source))}</small></div>
      ${statusKey[row.status]?'<span class="plugin-status">'+E(t(statusKey[row.status]))+'</span>':''}</div>
      ${row.description?'<p>'+E(row.description)+'</p>':''}
      <div class="plugin-meta">${[t(kindKey[row.kind]),...row.modes.map(mode=>t(mode))].map(E).join(' · ')}</div>
      ${row.workspaceFiles?'<p class="hint">'+E(t('workspaceRead'))+'</p>':''}
      ${action?'<div class="actions">'+btn('plugin-catalog-review',t(action),'','btn',key(row))+'</div>':''}</article>`;
  });
  if(!cards.length)return `<div class="plugin-empty" role="status">${E(t('pluginCatalogEmpty'))}</div>`;
  return cards.join('')+(entries.length>view.shown?btn('plugin-catalog-more',t('pluginCatalogMore'),'down','btn'):'');
}

function paintCatalog(loading=false,sourcePanelOpen=false){
  const list=view.listing;
  const issues=(list?.issues??[]).map(issue=>{
    const source=list!.sources.find(item=>item.id===issue.source);
    return `<p class="hint" role="status">${E(source?sourceName(source):issue.source)} · ${E(err(issue.code))}</p>`;
  }).join('');
  const panel=pluginPage('catalog',`<div class="plugin-form-row">
    <label class="field"><span>${E(t('pluginCatalogSearch'))}</span><input id="plugin-catalog-query" type="search" value="${E(view.query)}" maxlength="120"></label>
    ${btn('plugin-catalog-refresh',t('pluginCatalogCheck'),'refresh')}</div>
    ${loading?`<small role="status" class="plugin-loading"><span class="loading-dot" aria-hidden="true"></span>${E(t('pluginCatalogLoading'))}</small>`:''}
    ${sourcePanel(list,sourcePanelOpen)}${issues}
    <div class="plugin-list catalog-grid" id="plugin-catalog-results">${rows()}</div>`,'plugin-catalog');
  panel.querySelector<HTMLButtonElement>('[data-act=plugin-catalog-refresh]')!.disabled=loading;
  return panel;
}

export async function openPluginCatalog(project:string,keepSources=false){
  if(project!==view.project)view={project,listing:null,query:'',shown:pageSize};
  const panel=paintCatalog(true,keepSources);
  const current=()=>modal.open&&panel.isConnected&&workspace().boot()?.project?.id===project;
  try{
    const list=await api<PluginCatalogListing>('plugin/catalog');
    if(!current())return;
    view.listing=list;
  }catch(error){
    if(current())throw error;
  }finally{
    if(current()){
      const query=panel.querySelector<HTMLInputElement>('#plugin-catalog-query')!;
      const active=document.activeElement;
      const selection=[query.selectionStart,query.selectionEnd] as const;
      const open=panel.querySelector<HTMLDetailsElement>('#plugin-catalog-sources')!.open;
      const next=paintCatalog(false,open);
      for(const input of panel.querySelectorAll<HTMLInputElement>('#plugin-catalog-source-form input')){
        const replacement=next.querySelector<HTMLInputElement>(`#plugin-catalog-source-form input[name="${input.name}"]`)!;
        replacement.value=input.value;
        if(active===input)replacement.focus();
      }
      if(active===query){
        const replacement=next.querySelector<HTMLInputElement>('#plugin-catalog-query')!;
        replacement.focus();
        if(selection[0]!==null&&selection[1]!==null)replacement.setSelectionRange(selection[0],selection[1]);
      }
    }
  }
}

export function filterPluginCatalog(query:string){
  view.query=query;
  view.shown=pageSize;
  const result=document.getElementById('plugin-catalog-results');
  if(result)result.innerHTML=rows();
}

export function morePlugins(){
  view.shown+=pageSize;
  const result=document.getElementById('plugin-catalog-results');
  if(result)result.innerHTML=rows();
}

export function backToPluginCatalog(){paintCatalog();}

function packageDetails(plugin:PluginManifest){
  const permissions=plugin.tools.some(tool=>tool.files==='workspace')?'workspaceRead':plugin.tools.some(tool=>tool.files==='selected')?'pluginCatalogReadFiles':'pluginCatalogNoFiles';
  return `<p class="plugin-meta">${[pluginLabels(plugin,t),...plugin.modes.map(mode=>t(mode)),t(permissions)].map(E).join(' · ')}</p>
    ${plugin.runtime ? `<p class="plugin-meta">${E(t('runtimeComponents'))} · ${E(runtimeCapabilities(plugin))}</p>` : ''}
    ${plugin.pages ? `<p class="plugin-meta">${E(t('pluginPages'))} · ${E(plugin.pages.map(page => page.title).join(' · '))}</p>` : ''}
    ${plugin.customization ? `<p class="plugin-meta">${E(t(plugin.customization.components ? 'customComponentCapability' : 'customCapability'))}</p>` : ''}
    ${plugin.theme?`<p class="plugin-meta"><span class="theme-swatch" style="background:${E(plugin.theme.accent)}"></span> ${E(plugin.theme.accent)}
      <span class="theme-swatch" style="background:${E(plugin.theme.banner)}"></span> ${E(plugin.theme.banner)}</p>`:''}
    ${plugin.tools.length?'<ul class="catalog-tools">'+plugin.tools.map(tool=>`<li><b>${E(tool.id)}</b> · ${E(tool.description)} <small>${E(tool.files==='workspace'?'workspace/'+tool.workspace:t(tool.files==='selected'?'pluginCatalogReadFiles':'pluginCatalogNoFiles'))}</small></li>`).join('')+'</ul>':''}
    ${plugin.skills?.length?`<p class="plugin-meta">${E(t('skills'))}</p><ul class="catalog-tools">${plugin.skills.map(skill=>`<li><b>${E(skill.name)}</b>${skill.description?' · '+E(skill.description):''}</li>`).join('')}</ul>`:''}`;
}

function renderReview(review:PluginCatalogReview){
  const {source,manifest,previous,sha256,ticket}=review;
  const display=source.id===builtinCatalogId&&builtinLabels[manifest.id]?t(builtinLabels[manifest.id]):manifest.name;
  dialog(titlebar(t(previous?'pluginCatalogReviewUpdate':'pluginCatalogReviewInstall'))+`<div class="plugin-manager plugin-package-review">
    <h3>${E(display)}</h3><p class="plugin-meta">${E(manifest.id)} · ${E(previous?previous.version+' → '+manifest.version:manifest.version)}</p>
    <p class="hint">${E(sourceName(source))}${source.url?' · '+E(source.url):''}</p>
    <p>${E(manifest.description)}</p>${packageDetails(manifest)}
    ${previous?`<details><summary>${E(t('pluginCatalogPrevious'))} · ${E(previous.version)}</summary>${packageDetails(previous)}<pre>${E(JSON.stringify(previous,null,2))}</pre></details>`:''}
    <details><summary>${E(t('pluginCatalogManifest'))}</summary><p class="plugin-digest">SHA-256 · ${E(sha256)}</p><pre>${E(JSON.stringify(manifest,null,2))}</pre></details>
    <p class="hint">${E(t(previous?'pluginCatalogUpdateHelp':'pluginCatalogInstallHelp'))}</p>
    <div class="dialogactions">${btn('plugin-catalog-back',t('back'))}${btn('plugin-catalog-confirm',t(previous?'pluginCatalogConfirmUpdate':'pluginCatalogConfirmInstall'),'check','btn primary',ticket)}</div></div>`,true);
}

export async function reviewCatalogEntry(value:string,button:HTMLButtonElement){
  const entry=view.listing?.entries.find(row=>key(row)===value);
  if(!entry)return;
  button.disabled=true;
  try{
    const {source,id,version,sha256}=entry;
    const review=await api<PluginCatalogReview>('plugin/catalog',{action:'review',source,id,version,sha256});
    if(modal.open&&button.isConnected)renderReview(review);
  }finally{button.disabled=false;}
}
