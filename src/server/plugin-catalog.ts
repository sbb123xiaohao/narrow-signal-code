import { explorer, investigationLoop } from './workspace-tools.js';
import {createHash,randomUUID} from 'node:crypto';
import {Problem,nonempty,str} from '../shared/contracts.js';
import type {Core,Mode} from '../shared/contracts.js';
import {builtinCatalogId,catalogFormat,pluginKind,pluginKinds} from '../shared/plugin-catalog.js';
import type {CatalogEntry,CatalogSource,CatalogStatus,PluginCatalogListing,PluginCatalogReview,PluginKind} from '../shared/plugin-catalog.js';
import {examplePlugin,exampleTheme,pluginFitsCore,pluginIdPattern,pluginManifestLimit,pluginModes,pluginUsesNode} from '../shared/plugins.js';
import type {InstalledPlugin,PluginManifest} from '../shared/plugins.js';
import {comparePluginVersions,parsePluginVersion} from './plugin-versions.js';
import {validatedManifest} from './plugins.js';
import type {Plugins} from './plugins.js';
import {endpoint} from './store.js';
import type {Store} from './store.js';

const indexLimit=256_000;
const maxEntries=128;
const maxSources=8;
const reviewLife=5*60_000;
const sha=(data:string|Buffer)=>createHash('sha256').update(data).digest('hex');
const digestPattern=/^[a-f0-9]{64}$/;
const builtin:CatalogSource={id:builtinCatalogId,name:'Narrow Signal',url:null};

const bundled:PluginManifest[]=[explorer,investigationLoop,examplePlugin,exampleTheme,{
  format:'nuvora-plugin-v1',id:'json-format',name:'JSON Formatter',version:'1.0.0',
  description:'Validate JSON and format it with readable indentation.',modes:['chat','plan','build'],
  tools:[{id:'format',description:'Validate and format JSON text.',files:'none',parameters:{
    text:{type:'string',description:'JSON text to format',required:true},
  },code:"try {\n  const formatted = JSON.stringify(JSON.parse(args.text), null, 2);\n  if (formatted.length > 8000) return { error: 'Formatted output is too long.' };\n  return { formatted };\n} catch {\n  return { error: 'Invalid JSON.' };\n}"}],
},{
  format:'nuvora-plugin-v1',id:'selected-file-stats',name:'Selected File Statistics',version:'1.0.0',
  description:'Count lines and characters in the project text files selected for this turn.',modes:['plan','build'],
  tools:[{id:'count',description:'Count lines and characters for each selected project file.',files:'selected',parameters:{},
    code:"return project.files.map(({ path, text }) => ({\n  path,\n  lines: text ? text.split(/\\r?\\n/).length : 0,\n  characters: Array.from(text).length\n}));"}],
}];

function entryFrom(plugin:PluginManifest,bytes:Buffer):CatalogEntry {
  return {id:plugin.id,version:plugin.version,name:plugin.name,description:plugin.description,modes:plugin.modes,
    kind:pluginKind(plugin),selectedFiles:plugin.tools.some(tool=>tool.files==='selected'),
    workspaceFiles:plugin.tools.some(tool=>tool.files==='workspace'),nodeTools:pluginUsesNode(plugin.tools),sha256:sha(bytes)};
}

const builtinFiles=new Map(bundled.map(plugin=>{
  const bytes=Buffer.from(JSON.stringify(plugin));
  return [plugin.id,{bytes,entry:entryFrom(plugin,bytes)}];
}));

const badIndex=()=>new Problem(502,'plugin_catalog_index');
const sourceMissing=()=>new Problem(404,'plugin_catalog_source_missing');
const decode=(bytes:Buffer)=>new TextDecoder('utf-8',{fatal:true}).decode(bytes);
function record(raw:unknown):Record<string,unknown> {
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw badIndex();
  return raw as Record<string,unknown>;
}

function decodeIndex(bytes:Buffer) {
  let decoded:unknown;
  try{decoded=JSON.parse(decode(bytes));}catch{throw badIndex();}
  const index=record(decoded);
  if(index.format!==catalogFormat||!Array.isArray(index.entries)||index.entries.length>maxEntries)throw badIndex();
  const ids=new Set<string>();
  return index.entries.map((item:unknown):CatalogEntry=>{
    const row=record(item),{id,version,name,description,modes,kind,selectedFiles,nodeTools,workspaceFiles,sha256}=row;
    if(typeof id!=='string'||!pluginIdPattern.test(id)||ids.has(id)||typeof version!=='string'||!parsePluginVersion(version)||
      typeof name!=='string'||name!==name.trim()||name.length===0||name.length>100||typeof description!=='string'||description.length>640||
      !Array.isArray(modes)||!modes.length||modes.length>pluginModes.length||new Set(modes).size!==modes.length||modes.some(mode=>!pluginModes.includes(mode))||
      typeof kind!=='string'||!(pluginKinds as readonly string[]).includes(kind)||typeof selectedFiles!=='boolean'||
      (workspaceFiles!==undefined&&typeof workspaceFiles!=='boolean')||
      (nodeTools!==undefined&&typeof nodeTools!=='boolean')||
      typeof sha256!=='string'||!digestPattern.test(sha256))throw badIndex();
    ids.add(id);
    return {id,version,name,description,modes:modes as Mode[],kind:kind as PluginKind,selectedFiles,workspaceFiles:workspaceFiles===true,nodeTools:nodeTools===true,sha256};
  });
}

async function download(url:string,limit:number) {
  try{
    const response=await fetch(url,{headers:{Accept:'application/json'},redirect:'error',credentials:'omit',signal:AbortSignal.timeout(6_000)});
    if(!response.ok||!response.body||Number(response.headers.get('content-length'))>limit){
      await response.body?.cancel();
      throw new Problem(502,'plugin_catalog_fetch');
    }
    const reader=response.body.getReader(),parts:Uint8Array[]=[];
    let size=0;
    try{
      for(;;){
        const {value,done}=await reader.read();
        if(done)break;
        size+=value.byteLength;
        if(size>limit)throw new Problem(502,'plugin_catalog_fetch');
        parts.push(value);
      }
    }finally{try{await reader.cancel();}catch{}reader.releaseLock();}
    return Buffer.concat(parts,size);
  }catch{throw new Problem(502,'plugin_catalog_fetch');}
}

async function indexOf(source:CatalogSource) {
  if(!source.url)return Array.from(builtinFiles.values(),item=>item.entry);
  return decodeIndex(await download(source.url,indexLimit));
}

async function packageOf(source:CatalogSource,row:CatalogEntry) {
  if(!source.url)return builtinFiles.get(row.id)!.bytes;
  const file='manifests/'+encodeURIComponent(row.id)+'/'+encodeURIComponent(row.version)+'.json';
  return download(new URL(file,source.url).href,pluginManifestLimit);
}

type Pending={project:string;source:string;sha256:string;manifest:PluginManifest;revision:string;expires:number};

export class PluginCatalog {
  private readonly store:Store;
  private readonly plugins:Plugins;
  private readonly core:Core;
  private readonly reviews=new Map<string,Pending>();

  constructor(store:Store,plugins:Plugins,core:Core){
    this.store=store;this.plugins=plugins;this.core=core;
  }

  private sources(project:string){return [builtin,...this.store.kv<CatalogSource[]>('pluginCatalog:'+project,[])];}

  private source(project:string,id:unknown){
    const source=this.sources(project).find(item=>item.id===id);
    if(!source)throw sourceMissing();
    return source;
  }

  add(project:string,b:Record<string,unknown>){
    const name=nonempty(b.name,64);
    let url:string;
    try{url=endpoint(b.url);}catch{throw new Problem(400,'plugin_catalog_url');}
    const source:CatalogSource={id:sha(url),name,url};
    this.store.tx(()=>{
      const sources=this.sources(project).slice(1);
      if(sources.some(item=>item.id===source.id))throw new Problem(409,'plugin_catalog_source_exists');
      if(sources.length>=maxSources)throw new Problem(400,'plugin_catalog_source_limit');
      this.store.put('pluginCatalog:'+project,[...sources,source]);
    });
    return {source};
  }

  remove(project:string,id:unknown){
    this.store.tx(()=>{
      const source=this.source(project,id);
      if(!source.url)throw new Problem(400,'invalid_input');
      this.store.put('pluginCatalog:'+project,this.sources(project).filter(item=>item.url&&item.id!==source.id));
    });
    for(const [key,review] of this.reviews){
      if(review.project===project&&review.source===id)this.reviews.delete(key);
    }
    return {ok:true};
  }

  private status(source:string,entry:CatalogEntry,current?:InstalledPlugin):CatalogStatus {
    if(!pluginFitsCore(entry.modes,entry.selectedFiles,this.core,entry.nodeTools===true))return 'incompatible';
    if(!current)return 'available';
    if(current.catalog?.source!==source||!parsePluginVersion(current.manifest.version))return 'other-source';
    const compared=comparePluginVersions(entry.version,current.manifest.version);
    if(compared>0)return 'update';
    if(compared<0)return 'newer-installed';
    return current.catalog.sha256===entry.sha256?'installed':'reissued';
  }

  async browse(project:string):Promise<PluginCatalogListing> {
    const sources=this.sources(project);
    const responses=await Promise.allSettled(sources.map(indexOf));
    const installed=new Map(this.plugins.list(project).map(row=>[row.manifest.id,row]));
    const entries:PluginCatalogListing['entries']=[],issues:PluginCatalogListing['issues']=[];
    for(const [position,response] of responses.entries()){
      const source=sources[position].id;
      if(response.status==='rejected'){
        issues.push({source,code:response.reason instanceof Problem?response.reason.code:'plugin_catalog_fetch'});
        continue;
      }
      for(const entry of response.value){
        const current=installed.get(entry.id);
        entries.push({...entry,source,installedVersion:current?.manifest.version??null,status:this.status(source,entry,current)});
      }
    }
    return {sources,entries,issues};
  }

  async review(project:string,b:Record<string,unknown>):Promise<PluginCatalogReview> {
    const source=this.source(project,b.source);
    const entry=(await indexOf(source)).find(row=>row.id===b.id);
    if(!entry||entry.version!==b.version||entry.sha256!==b.sha256)throw new Problem(409,'plugin_catalog_changed');
    if(!pluginFitsCore(entry.modes,entry.selectedFiles,this.core,entry.nodeTools===true))throw new Problem(400,'core_mode');
    const bytes=await packageOf(source,entry);
    if(sha(bytes)!==entry.sha256)throw new Problem(409,'plugin_catalog_integrity');
    let text:string;
    try{text=decode(bytes);}catch{throw new Problem(400,'plugin_manifest','UTF-8');}
    const data=await validatedManifest(text);
    if(data.tools.some(tool=>tool.openClaw||tool.mcp))throw new Problem(400,'plugin_catalog_native');
    const found=entryFrom(data,bytes);
    if(found.id!==entry.id||found.version!==entry.version||found.kind!==entry.kind||found.selectedFiles!==entry.selectedFiles||
      found.nodeTools!==(entry.nodeTools===true)||found.workspaceFiles!==(entry.workspaceFiles===true)||
      found.name!==entry.name||found.description!==entry.description||found.modes.length!==entry.modes.length||
      !found.modes.every(mode=>entry.modes.includes(mode)))throw new Problem(409,'plugin_catalog_integrity');
    this.source(project,source.id);
    const current=this.plugins.get(project,entry.id);
    const status=this.status(source.id,entry,current);
    if(status!=='available'&&status!=='update')throw new Problem(409,'plugin_catalog_changed');
    const now=Date.now();
    for(const [key,review] of this.reviews)if(review.expires<=now)this.reviews.delete(key);
    if(this.reviews.size>=64)this.reviews.delete(this.reviews.keys().next().value!);
    const ticket=randomUUID();
    this.reviews.set(ticket,{project,source:source.id,sha256:entry.sha256,manifest:data,revision:current?.revision??'',expires:now+reviewLife});
    return {ticket,source,sha256:entry.sha256,manifest:data,previous:current?.manifest??null};
  }

  confirm(project:string,value:unknown){
    const ticket=str(value,64);
    const review=this.reviews.get(ticket);
    if(!review||review.project!==project||review.expires<=Date.now())throw new Problem(409,'plugin_catalog_review_expired');
    this.source(project,review.source);
    this.plugins.save(project,review.manifest,review.revision?review.manifest.id:'',review.revision,{source:review.source,sha256:review.sha256});
    this.reviews.delete(ticket);
    return {ok:true};
  }
}
