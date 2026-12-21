import { chooseRuntime, modelAdapter, pluginRevision, runtimeBindings } from './runtime-components.js';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { Problem, nonempty, requiredText, storedText, str } from '../shared/contracts.js';
import type { CloudConnection, ConnectionsSnapshot, Core, LoginStartupStatus, Overview, Project, Provider, WorkspaceBoot, WorkspaceSnapshot, WslDistribution } from '../shared/contracts.js';
import { normalizeProvider } from './store.js';
import { sourceKit } from './archive.js';
import { digest, FILE_LIMIT, readSource, scan } from './files.js';
import { readInspection } from './workspace-tools.js';
import { previewEditMerge, reviewEdits } from './edits.js';
import { modelCatalog, providerKey, withProvider } from './providers.js';
import { gitAction,gitBusy } from './git-workspace.js';
import { hookHistory } from './agent-hooks.js';
import { investigationAction } from './investigations.js';
import { changeControls,controls } from './agent-controls.js';
import { commandJobs,resultPage } from './command-output.js';
import { workCommands } from './work-commands.js';
import { resumeStep } from './agent-progress.js';
import { generateText } from './assistant.js';
import type { Prompt } from './assistant.js';
import { openInteractiveCores } from './core-runtime.js';
import { failure,json,readBody,readBytes } from './net.js';
import { draftInstructions, draftManifest, manifest, validatedManifest } from './plugins.js';
import { pluginFolders } from './plugin-files.js';
import { OpenClaw } from './openclaw.js';
import { pluginFitsCore, pluginManifestLimit, pluginUsesNode } from '../shared/plugins.js';
import { version } from '../shared/version.js';
import { approvalModes, sandboxModes } from '../shared/permissions.js';
import { changeTask, reviewTask } from './tasks.js';
import { extractDocument } from './documents.js';
import { renderWord } from './word-layout.js';
import { documentLimit } from '../shared/documents.js';
import { searchHistory, trackHistory } from './history.js';
import { ReminderScheduler } from './reminders.js';
import type { NativeReminders } from './reminders.js';
import { ScheduledMessages } from './scheduled-messages.js';
import { parseSkillDraft, skillInstructions } from './skill-draft.js';
import { listSkills } from './skills.js';
import { usageReport } from './usage-report.js';
import { providerAccount } from './provider-account.js';
import { exportSession, importSession, removalPreview } from './session-archive.js';
import { sessionArchiveLimit } from '../shared/session-archive.js';
import type { NativeScheduler } from '../desktop/scheduler.js';
import type { desktopShortcutPreferences } from '../desktop/shortcut-preferences.js';
import { workspaceHome } from './schedule-tick.js';
import { providerLimit, saveWithVault, type ModelVault, type VaultUpdate } from './model-vault.js';
import type { UpdateControl } from './update-control.js';
import { openWorkspace } from './workspace-runtime.js';
import type { WorkspaceLease } from './workspace-runtime.js';
import { editRecoveryConflicts, ensureEditRecovery } from './edit-batches.js';
import { detectIsolationPlatform, projectSandbox } from './isolation.js';
import { listWslDistributions, startWslDistribution } from './isolation-wsl.js';
import { ChatGptPlan } from './chatgpt-plan.js';
import type { ChatGptProtection } from './chatgpt-plan-store.js';
import { chatGptUsageUrl } from '../shared/chatgpt-plan.js';

const publicDir=fileURLToPath(new URL('../public/',import.meta.url));
const hashedAsset = /^\/assets\/[\w-]+-[\w-]{8}\.(?:js|css)$/;
const mime:Record<string,string>={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.png':'image/png','.svg':'image/svg+xml','.ico':'image/x-icon','.woff2':'font/woff2','.json':'application/json','.gz':'application/gzip',
  '.wasm':'application/wasm','.bcmap':'application/octet-stream','.pfb':'application/octet-stream','.ttf':'font/ttf','.icc':'application/vnd.iccprofile'};
interface NativeStartup {
  status():LoginStartupStatus;
  setEnabled(enabled:boolean):LoginStartupStatus;
}
export interface Options {
  dir?:string;root?:string;port?:number;pickDirectory?:()=>Promise<string|undefined>;openTerminal?:(root:string)=>Promise<void>;
  nativeReminders?:NativeReminders;nativeStartup?:NativeStartup;nativeScheduler?:NativeScheduler;modelVault?:ModelVault;updater?:UpdateControl;
  workspaceLease?:WorkspaceLease;deferWork?:boolean;sourceDownloads?:boolean;
  desktopShortcuts?:ReturnType<typeof desktopShortcutPreferences>;
  chatGptProtection?: ChatGptProtection;
  openExternal?: (url: string) => Promise<void>;
}
export async function startServer(o:Options={}) {
  const workspace=await openWorkspace(o.dir??workspaceHome(),o.workspaceLease);
  try{return await startWorkspaceServer(workspace,o);}
  catch(error){workspace.close();throw error;}
}

async function startWorkspaceServer(workspace:Awaited<ReturnType<typeof openWorkspace>>,o:Options) {
  const {dir,work,daily}=workspace;
  const chatGpt = new ChatGptPlan(dir, o.chatGptProtection);
  const {cores,isLegacyStarter}=openInteractiveCores(workspace,o.root,o.modelVault,chatGpt);
  const runtimes=Object.values(cores);
  const historyRevision = {work:trackHistory(work.db), daily:trackHistory(daily.db)};
  const uiRevision = (core:Core, project:string) => [pluginRevision(cores[core].store,project),
    ...runtimes.map(runtime => runtime.store.kv('petRevision',''))].join('.');
  function petCatalog(key: string | null) {
    const sources = runtimes.flatMap(runtime => runtime.plugins.petSources());
    const choices = sources.map(({key,name}) => ({key,name}));
    const selected = key ? sources.find(item => item.key === key) : sources[0];
    const appearance = selected?.read();
    return {choices, selected: selected && appearance ? {
      key: selected.key, pet: appearance.pet, image: appearance.images?.pet,
    } : undefined};
  }
  const controllers=new Set<AbortController>();
  const requests=new Set<Promise<void>>();
  const openClaw=new OpenClaw();
  const reminders=new ReminderScheduler({work,daily},o.nativeReminders);
  const schedules=new ScheduledMessages(cores,chatGpt);
  let registering=false;
  let active=false;
  let closing:Promise<void>|undefined;
  let sourceDownload: Buffer | undefined;
  async function backgroundStatus(core:Core){
    const status=await o.nativeScheduler?.status();
    const enabled=cores[core].store.kv('backgroundSchedules',false);
    return {supported:status?.supported??false,enabled,needsUpdate:enabled&&(!status?.enabled||status.needsUpdate===true)};
  }
  async function connectionState(core:Core, discovered?:WslDistribution[]){
    const platform=detectIsolationPlatform();
    const windowsWork=core==='work'&&platform==='windows';
    const wslDistros=windowsWork?(discovered??await listWslDistributions()):[];
    const s=cores[core].store.settings();
    const wslDistro=s.wslDistro??'';
    const cloudConnections=Array.isArray(s.cloudConnections)?s.cloudConnections:[];
    const activeCloudId=s.activeCloudId && cloudConnections.some(c=>c.id===s.activeCloudId)
      ? s.activeCloudId : (cloudConnections[0]?.id ?? '');
    const connections:ConnectionsSnapshot={platform,wslDistro,wslDistros,cloudConnections,activeCloudId};
    return {settings:s,connections};
  }
  const server=http.createServer((req,res)=>{
    if(closing){res.destroy();return;}
    const request=handleRequest(req,res).finally(()=>requests.delete(request));
    requests.add(request);
  });
  async function handleRequest(req:http.IncomingMessage,res:http.ServerResponse) {
    try {
      const host=req.headers.host, port=(server.address() as {port:number}).port;
      if(![`127.0.0.1:${port}`,`localhost:${port}`].includes(host??'')) throw new Problem(403,'local_only');
      if(req.headers.origin && req.headers.origin!=='http://'+host) throw new Problem(403,'local_only');
      res.setHeader('X-Content-Type-Options','nosniff'); res.setHeader('X-Frame-Options','DENY');
      res.setHeader('Referrer-Policy','no-referrer');
      const url=new URL(req.url??'/', 'http://'+host);
      const route=url.pathname;
      const wasmWorker=route==='/ocr/worker.min.js'||route==='/pdf-assets/pdf.worker.min.mjs';
      res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'"+(wasmWorker?" 'wasm-unsafe-eval'":"")+
        "; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
      if(route==='/titlebar-widget.html'||route==='/component-widget.html'||route==='/plugin-view.html'){
        res.removeHeader('X-Frame-Options');
        res.setHeader('Content-Security-Policy',"sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'");
      }
      if(!route.startsWith('/api/')) {
        if(req.method!=='GET' && req.method!=='HEAD') throw new Problem(405,'method');
        if(o.sourceDownloads===false && ['/download','/nuvora-source.zip'].includes(route)) throw new Problem(404,'missing');
        if(route==='/download') {
          const bundled=path.join(publicDir,'nuvora-source.zip');
          const headers={'Content-Type':'application/zip','Content-Disposition':'attachment; filename="narrow-signal-code-'+version+'-complete.zip"'};
          if(req.method==='HEAD'){res.writeHead(200,headers);res.end();return;}
          const installed=fs.statSync(bundled,{throwIfNoEntry:false});
          if(installed?.isFile()) {
            res.writeHead(200,{...headers,'Content-Length':installed.size});
            await pipeline(fs.createReadStream(bundled),res);
          } else {
            sourceDownload??=sourceKit();
            res.writeHead(200,{...headers,'Content-Length':sourceDownload.length});
            res.end(sourceDownload);
          }
          return;
        }
        const asset=['/','/daily','/work','/index.html'].includes(route)?'/workbench.html':['/home','/about'].includes(route)?'/home.html':route;
        if(!/^\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_.-]+$/.test(asset)||asset.includes('..')) throw new Problem(404,'missing');
        const file=path.join(publicDir,asset);
        const info=fs.statSync(file,{throwIfNoEntry:false}), type=mime[path.extname(file)];
        if(!info?.isFile()||!type) throw new Problem(404,'missing');
        const hideSource=asset==='/home.html'&&o.sourceDownloads===false;
        const etag='W/"'+version+'-'+info.size.toString(16)+'-'+Math.trunc(info.mtimeMs).toString(16)+(hideSource?'-desktop':'')+'"';
        const headers={'Content-Type':type,ETag:etag,'Cache-Control':hashedAsset.test(asset)?'public, max-age=31536000, immutable':'no-cache'};
        const matches=req.headers['if-none-match']?.split(',').some(tag=>tag.trim()==='*'||tag.trim().replace(/^W\//,'')===etag.slice(2));
        if(matches){res.writeHead(304,headers);res.end();return;}
        if(hideSource){
          const html=fs.readFileSync(file,'utf8').replace('<html ', '<html data-source-downloads="off" ');
          res.writeHead(200,{...headers,'Content-Length':Buffer.byteLength(html)});
          res.end(req.method==='HEAD'?undefined:html);
          return;
        }
        res.writeHead(200,{...headers,'Content-Length':info.size});
        if(req.method==='HEAD') res.end();
        else await pipeline(fs.createReadStream(file),res);
        return;
      }
      if(req.headers['x-nuvora-client']!=='workspace') throw new Problem(403,'local_only');
      const core=req.headers['x-nuvora-core']??'work';
      if(core!=='daily'&&core!=='work') throw new Problem(400,'core_mode');
      const {store, plugins, keys, sync, turn, context, runs}=cores[core];
      const tokenFor=(p:Provider)=>providerKey(keys,p);
      function copiedModelKey(profiles:Provider[], provider:Provider, from:unknown) {
        if(from===undefined)return undefined;
        const source=profiles.find(profile=>profile.id===from);
        if(!source||source.id===provider.id||source.base!==provider.base||source.kind!==provider.kind||source.env!==provider.env)
          throw new Problem(400,'invalid_input');
        return keys.get(source.id);
      }
      const settingsView=(s=store.settings())=>{
        const saved=o.modelVault?.read(core);
        const accounts = s.providers.some(p=>p.kind==='chatgpt') ? (()=>{
          try { return chatGpt.view(Boolean(o.openExternal)).accounts; } catch { return []; }
        })() : [];
        return {...s,providers:s.providers.map(p=>{
          if (p.kind==='chatgpt') {
            const account=accounts.find(item=>item.id===p.planAccount);
            return {...p,hasKey:account?.sharing===true,planLabel:account?.label};
          }
          // Group only profiles that can use the same connection. Matching a
          // URL alone would mix accounts. Never send credentials to the UI.
          const source=s.providers.find(other=>other.kind===p.kind && other.base===p.base &&
            other.env===p.env && other.name===p.name && keys.get(other.id)===keys.get(p.id));
          return {...p,hasKey:Boolean(tokenFor(p)),rememberedKey:saved?.get(p.id)?.base===p.base,
            ...(source && source.id!==p.id ? {modelSourceId:source.id} : {})};
        })};
      };
      function projectOverview(project: Project): Overview {
        const root=core==='work'?project.root:undefined;
        const data=root?scan(root):{files:[],branch:'',truncated:false};
        const installed=plugins.list(project.id);
        return {...data,plugins:installed,themePlugin:plugins.activeTheme(project.id,installed),
          componentPlugins:plugins.activeComponents(project.id,installed), runtimePlugins:runtimeBindings(store,project.id,installed), skills:listSkills(store,project.id,installed,root)};
      }
      async function draft(system:string,text:string) {
        const settings=store.settings(), provider=settings.providers.find(p=>p.id===settings.active)!;
        const ac=new AbortController(), timer=setTimeout(()=>ac.abort(),120_000);
        timer.unref();
        controllers.add(ac);
        res.once('close',()=>{if(!res.writableEnded)ac.abort();});
        try {return await withProvider(provider,keys,chatGpt,ac.signal,(key,signal)=>generateText(provider,key,system,text,signal,project ? modelAdapter(store, project.id) : undefined));}
        finally {clearTimeout(timer);controllers.delete(ac);}
      }
      const method=req.method;
      if (route === '/api/chatgpt-plan') {
        const desktop=Boolean(o.openExternal);
        if (method==='GET') return json(res,chatGpt.view(desktop));
        if (method!=='POST') throw new Problem(405,'method');
        if (!active) throw new Problem(503,'workspace_starting');
        const body=await readBody(req,2048,'invalid_input');
        if (body.action==='usage') {
          await o.openExternal?.(chatGptUsageUrl);
          return json(res,{url:chatGptUsageUrl});
        }
        if (body.action==='login' || body.action==='open') {
          const url=body.action==='open' ? chatGpt.loginUrl() : await chatGpt.start(
            body.account===undefined ? undefined : nonempty(body.account,36), body.consent===true);
          if (!url) throw new Problem(409,'chatgpt_expired');
          if (o.openExternal) {
            try { await o.openExternal(url); }
            catch { chatGpt.cancel('chatgpt_browser'); throw new Problem(502,'chatgpt_browser'); }
          }
          return json(res,{...(desktop?{}:{url}),plan:chatGpt.view(desktop)});
        }
        if (body.action==='cancel') {
          chatGpt.cancel();
          return json(res,chatGpt.view(desktop));
        }
        const account=nonempty(body.account,36);
        if (body.action==='models') return json(res,{models:await chatGpt.models(account,AbortSignal.timeout(15_000))});
        if (body.action==='resume') {
          await chatGpt.resume(account);
          return json(res,chatGpt.view(desktop));
        }
        if (body.action==='signout') {
          const result=await chatGpt.signOut(account);
          return json(res,{...result,plan:chatGpt.view(desktop)});
        }
        throw new Problem(400,'invalid_input');
      }
      if (route === '/api/web-search') {
        if (method === 'GET') return json(res,plugins.search.view());
        if (method !== 'POST') throw new Problem(405,'method');
        if (!active) throw new Problem(503,'workspace_starting');
        return json(res,plugins.search.save(await readBody(req,4096)));
      }
      if(method==='POST'&&route==='/api/desktop/shortcuts') {
        if(!o.desktopShortcuts)throw new Problem(404,'missing');
        return json(res,o.desktopShortcuts.change(await readBody(req,4096)));
      }
      const projectId=req.headers['x-nuvora-project'];
      const currentProject=typeof projectId==='string'&&projectId?store.project(projectId):cores[core].project;
      if(method==='GET'&&(route==='/api/bootstrap'||route==='/api/workspace')) {
        const includeWorkspace=route==='/api/workspace';
        const {connections,settings}=await connectionState(core, includeWorkspace?[]:undefined);
        const selected=store.kv('selectedProject','');
        const allProjects=store.db.prepare('SELECT * FROM projects ORDER BY rowid DESC').all() as unknown as Project[];
        const projects=allProjects.filter(item=>core!=='work'||!isLegacyStarter(item.root)||isLegacyStarter(selected));
        // Restoring an existing tab is read-only. Never open a new folder or
        // change the launch default on behalf of another window.
        let project=currentProject;
        const resume=includeWorkspace && core==='work' && !projectId && currentProject && url.searchParams.get('resumeProject');
        if(resume && resume!==currentProject?.id) {
          const prior=projects.find(item=>item.id===resume);
          if(prior)try {
            if(fs.statSync(prior.root).isDirectory() && fs.realpathSync.native(prior.root)===prior.root)project=prior;
          }catch { /* A moved or offline folder cannot be resumed. */ }
        }
        const sessions=project?store.sessions(project.id):[];
        const usage=project?store.usage(project.id):{input:0,output:0,cost:0,turns:0,measured:0,outputMeasured:0,priced:0};
        const allUsage=includeWorkspace||url.searchParams.get('usage')==='core'
          ? (allProjects.length===1&&allProjects[0].id===project?.id?usage:store.usage()) : undefined;
        const boot: WorkspaceBoot={core,project,projects,sessions,settings:settingsView(settings),
          pluginRevision:project ? uiRevision(core, project.id) : undefined,
          historyRevision:project ? historyRevision[core](project.id) : undefined,
          usage,coreUsage:allUsage,
          nativePicker:core==='work'&&Boolean(o.pickDirectory),webSearchAvailable:!!plugins.searchRoute(project?.id), webSearch:plugins.search.view(),
          nativeTerminal:core==='work'&&Boolean(o.openTerminal),modelKeyStorage:o.modelVault?.supported()??false,
          connections,
          ...(core==='work' ? { restrictedCommands:projectSandbox(store, project) } : {}),
          desktopShortcuts:o.desktopShortcuts?.read(),syncRevision:sync.live.revision,version,...(core==='work'&&project?{editRecovery:editRecoveryConflicts(store,project.id)}:{})};
        if(!includeWorkspace) return json(res,boot);
        if (url.searchParams.get('overview') !== '0') boot.pets = petCatalog(url.searchParams.get('pet'));
        const snapshot: WorkspaceSnapshot={boot};
        if(project) {
          const preferred=url.searchParams.get('session');
          const session=sessions.find(item=>item.id===preferred)??sessions[0];
          if(!session)throw new Problem(404,'session_missing');
          snapshot.view=store.view(project.id,session.id);
          if(url.searchParams.get('overview')!=='0') snapshot.overview=projectOverview(project);
        }
        return json(res,snapshot);
      }
      const project=currentProject;
      if(method==='POST'&&route==='/api/project') {
        if(core!=='work')throw new Problem(400,'core_mode');
        if(!active)throw new Problem(503,'workspace_starting');
        const b=await readBody(req);
        const selected=b.pick&&o.pickDirectory?await o.pickDirectory():nonempty(b.root,4096);
        if(!selected)return json(res,{project:null});
        if(!path.isAbsolute(selected))throw new Problem(400,'project_missing');
        return json(res,{project:cores.work.selectProject(selected)});
      }
      if(method==='GET') {
        if(route==='/api/desktop/startup')return json(res,o.nativeStartup?.status()??{supported:false,enabled:false});
        if(route==='/api/desktop/scheduler')return json(res,await backgroundStatus(core));
        if(route==='/api/desktop/update')return json(res,o.updater?.status()??null);
        if(route==='/api/connections')return json(res,(await connectionState(core)).connections);
        if(route==='/api/sandbox/status') {
          if(core!=='work')throw new Problem(400,'core_mode');
          return json(res,await projectSandbox(store, project, true));
        }
        if(route==='/api/permissions') {
          const requestedSession=url.searchParams.get('session');
          const session=project&&requestedSession ? store.getSession(project.id,nonempty(requestedSession,80)).id : undefined;
          const backend=core==='work'?await projectSandbox(store, project, true):undefined;
          if(res.destroyed)return;
          return json(res,plugins.permissions.snapshot(project,session,Boolean(o.openTerminal),backend));
        }
      }
      if(method==='POST'&&route==='/api/connections/wsl/start') {
        if(!active)throw new Problem(503,'workspace_starting');
        if(core!=='work')throw new Problem(400,'core_mode');
        const b=await readBody(req);
        const requested=b.distro===undefined?store.settings().wslDistro:str(b.distro,128);
        const started=await startWslDistribution(requested||undefined);
        return json(res,{...started,connections:(await connectionState(core,started.distros)).connections});
      }
      if(method==='POST' && ['/api/settings','/api/models'].includes(route)) {
        if(!active)throw new Problem(503,'workspace_starting');
        const b=await readBody(req);
      if(route==='/api/settings') {
        const settings=store.settings();
        let vaultUpdate: VaultUpdate | undefined;
        let keyUpdate: {id: string; value?: string} | undefined;
        if(b.sandboxMode!==undefined) {
          if(core!=='work'||!sandboxModes.includes(b.sandboxMode))throw new Problem(400,'invalid_input');
          settings.sandboxMode=b.sandboxMode;
        }
        if(b.wslDistro!==undefined) {
          if(core!=='work'||process.platform!=='win32')throw new Problem(400,'invalid_input');
          const distro=str(b.wslDistro,128).trim();
          if(distro.startsWith('-')||/[\u0000-\u001f]/.test(distro))throw new Problem(400,'invalid_input');
          settings.wslDistro=distro;
        }
        if(b.cloudConnections!==undefined) {
          if(!Array.isArray(b.cloudConnections)||b.cloudConnections.length>20)throw new Problem(400,'invalid_input');
          settings.cloudConnections=b.cloudConnections.map((item:Record<string,unknown>)=>{
            if(!item||typeof item!=='object'||Array.isArray(item))throw new Problem(400,'invalid_input');
            const id=nonempty(item.id,64), name=nonempty(item.name,80), endpoint=nonempty(item.endpoint,512);
            const kind=item.kind!==undefined&&['api','ssh','sync','custom'].includes(String(item.kind))?String(item.kind) as CloudConnection['kind']:'custom';
            const note=item.note!==undefined?str(item.note,240):undefined;
            return {id,name,endpoint,kind,...(note?{note}:{})};
          });
          if(new Set(settings.cloudConnections.map(item=>item.id)).size!==settings.cloudConnections.length)
            throw new Problem(400,'invalid_input');
        }
        if(b.activeCloudId!==undefined||b.cloudConnections!==undefined) {
          const id=b.activeCloudId===undefined?settings.activeCloudId:str(b.activeCloudId,64).trim();
          const profiles=settings.cloudConnections??[];
          settings.activeCloudId=profiles.find(item=>item.id===id)?.id??profiles[0]?.id??'';
        }
        if(b.provider) {
          const p=normalizeProvider(b.provider),i=settings.providers.findIndex(v=>v.id===p.id);
          if(p.id==='openclaw') throw new Problem(400,'core_mode');
          if (p.kind==='chatgpt' && (b.key!==undefined || b.copyKeyFrom!==undefined || b.rememberKey===true ||
              !chatGpt.view(Boolean(o.openExternal)).accounts.some(account=>account.id===p.planAccount && account.sharing)))
            throw new Problem(403,'chatgpt_scope');
          if(i===-1&&settings.providers.length>=providerLimit) throw new Problem(400,'invalid_input');
          if(i>=0&&b.copyKeyFrom!==undefined) throw new Problem(400,'invalid_input');
          const newKey=b.key===undefined?copiedModelKey(settings.providers,p,b.copyKeyFrom):str(b.key,6000);
          const previous=settings.providers[i];
          const changed=previous&&(previous.base!==p.base||previous.kind!==p.kind);
          if(b.rememberKey!==undefined&&typeof b.rememberKey!=='boolean')throw new Problem(400,'invalid_input');
          if(b.rememberKey===true){
            const value=newKey??(!changed?keys.get(p.id):undefined);
            if(!value||!o.modelVault?.supported())throw new Problem(409,'key_storage');
            vaultUpdate={vault:o.modelVault,core,id:p.id,entry:{base:p.base,key:value}};
          }else if((b.rememberKey===false||changed||newKey!==undefined)&&o.modelVault?.read(core).has(p.id)){
            vaultUpdate={vault:o.modelVault,core,id:p.id};
          }
          if(i<0) settings.providers.push(p);
          else {
            if(p.contextLimit===undefined&&previous.contextLimit!==undefined)p.contextLimit=previous.contextLimit;
            settings.providers[i]=p;
          }
          if(changed||newKey!==undefined) keyUpdate={id:p.id,value:newKey};
        }
        if(b.active!==undefined) { if(!settings.providers.some(p=>p.id===b.active)) throw new Problem(400,'invalid_input');settings.active=b.active; }
        if(b.trim!==undefined) settings.trim=b.trim===true;
        if(b.approval!==undefined) {if(!approvalModes.includes(b.approval)) throw new Problem(400,'invalid_input');settings.approval=b.approval;}
        saveWithVault(store,()=>store.put('settings',settings),vaultUpdate);
        if(keyUpdate) {
          if(keyUpdate.value) keys.set(keyUpdate.id,keyUpdate.value);
          else keys.delete(keyUpdate.id);
        }
        return json(res,settingsView());
      }
      if(route==='/api/models') {
        const p=normalizeProvider(b.provider);
        if(p.id==='openclaw') throw new Problem(400,'core_mode');
        if(p.kind==='chatgpt') throw new Problem(400,'chatgpt_capability');
        const profiles=store.settings().providers;
        const saved=profiles.find(v=>v.id===p.id&&v.base===p.base);
        const key=b.key?str(b.key,6000):(copiedModelKey(profiles,p,b.copyKeyFrom)
          ??(saved?tokenFor(p):p.env?process.env[p.env]??'':''));
        return json(res,await modelCatalog(p,key,project ? modelAdapter(store, project.id) : undefined));
      }
      }
      if(method==='POST' && (route==='/api/provider/account'||
          route==='/api/desktop/startup'||
          route==='/api/desktop/update'||
          route==='/api/desktop/scheduler'||
          route.startsWith('/api/sync/'))) {
        if(!active)throw new Problem(503,'workspace_starting');
        const b=await readBody(req,route==='/api/provider/account'?16_384:undefined);
        if(route==='/api/provider/account') {
          const report=await providerAccount(b);
          if(report.range){
            const from=Date.parse(report.range.from+'T00:00:00Z'),to=Date.parse(report.range.to+'T00:00:00Z')+86_400_000;
            const {cost,priced,turns}=usageReport(store,project?.id??'',new URLSearchParams({
              scope:'core',timezone:'UTC',from:String(from),to:String(to),
            })).totals;
            report.localEstimate={cost,priced,turns};
          }
          return json(res,report);
        }
        if(route==='/api/desktop/startup') {
          if(typeof b.enabled!=='boolean')throw new Problem(400,'invalid_input');
          if(!o.nativeStartup)throw new Problem(409,'startup_unavailable');
          try {
            const status=o.nativeStartup.setEnabled(b.enabled);
            if(status.enabled!==b.enabled)throw new Problem(409,'startup_update');
            return json(res,status);
          }catch {throw new Problem(409,'startup_update');}
        }
        if(route==='/api/desktop/update'){
          if(!o.updater)throw new Problem(409,'update_configuration');
          if((b.action==='restart'||b.action==='rollback')&&(controllers.size||runtimes.some(runtime=>runtime.runs.size)))throw new Problem(409,'update_busy');
          return json(res,await o.updater.action(b.action,run=>res.once('finish',run)),b.action==='restart'||b.action==='rollback'?202:200);
        }
        if(route==='/api/desktop/scheduler'){
          if(typeof b.enabled!=='boolean')throw new Problem(400,'invalid_input');
          if(!o.nativeScheduler||registering)throw new Problem(409,'scheduler_registration');
          registering=true;
          try {
            const other=cores[core==='work'?'daily':'work'].store.kv('backgroundSchedules',false);
            const needed=b.enabled||other;
            const status=await o.nativeScheduler.status();
            if(!status.supported||needed!==status.enabled||status.needsUpdate&&needed){
              await o.nativeScheduler.setEnabled(needed);
            }
            store.put('backgroundSchedules',b.enabled);
            return json(res,await backgroundStatus(core));
          }catch{throw new Problem(409,'scheduler_registration');}
          finally{registering=false;}
        }
        if(route.startsWith('/api/sync/')) return json(res,await sync.action(route.slice(10),b,project));
      }
      if(!project)throw new Problem(409,'project_required');
      if(method==='GET') {
        if(route==='/api/reminders')return json(res,reminders.list(core,project.id));
        if(route==='/api/reminder/desktop')return json(res,reminders.status(core));
        if(route==='/api/sync/activity'){
          const id=url.searchParams.get('session');
          const session=id?store.getSession(project.id,id):undefined;
          return json(res,{revision:sync.live.revision,pluginRevision:uiRevision(core,project.id),
            historyRevision:historyRevision[core](project.id),
            sessionUpdated:session?.updated,status:session?sync.live.state(session.id):undefined});
        }
        if(route==='/api/schedules')return json(res,schedules.list(core,project.id));
        if(route==='/api/schedule/runs')return json(res,schedules.runs(core,project.id,nonempty(url.searchParams.get('id'),80)));
        if(route==='/api/openclaw/gateway') return json(res,plugins.gateway.view(project.id));
        if(route==='/api/mcp') return json(res,{servers:plugins.mcp.list(project.id)});
        if(route==='/api/plugin/catalog') return json(res,await cores[core].catalog.browse(project.id));
        if(route==='/api/plugin/folders') return json(res,pluginFolders(dir,core==='work'?project.root:undefined,core));
        if(route==='/api/overview') return json(res,projectOverview(project));
        if(route==='/api/file'&&core==='work') {
          const file=url.searchParams.get('path')??'';
          if(url.searchParams.get('preview')!=='1')return json(res,{text:readSource(project.root,file)});
          let text:string;
          try { text=readSource(project.root,file)!; }
          catch(error) {
            if(!(error instanceof Problem) || error.code!=='file_large')throw error;
            text=readInspection(project.root,file);
          }
          const bytes=Buffer.byteLength(text);
          return json(res,{text,bytes,version:digest(text),canAttach:bytes<=FILE_LIMIT});
        }
        if(route==='/api/session') return json(res,store.view(project.id,url.searchParams.get('id')??''));
        if(route==='/api/session/removal')return json(res,removalPreview(store,project.id,nonempty(url.searchParams.get('id'),80)));
        if(route==='/api/session/archive') {
          const format=url.searchParams.get('format');
          if(format!=='json'&&format!=='md')throw new Problem(400,'invalid_input');
          const id=nonempty(url.searchParams.get('id'),80);
          const data=exportSession(store,project,core,id,format);
          res.writeHead(200,{'Content-Type':format==='json'?'application/json; charset=utf-8':'text/markdown; charset=utf-8',
            'Content-Disposition':'attachment; filename="nuvora-session.'+format+'"','Cache-Control':'no-store'});
          res.end(data);return;
        }
        if(route==='/api/usage/report') return json(res,usageReport(store,project.id,url.searchParams));
        if(route==='/api/history/search') {
          const query=requiredText(url.searchParams.get('q'),100);
          const scope=url.searchParams.get('scope');
          if(scope!==null&&scope!=='attachments')throw new Problem(400,'invalid_input');
          const session=url.searchParams.has('session')?store.getSession(project.id,nonempty(url.searchParams.get('session'),80)).id:undefined;
          return json(res,searchHistory(store.db,project.id,query,scope==='attachments',session,url.searchParams.get('cursor')??undefined));
        }
        if(route==='/api/history/attachment') {
          const session=store.getSession(project.id,nonempty(url.searchParams.get('session'),80));
          const part=url.searchParams.get('part');
          if(!part||!/^(0|[1-9]\d?)$/.test(part))throw new Problem(400,'invalid_input');
          return json(res,store.attachment(session.id,nonempty(url.searchParams.get('message'),80),Number(part)));
        }
        throw new Problem(404,'missing');
      }
      if(method!=='POST') throw new Problem(405,'method');
      if(!active)throw new Problem(503,'workspace_starting');
      if(route==='/api/session/import') {
        return json(res,importSession(store,project.id,core,await readBody(req,sessionArchiveLimit,'session_archive_large')));
      }
      if(route==='/api/document'||route==='/api/document/render-word') {
        const ac=new AbortController();
        res.once('close',()=>{if(!res.writableEnded)ac.abort();});
        controllers.add(ac);
        try {
          const bytes=await readBytes(req,documentLimit,'document_large');
          if(route.endsWith('/render-word')){
            const pdf=await renderWord(bytes,ac.signal);
            res.writeHead(200,{'Content-Type':'application/pdf','Cache-Control':'no-store','Content-Length':pdf.length});
            res.end(pdf);return;
          }
          return json(res,await extractDocument(url.searchParams.get('kind'),bytes,ac.signal,url.searchParams.get('allowScan')==='1'));
        } finally {controllers.delete(ac);}
      }
      const b=await readBody(req,route==='/api/plugin/catalog'?16_384:undefined);
      if(route==='/api/edit/recover'){
        if(core!=='work')throw new Problem(400,'core_mode');
        ensureEditRecovery(store,project.id);
        return json(res,{ok:true});
      }
      if(route==='/api/project/terminal') {
        if(core!=='work')throw new Problem(400,'core_mode');
        if(!o.openTerminal)throw new Problem(409,'terminal_unavailable');
        await o.openTerminal(project.root);
        return json(res,{ok:true});
      }
      if(route==='/api/reminder')return json(res,reminders.action(core,project.id,b));
      if(route==='/api/reminder/desktop') {
        if(typeof b.enabled!=='boolean')throw new Problem(400,'invalid_input');
        return json(res,reminders.configure(core,b.enabled));
      }
      if(route==='/api/schedule') {
        if(b.action==='add')return json(res,schedules.add(core,project.id,b));
        if(['retry','remove','edit','pause','resume','run'].includes(b.action))return json(res,schedules.change(core,project.id,nonempty(b.id,80),b));
        throw new Problem(400,'invalid_input');
      }
      if(route==='/api/session/new') return json(res,{id:store.session(project.id,str(b.title??'',120))});
      if(route==='/api/session/companion') {
        // Compatibility with older clients. Never create a separate pet session.
        const main = store.sessions(project.id).find(session => session.main);
        if (!main) throw new Problem(404,'session_missing');
        return json(res,{id:main.id});
      }
      if(route==='/api/skill') {
        if(b.action==='create')return json(res,{id:store.saveSkillDraft(project.id,b.name,b.body)});
        store.importSkill(project.id,nonempty(b.name,180),str(b.body,32768));
        return json(res,{ok:true});
      }
      if(route==='/api/skill/draft') {
        const brief=nonempty(b.brief,4000), language=str(b.locale??'',12);
        const reply=await draft(skillInstructions+'\nInterface locale: '+JSON.stringify(language),brief);
        return json(res,parseSkillDraft(reply.text));
      }
      if(route==='/api/plugin/catalog') {
        const catalog=cores[core].catalog;
        if(b.action==='source-add')return json(res,catalog.add(project.id,b));
        if(b.action==='source-remove')return json(res,catalog.remove(project.id,b.source));
        if(b.action==='review')return json(res,await catalog.review(project.id,b));
        if(b.action==='confirm')return json(res,catalog.confirm(project.id,b.ticket));
        throw new Problem(400,'invalid_input');
      }
      if(route==='/api/plugin/runtime') {
        chooseRuntime(store,project.id,b.selections,()=>plugins.list(project.id),core,b.expectedRevisions);
        return json(res,{ok:true});
      }
      if(route==='/api/plugin') {
        if(b.action==='save'||b.action==='preview') {
          const data=await validatedManifest(str(b.source,pluginManifestLimit,'plugin_manifest'));
          if(!pluginFitsCore(data.modes,data.tools.some(tool=>tool.files==='selected'),core,pluginUsesNode(data.tools))) throw new Problem(400,'core_mode');
          if(b.action==='preview') return json(res,{manifest:data});
          plugins.save(project.id,data,str(b.id??'',48),str(b.revision??'',64),undefined,b.applyCustomization===true);
        } else if(b.action==='theme') {
          plugins.chooseTheme(project.id,str(b.id??'',48),str(b.revision??'',64));
        } else if(b.action==='components-apply'||b.action==='components-reset') {
          plugins.chooseComponents(project.id,nonempty(b.id,48),nonempty(b.revision,64),b.action==='components-apply');
        } else {
          if(b.action!=='enable'&&b.action!=='disable'&&b.action!=='remove') throw new Problem(400,'invalid_input');
          plugins.change(project.id,nonempty(b.id,48),nonempty(b.revision,64),b.action);
        }
        return json(res,{ok:true});
      }
      if(route==='/api/plugin/draft') {
        const brief=nonempty(b.brief,4000);
        const existing=b.source?manifest(str(b.source,pluginManifestLimit,'plugin_manifest')):null;
        const language=str(b.locale??'',12);
        const system=draftInstructions+'\nInterface locale: '+JSON.stringify(language);
        const supported=core==='daily'?'chat':'plan or build';
        const text='Choose modes supported by this core ('+supported+').'+(core==='daily'?' Tools must use files:"none" and the quickjs runtime.':'')+'\n'+brief+
          (existing?'\n\nManifest to revise:\n'+JSON.stringify({...existing,modes:existing.modes.filter(mode=>core==='daily'?mode==='chat':mode!=='chat')}):'');
        const reply=await draft(system,text);
        const data=await draftManifest(reply.text);
        if(existing&&existing.id!==data.id) throw new Problem(400,'plugin_manifest','Plugin ID changed.');
        if(data.modes.some(mode=>core==='daily'?mode!=='chat':mode==='chat')||
           (core==='daily'&&(data.tools.some(tool=>tool.files==='selected')||pluginUsesNode(data.tools)))) throw new Problem(400,'core_mode');
        return json(res,{manifest:data});
      }
      if(route==='/api/openclaw/gateway') return json(res,plugins.gateway.save(project.id,b.base,b.key));
      if(route==='/api/mcp') {
        const id=nonempty(b.id??b.config?.id,48,'mcp_config');
        if(b.action==='save') return json(res,{servers:await plugins.mcp.save(project.id,b.config,b.revision,b.token)});
        const config=plugins.mcp.get(project.id,id);
        if(!config || config.revision!==b.revision) throw new Problem(409,'mcp_changed');
        if(b.action==='remove') {
          await plugins.mcp.remove(project.id,id,config.revision);
          return json(res,{ok:true});
        }
        if(b.action==='disconnect') {
          await plugins.mcp.disconnect(project.id,id);
          return json(res,{ok:true});
        }
        const controller=new AbortController();
        req.once('close',()=>{if(!req.complete)controller.abort();});
        res.once('close',()=>{if(!res.writableEnded)controller.abort();});
        controllers.add(controller);
        try {
          if(b.action==='connect') return json(res,{tools:await plugins.mcp.discover(project.id,id,controller.signal)});
          if(b.action==='catalog'||b.action==='preview') return json(res,await plugins.mcp.context(project.id,config,
            {action:b.action,key:b.key,values:b.values},controller.signal));
          if(b.action==='install') {
            if(!Array.isArray(b.tools) || b.tools.some((name:unknown)=>typeof name!=='string')) throw new Problem(400,'mcp_tools');
            const tools=await plugins.mcp.discover(project.id,id,controller.signal);
            if(plugins.mcp.get(project.id,id)?.revision!==config.revision) throw new Problem(409,'mcp_changed');
            if(!b.fingerprints || b.tools.some((name:string)=>tools.find(tool=>tool.name===name)?.fingerprint!==b.fingerprints[name])) {
              throw new Problem(409,'mcp_changed');
            }
            const data=await validatedManifest(plugins.mcp.manifest(config,tools,b.tools,core==='daily'));
            const current=plugins.get(project.id,data.id);
            if(current && b.pluginRevision!==current.revision) throw new Problem(409,'plugin_changed');
            plugins.save(project.id,data,current?data.id:'',current?.revision??'');
            return json(res,{id:data.id});
          }
          throw new Problem(400,'invalid_input');
        } finally { controllers.delete(controller); }
      }
      if(route==='/api/openclaw/plugins') return json(res,await openClaw.action(b.action,b.value));
      if(route==='/api/permissions/rule') {
        return json(res,plugins.permissions.upsertRule({
          project: b.project === '*' ? '*' : project.id,
          plugin: nonempty(b.plugin,120),
          tool: typeof b.tool==='string' ? b.tool : '*',
          target: typeof b.target==='string' ? b.target : '*',
          decision: b.decision,
          source: 'user',
        }));
      }
      if(route==='/api/permissions/rule/delete') {
        return json(res,{removed:plugins.permissions.deleteRule(nonempty(b.id,64),project.id)});
      }
      if(route==='/api/permissions/grant/revoke') {
        return json(res,{revoked:plugins.permissions.revokeGrant(nonempty(b.id,64),project.id)});
      }
      if(route==='/api/permissions/policy/review') {
        if(core!=='work'||typeof b.accept!=='boolean') throw new Problem(400,'invalid_input');
        return json(res,plugins.permissions.reviewProjectPolicy(project,b.accept,nonempty(b.hash,64)));
      }
      const session=store.getSession(project.id,nonempty(b.session,80));
      if (route === '/api/web-search/open') {
        if (!o.openExternal) throw new Problem(400,'invalid_input');
        await o.openExternal(plugins.search.sourceUrl(session.id,nonempty(b.id,80),b.index));
        return json(res,{ok:true});
      }
      if (core==='work' && route==='/api/git') {
        const controller=new AbortController();
        controllers.add(controller);
        try { return json(res,await gitAction(store,runs,project,session.id,b,controller.signal)); }
        finally { controllers.delete(controller); }
      }
      if (core==='work' && gitBusy(project.id)) throw new Problem(409,'git_busy');
      if (core==='work' && route==='/api/agent/hooks') return json(res,hookHistory(store,project.id,session.id,b.includeBuiltIn===true));
      if (core==='work' && route==='/api/agent/investigate') {
        const settings=store.settings(),provider=settings.providers.find(p=>p.id===settings.active)!;
        const adapter=modelAdapter(store,project.id);
        return json(res,await investigationAction({store,project,session:session.id,runs,provider,recordUsage:sync.usageRecorder(),
          reply:(system,prompt,signal)=>withProvider(provider,keys,chatGpt,signal,(key,signal)=>
            generateText(provider,key,system,prompt,signal,adapter))},b));
      }
      if (core==='work' && route==='/api/agent/control') {
        return json(res,b.action==='status' ? controls(store,session.id) : changeControls(store,runs,session.id,b));
      }
      if (core==='work' && route==='/api/command/log') {
        if (b.mode!=='plan' && b.mode!=='build') throw new Problem(400,'invalid_input');
        return json(res,resultPage(store,session.id,b.mode,nonempty(b.id,64),b.stream,b.cursor??'0:0'));
      }
      if (core==='work' && route==='/api/command/jobs') {
        if (b.wait!==undefined) await runs.wait(session.id,nonempty(b.wait,64));
        return json(res,commandJobs(store,session.id));
      }
      if(route==='/api/plugin/call/stop') {
        return json(res,{stopping:runs.stopTool(session.id,nonempty(b.id,64))});
      }
      if(runs.has(session.id)) throw new Problem(409,'session_busy');
      if (route==='/api/session/fork')
        return json(res,store.fork(project.id,session.id,nonempty(b.message,80),nonempty(b.title??'Fork',120)));
      if(route==='/api/prompt'||route==='/api/prompt/context') {
        const settings=store.settings(),provider=settings.providers.find(p=>p.id===settings.active)!;
        const duplicate=typeof b.id==='string' && store.db.prepare('SELECT id FROM messages WHERE id=? AND session=?').get(b.id,session.id);
        const resumed=core==='work' && b.resumeMessage!==undefined && !duplicate ? resumeStep(store,session.id,project.root,b as Prompt) : undefined;
        const raw=resumed?.raw??b as Prompt;
        if (!resumed && raw.workChecks === undefined) raw.workChecks = core === 'work';
        if (!resumed && raw.webSearch === undefined) raw.webSearch = !!plugins.searchRoute(project.id);
        const request={store,plugins,project,session,raw,settings,provider,resumed};
        const checkSandbox=()=>core==='work'&&raw.mode==='build'&&raw.restrictedCommands===true
          ?projectSandbox(store, project, true):undefined;
        if(route.endsWith('/context')){
          const sandbox=await checkSandbox();
          return json(res,await context({...request,sandbox}));
        }
        const recordUsage=sync.usageRecorder();
        const {controller:ac,release}=runs.start(session.id);
        // Long reasoning turns may take minutes before the first text.
        // Active responses get a fresh idle deadline with every frame.
        const timer = setTimeout(() => ac.abort(new Problem(504, 'provider_timeout')), 480_000);
        timer.unref();
        res.on('close',()=>{if(!res.writableEnded) ac.abort();});
        const send=(event:string,data:unknown)=>{
          if (res.destroyed || (event === 'start' && res.headersSent)) return;
          timer.refresh();
          if(!res.headersSent) res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8','Cache-Control':'no-store','X-Accel-Buffering':'no'});
          res.write(JSON.stringify({event,data})+'\n');
        };
        try {
          const sandbox=await checkSandbox();
          if(!ac.signal.aborted)await withProvider(provider,keys,chatGpt,ac.signal,(key,signal)=>
            turn({...request,sandbox,key,send,signal,recordUsage}));
          res.end();
        } catch (error) {
          const reason = ac.signal.reason instanceof Problem ? ac.signal.reason : error;
          if (!res.headersSent) throw reason;
          send('error',failure(reason));
          res.end();
        }
        finally {clearTimeout(timer);release();}
        return;
      }
      if(route==='/api/plugin/call') {
        const mapped = b.action==='approve'?'once':b.action==='reject'?'deny':b.action;
        if(mapped!=='once'&&mapped!=='session'&&mapped!=='always'&&mapped!=='deny') throw new Problem(400,'invalid_input');
        const id=nonempty(b.id,64);
        if (b.background!==undefined && b.background!==false) {
          if (core!=='work' || b.background!==true || mapped!=='once' ||
            !store.db.prepare("SELECT 1 FROM plugin_calls WHERE id=? AND session=? AND status='pending' AND plugin=?").get(id,session.id,workCommands.manifest.id))
            throw new Problem(400,'command_approval_required');
          const {controller,release}=runs.start(session.id,id);
          try {
            store.db.prepare('INSERT INTO command_jobs(request,started) VALUES(?,?)').run(id,Date.now());
          } catch(error) { release(); throw error; }
          // Detached only from the HTTP response. The normal per-session
          // writer, shutdown cancellation, approval and edit review still apply.
          void plugins.decide(project,session.id,id,'once',{signal:controller.signal})
            .catch(()=>store.db.prepare("UPDATE plugin_calls SET status='failed',error='plugin_execution' WHERE id=? AND status IN ('pending','running')").run(id))
            .finally(()=>{
              try { store.db.prepare('UPDATE command_jobs SET finished=? WHERE request=?').run(Date.now(),id); }
              finally { release(); }
            }).catch(()=>{ /* database shutdown */ });
          return json(res,{id,background:true});
        }
        const {controller:ac,release}=runs.start(session.id,id);
        res.once('close',()=>{if(!res.writableEnded)ac.abort();});
        try {
          const call=await plugins.decide(project,session.id,id,mapped,{signal:ac.signal});
          if(!res.destroyed)return json(res,call);
        } finally { release(); }
        return;
      }
      if(route==='/api/session/clear'||route==='/api/session/delete') {
        if(store.db.prepare("SELECT 1 FROM investigations WHERE session=? AND status='running'").get(session.id))
          throw new Problem(409,'session_busy');
        if(core==='work')ensureEditRecovery(store,project.id);
        store.tx(()=>{
          if(b.expectedRevision!==undefined && b.expectedRevision!==removalPreview(store,project.id,session.id).revision)
            throw new Problem(409,'session_contents_changed');
          if(route.endsWith('/clear')) {
            sync.live.detach(session.id,true);
            for(const table of ['messages','tasks','plans','edits','agent_inputs','agent_runs','session_forks','investigations','hook_events']) store.db.prepare('DELETE FROM '+table+' WHERE session=?').run(session.id);
            store.db.prepare('UPDATE sessions SET task_current=NULL,updated=MAX(updated+1,?) WHERE id=?').run(Date.now(),session.id);
          }
          else {
            store.db.prepare('DELETE FROM sessions WHERE id=?').run(session.id);
            // Every project keeps one main conversation; deleting it starts a fresh one.
            if(session.main) store.session(project.id,'',true);
          }
        });return json(res,{ok:true});
      }
      if(route==='/api/session/metadata') {
        if(b.action==='rename') {
          const title=requiredText(b.title,120);
          const expected=b.expectedTitle===undefined?session.title:storedText(b.expectedTitle,150);
          const row=store.db.prepare('UPDATE sessions SET title=? WHERE id=? AND (title=? OR title=?)')
            .run(title,session.id,expected,title);
          if(!row.changes)throw new Problem(409,'session_title_changed');
        } else if(b.action==='pin'&&typeof b.pinned==='boolean'&&!session.main) {
          store.db.prepare('UPDATE sessions SET pinned=? WHERE id=?').run(Number(b.pinned),session.id);
        } else throw new Problem(400,'invalid_input');
        return json(res,{ok:true});
      }
      if(route==='/api/task') {
        if(core!=='work') throw new Problem(400,'core_mode');
        return json(res,changeTask(store,session.id,b));
      }
      if(route==='/api/task/review') {
        if(core!=='work') throw new Problem(400,'core_mode');
        ensureEditRecovery(store,project.id);
        return json(res,reviewTask(store,session.id,nonempty(b.id,80),b.action,project.root));
      }
      if(route==='/api/plan') {
        if(core!=='work') throw new Problem(400,'core_mode');
        if(typeof b.accept!=='boolean') throw new Problem(400,'invalid_input');
        store.tx(()=>{
          const plan=store.db.prepare('SELECT * FROM plans WHERE id=? AND session=?').get(nonempty(b.id,80),session.id);
          if(!plan) throw new Problem(404,'missing');
          const next=b.accept===true?'accepted':'rejected';
          if(plan.status===next) return;
          if(plan.status!=='pending') throw new Problem(409,'changed');
          if(b.accept===true) for(const t of JSON.parse(String(plan.tasks))) store.addTask(session.id,t);
          store.db.prepare('UPDATE plans SET status=? WHERE id=?').run(next,b.id);
        });return json(res,{ok:true});
      }
      if(route==='/api/edit'||route==='/api/edit/batch') {
        if(core!=='work') throw new Problem(400,'core_mode');
        return json(res,reviewEdits(store,project.root,session.id,b,route.endsWith('/batch')));
      }
      if(route==='/api/edit/merge-preview') {
        if(core!=='work') throw new Problem(400,'core_mode');
        return json(res,previewEditMerge(store,project.root,session.id,b.id));
      }
      throw new Problem(404,'missing');
    } catch(e) { if(res.destroyed) return; const err=failure(e); if(!res.headersSent) json(res,err,err.status); else res.end(); }
  }
  server.requestTimeout=270000; server.headersTimeout=15000;
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(o.port??0,'127.0.0.1',()=>{server.off('error',reject);resolve();});});
  const address='http://127.0.0.1:'+(server.address() as {port:number}).port;
  const beginWork=()=>{
    if(active||closing)return;
    active=true;
    reminders.start();
    schedules.start();
    for(const runtime of runtimes)runtime.sync.start();
  };
  if(!o.deferWork)beginWork();

  async function shutdown() {
    active=false;
    const stopped=new Promise<void>(resolve=>{
      // Chromium can preconnect and leave a socket without a complete request.
      // Bound the transport grace period while still awaiting handlers below.
      const grace=setTimeout(()=>server.closeAllConnections(),500);
      grace.unref();
      server.close(()=>{clearTimeout(grace);resolve();});
      server.closeIdleConnections();
    });
    try {
      openClaw.close();
      chatGpt.close();
      for(const c of controllers)c.abort();
      // Keep both databases open until every writer and connection has stopped,
      // including when one of the transports fails to close.
      const results=await Promise.allSettled([
        stopped, Promise.allSettled(requests), reminders.close(), schedules.close(),
        ...runtimes.flatMap(({runs,plugins,sync})=>[runs.close(),plugins.mcp.close(),sync.close()]),
      ]);
      const failed=results.find(result=>result.status==='rejected');
      if(failed)throw failed.reason;
    } finally {workspace.close();}
  }
  return {address,beginWork,checkReminders:()=>reminders.check(),checkSchedules:()=>schedules.check(),
    close:()=>closing??=shutdown()};
}
