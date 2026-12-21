import { chosenRuntime } from './runtime-components.js';
import { prepareEngine } from './plugin-engine.js';
import { sessionLog } from './session-log.js';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { Problem, nonempty, str, requiredText, storedText } from '../shared/contracts.js';
import type { ChatMessage, DraftPlan, Edit, Mode, Project, Provider, Session, SessionView, Settings, Skill, Task, TaskRun, UsageTotals } from '../shared/contracts.js';
import { parseSkill } from './skills.js';
import { agentView } from './agent-progress.js';
import { controls } from './agent-controls.js';
import { commandJobs } from './command-output.js';
import { pluginCalls } from './plugins.js';
import { migrateWorkspace, workspaceSchema, workspaceSchemaVersion } from './workspace-schema.js';
import { snapshotDatabase } from './workspace-backups.js';
import { registerHistoryFunctions } from './history.js';
import { validateSkillDraft } from './skill-draft.js';
import { effortOptions, validEfforts } from '../shared/reasoning.js';
import { openAiApi } from '../shared/chatgpt-plan.js';
import { approvalModes } from '../shared/permissions.js';

// Local input sent to a model alongside a user message. The visible and synced
// conversation still uses the original message text and attachments.
export type PromptContext = {
  mode: Mode; text: string; workspaceIndex?: string; taskList?: string; receiptIds: string[]; reference?: string;
};
type HistoryMessage = ChatMessage & { promptContext?: PromptContext };

const openCodePreset: Provider = {
  id:'opencode',name:'OpenCode V2',kind:'opencode',base:'http://127.0.0.1:4096',model:'',
  env:'NUVORA_OPENCODE_TOKEN',context:32768,inputRate:0,outputRate:0,
};
const legacyOpenCodePreset = { ...openCodePreset, model:'@default' };

function clearLegacyPresetModel(provider: Provider): Provider {
  if (provider.id !== openCodePreset.id ||
      Object.keys(provider).length !== Object.keys(legacyOpenCodePreset).length ||
      Object.entries(legacyOpenCodePreset).some(([key, value]) => provider[key as keyof Provider] !== value)) return provider;
  return { ...provider, model:'' };
}

export const defaults: Settings = {
  active:'ollama', trim:false, approval:'manual',
  providers:[
    {id:'ollama',name:'Ollama',kind:'compatible',base:'http://127.0.0.1:11434/v1',model:'',env:'',context:32768,inputRate:0,outputRate:0},
    {id:'llama',name:'llama.cpp',kind:'compatible',base:'http://127.0.0.1:8080/v1',model:'',env:'',context:32768,inputRate:0,outputRate:0},
    {id:'openai',name:'OpenAI',kind:'compatible',base:'https://api.openai.com/v1',model:'',env:'OPENAI_API_KEY',context:32768,inputRate:0,outputRate:0},
    {id:'anthropic',name:'Anthropic',kind:'anthropic',base:'https://api.anthropic.com/v1',model:'',env:'ANTHROPIC_API_KEY',context:32768,inputRate:0,outputRate:0},
    openCodePreset,
    {id:'custom',name:'Custom API',kind:'compatible',base:'http://127.0.0.1:8000/v1',model:'',env:'NUVORA_API_KEY',context:32768,inputRate:0,outputRate:0}
  ]
};
export function endpoint(value: unknown, allowLocal = true) {
  let url: URL;
  try { url = new URL(nonempty(value, 1000)); } catch { throw new Problem(400,'invalid_endpoint'); }
  const loopback = ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || (url.protocol !== 'https:' && !(allowLocal && loopback && url.protocol === 'http:')))
    throw new Problem(400,'invalid_endpoint');
  return url.href.replace(/\/+$/,'');
}
function numberIn(value: unknown, min: number, max: number) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw new Problem(400,'invalid_input');
  return value;
}
export function normalizeProvider(value: Partial<Provider>): Provider {
  const id = nonempty(value.id,60);
  if (!/^[a-zA-Z0-9_-]+$/.test(id) || !['compatible','anthropic','opencode','chatgpt'].includes(String(value.kind))) throw new Problem(400,'invalid_input');
  const env = str(value.env,80).trim();
  if (env && !/^[A-Z][A-Z0-9_]*(API_KEY|TOKEN)$|^API_KEY$/.test(env)) throw new Problem(400,'invalid_env');
  const effort = value.effort === undefined ? 'default' : value.effort;
  const model = value.kind==='chatgpt' ? nonempty(value.model,160) : str(value.model,160).trim();
  const {supportedEfforts} = value;
  if (supportedEfforts !== undefined && !validEfforts(supportedEfforts)) throw new Problem(400,'provider_effort');
  if (!effortOptions({kind:value.kind!, model, supportedEfforts}).includes(effort)) throw new Problem(400,'provider_effort');
  const reasoning = {effort, ...(supportedEfforts && value.kind!=='opencode' ? {supportedEfforts} : {})};
  if (value.contextLimit !== undefined && typeof value.contextLimit !== 'boolean') throw new Problem(400,'invalid_input');
  if (value.promptCache !== undefined && typeof value.promptCache !== 'boolean') throw new Problem(400,'invalid_input');
  if (value.kind==='chatgpt') {
    const planAccount=nonempty(value.planAccount,36);
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(planAccount) || env || endpoint(value.base)!==openAiApi)
      throw new Problem(400,'invalid_input');
    return {id,name:nonempty(value.name,80),kind:'chatgpt',base:openAiApi,model,env:'',planAccount,
      context:Math.floor(numberIn(value.context,1024,2000000)),inputRate:0,outputRate:0,...reasoning,
      ...(value.contextLimit===undefined?{}:{contextLimit:value.contextLimit})};
  }
  return {id,name:nonempty(value.name,80),kind:value.kind!,base:endpoint(value.base),model,env,
    context:Math.floor(numberIn(value.context,1024,2000000)),inputRate:numberIn(value.inputRate,0,10000),outputRate:numberIn(value.outputRate,0,10000),
    ...(value.contextLimit===undefined?{}:{contextLimit:value.contextLimit}),
    ...(value.ratesKnown===true?{ratesKnown:true}:{}),...((value.kind==='anthropic'||value.kind==='compatible')&&value.promptCache?{promptCache:true}:{}),...reasoning};
}
export class Store {
  readonly db:DatabaseSync;
  private readonly readValue: StatementSync;
  private readonly writeValue: StatementSync;
  private constructor(db:DatabaseSync) {
    this.db = db;
    this.readValue = db.prepare('SELECT value FROM kv WHERE key=?');
    this.writeValue = db.prepare('INSERT INTO kv VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
  }

  static async open(file: string) {
    await prepareEngine();
    fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
    const db=new DatabaseSync(file);
    try {
      fs.chmodSync(file,0o600);
      db.exec('PRAGMA busy_timeout=4000; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL;');
      const before=workspaceSchema(db);
      if(before>workspaceSchemaVersion)throw Error('This workspace requires a newer Narrow Signal database schema.');
      if(before<workspaceSchemaVersion){
        const existing=db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' LIMIT 1").get();
        if(existing) {
          const name=path.basename(file,'.sqlite')+'-v'+before+'-to-v'+workspaceSchemaVersion+'-'+randomUUID()+'.sqlite';
          await snapshotDatabase(db,path.join(path.dirname(file),'database-backups','schema',name),before);
        }
        migrateWorkspace(db,before);
      }
      db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
      registerHistoryFunctions(db);
      return new Store(db);
    }catch(error){db.close();throw error;}
  }
  recoverInterruptedPluginCalls() {
    this.db.prepare("UPDATE investigations SET status='cancelled',error='tool_interrupted',finished=? WHERE status='running'").run(Date.now());
    this.db.prepare("UPDATE agent_runs SET status='interrupted' WHERE status IN ('running','pausing')").run();
    this.db.prepare(`UPDATE plugin_calls SET status='failed',
      error=CASE WHEN gateway_revision IS NULL THEN 'tool_interrupted'
        WHEN gateway_target LIKE 'mcp:%' THEN 'mcp_uncertain' ELSE 'openclaw_uncertain' END
      WHERE status='running'`).run();
    this.db.prepare(`UPDATE plugin_calls SET status='failed',error='tool_interrupted' WHERE status='pending' AND
      id IN (SELECT request FROM command_jobs WHERE finished IS NULL)`).run();
    this.db.prepare('UPDATE command_jobs SET finished=? WHERE finished IS NULL').run(Date.now());
  }

  tx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const value = fn(); this.db.exec('COMMIT'); return value; }
    catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  kv<T>(key: string, fallback: T): T {
    const row = this.readValue.get(key);
    return row ? JSON.parse(String(row.value)) : fallback;
  }
  put(key: string, data: unknown) {
    this.writeValue.run(key,JSON.stringify(data));
  }
  settings(): Settings {
    const settings = this.kv<Settings | undefined>('settings', undefined) ?? structuredClone(defaults);
    if (!approvalModes.includes(settings.approval)) settings.approval = 'manual';
    settings.providers = settings.providers.filter(provider => provider.id !== 'openclaw').map(clearLegacyPresetModel);
    if (!settings.providers.some(provider => provider.id === settings.active)) settings.active = settings.providers[0].id;
    return settings;
  }
  openProject(dir: string): Project {
    const windows = process.platform === 'win32';
    let root: string;
    try {
      root = windows ? fs.realpathSync.native(dir) : fs.realpathSync(dir);
      if (!fs.statSync(root).isDirectory()) throw Error();
    }
    catch { throw new Problem(400,'project_missing'); }
    return this.tx(() => {
      const lookup = this.db.prepare('SELECT * FROM projects WHERE root=?');
      let project = lookup.get(root) as Project | undefined;
      if (windows) {
        const requested = path.resolve(dir);
        const alias = requested !== root ? lookup.get(requested) as Project | undefined : undefined;
        // Keep both histories accessible when an older version registered the same folder twice.
        project = project ? alias ?? project : this.adoptWindowsProject(root, alias);
      }
      if (!project) {
        project = { id: randomUUID(), root, name: path.basename(root) || root };
        this.db.prepare('INSERT INTO projects(id,root,name) VALUES(?,?,?)').run(project.id, project.root, project.name);
      }
      if (!this.db.prepare('SELECT id FROM sessions WHERE project=? AND main=1').get(project.id)) this.session(project.id,'',true);
      this.put('lastProject',project.root); return project;
    });
  }
  private adoptWindowsProject(root: string, alias: Project | undefined) {
    const legacy = alias ?? (this.db.prepare('SELECT * FROM projects ORDER BY rowid DESC').all() as unknown as Project[])
      .find(project => {
        try { return fs.realpathSync.native(project.root) === root; }
        catch { return false; }
      });
    if (!legacy) return;
    const name = legacy.name === (path.basename(legacy.root) || legacy.root) ? path.basename(root) || root : legacy.name;
    this.db.prepare('UPDATE projects SET root=?,name=? WHERE id=?').run(root, name, legacy.id);
    return { ...legacy, root, name };
  }
  project(id: string): Project {
    const row = this.db.prepare('SELECT * FROM projects WHERE id=?').get(id);
    if (!row) throw new Problem(404,'project_missing');
    return row as unknown as Project;
  }
  session(project: string, title: string, main = false): string {
    const id=randomUUID();
    this.db.prepare('INSERT INTO sessions(id,project,title,main,updated) VALUES(?,?,?,?,?)').run(id,project,storedText(title,150),Number(main),Date.now());
    return id;
  }
  restoreSession(project:string, title:string, messages:Omit<ChatMessage,'id'|'session'>[], tasks:{text:string;done:boolean}[]) {
    return this.tx(()=>{
      const id=this.session(project,title);
      for(const message of messages)this.message({...message,id:randomUUID(),session:id});
      for(const task of tasks)this.addTask(id,task.text,task.done);
      // A restored copy is new in the sidebar, even if its final message is old.
      this.db.prepare('UPDATE sessions SET updated=? WHERE id=?').run(Date.now(),id);
      return {id};
    });
  }
  fork(project:string,session:string,message:string,title:string){
    this.getSession(project,session);
    return this.tx(()=>{
      // Copy the canonical transcript and payloads only. Do not transfer
      // approvals, grants, executable checkpoints or live-sync membership.
      const history=this.history(session,true,false,true);
      const through=history.findIndex(row=>row.id===message);
      if(through<0) throw new Problem(404,'missing');
      const id=this.session(project,title);
      for (const row of history.slice(0,through+1)) this.message({...row,id:randomUUID(),session:id,origin:row.origin||row.id});
      this.db.prepare('INSERT INTO session_forks(session,parent,message) VALUES(?,?,?)').run(id,session,message);
      this.db.prepare(`INSERT INTO agent_controls(session,read_only,step_limit,token_limit,cost_limit)
        SELECT ?,read_only,step_limit,token_limit,cost_limit FROM agent_controls WHERE session=?`).run(id,session);
      this.db.prepare('UPDATE sessions SET updated=? WHERE id=?').run(Date.now(),id);
      return {id};
    });
  }
  companionId(project:string) {
    return this.kv<string>('companion:'+project,'');
  }
  sessions(project: string): Session[] {
    const ordering = chosenRuntime(this, project, 'session')?.component.order === 'title'
      ? 'title COLLATE NOCASE,updated DESC,rowid DESC' : 'updated DESC,rowid DESC';
    return this.db.prepare('SELECT * FROM sessions WHERE project=? ORDER BY main DESC,pinned DESC,' + ordering).all(project) as unknown as Session[];
  }
  getSession(project: string, id: string): Session {
    const row=this.db.prepare('SELECT * FROM sessions WHERE project=? AND id=?').get(project,id);
    if (!row) throw new Problem(404,'session_missing');
    return row as unknown as Session;
  }
  private transcript(session:string, textOnly=false) {
    // A cloud snapshot only carries original text and usage. Never materialize
    // attachments, local context or plugin projections while creating it.
    const columns=textOnly
      ? "m.role,m.text,m.created,coalesce(nullif(m.origin,''),m.id) AS origin,m.input,m.output,m.cost,m.model,m.duration,m.cache_read,m.cache_write"
      : 'm.*';
    return this.db.prepare(`SELECT ${columns} FROM messages m
      LEFT JOIN live_links l ON l.session=m.session
      LEFT JOIN live_positions p ON p.session=m.session AND p.origin=coalesce(nullif(m.origin,''),m.id)
      WHERE m.session=? ORDER BY CASE WHEN p.thread=l.thread THEN 0 WHEN p.seq IS NOT NULL THEN 1 ELSE 2 END,p.seq,m.rowid`)
      .all(session);
  }
  textSnapshot(session:string) {
    return this.transcript(session,true).map(({cache_read,cache_write,...row})=>({...row,
      ...(typeof cache_read==='number'?{cache:{read:cache_read,write:Number(cache_write)}}:{})}));
  }
  // Retrieve exactly one sent part. Never re-open the original path or load
  // other messages' images to display a historical attachment.
  attachment(session:string,message:string,index:number) {
    const row=this.db.prepare('SELECT parts FROM messages WHERE session=? AND id=?').get(session,message);
    const part:ChatMessage['parts'][number]|undefined=row&&JSON.parse(String(row.parts))[index];
    if(!part)throw new Problem(404,'missing');
    if(part.type==='image'&&!part.data){
      const image=this.db.prepare('SELECT payload FROM message_image_payloads WHERE message=? AND part=?').get(message,index);
      if(!(image?.payload instanceof Uint8Array))throw new Problem(404,'missing');
      return {...part,data:Buffer.from(image.payload).toString('base64')};
    }
    return part;
  }
  history(session: string, includePayloads = true, includePromptContext = false, original = false): HistoryMessage[] {
    const log = original ? undefined : sessionLog(this, session)?.replay();
    const readImage = includePayloads ? this.db.prepare('SELECT payload FROM message_image_payloads WHERE message=? AND part=?') : undefined;
    return this.transcript(session).map(({context_usage,cache_read,cache_write,prompt_context,...row})=>({...row,
        text:log?.get(String(row.id)) ?? row.text,
        parts:(JSON.parse(String(row.parts)) as ChatMessage['parts']).map((part, index) => {
          if (!includePayloads) return {...part, data:''};
          if (part.type !== 'image' || part.data) return part;
          const payload = readImage?.get(String(row.id), index)?.payload;
          return payload instanceof Uint8Array ? {...part, data:Buffer.from(payload).toString('base64')} : part;
        }),
        ...(typeof context_usage==='string'?{contextUsage:JSON.parse(context_usage)}:{}),
        ...(includePromptContext && typeof prompt_context==='string'?{promptContext:JSON.parse(prompt_context)}:{}),
        ...(typeof cache_read==='number'?{cache:{read:cache_read,write:Number(cache_write)}}:{})})) as unknown as HistoryMessage[];
  }
  view(project: string, id: string): SessionView {
    const session=this.getSession(project,id);
    const fork=this.db.prepare('SELECT parent,message FROM session_forks WHERE session=?').get(id) as SessionView['fork'];
    return {session,fork,messages:this.history(id,false),
      tasks:this.tasks(id),
      edits:this.db.prepare(`SELECT e.*,(SELECT i.value FROM json_each(s.context,'$.reviewIssues') i
        WHERE json_extract(i.value,'$.path')=e.path LIMIT 1) AS warning FROM edits e
        LEFT JOIN agent_steps s ON s.message=e.message AND e.status='pending' WHERE e.session=? ORDER BY e.rowid`)
        .all(id).map(({warning,...edit})=>typeof warning==='string'?{...edit,reviewIssue:JSON.parse(warning)}:edit) as unknown as Edit[],
      plans:this.db.prepare('SELECT id,tasks,status FROM plans WHERE session=? ORDER BY rowid').all(id).map(r=>({...r,tasks:JSON.parse(String(r.tasks))})) as unknown as DraftPlan[],
      pluginCalls:pluginCalls(this,id),jobs:commandJobs(this,id),control:controls(this,id),agent:agentView(this,id),
      taskRuns:this.db.prepare(`SELECT r.*,
        (SELECT count(*) FROM edits e WHERE e.message=r.id AND e.status='pending')+
        (SELECT count(*) FROM plugin_calls c WHERE c.message=r.id AND c.status IN ('pending','running')) AS pending
        FROM task_runs r JOIN messages m ON m.id=r.id WHERE m.session=? ORDER BY m.rowid`).all(id) as unknown as TaskRun[]};
  }
  message(m: ChatMessage, promptContext?: PromptContext) {
    storedText(m.text,500_000);
    const hasImages = m.parts.some(part => part.type === 'image' && part.data);
    const project = hasImages ? this.db.prepare('SELECT project FROM sessions WHERE id=?').get(m.session)?.project : undefined;
    const binary = typeof project === 'string' && chosenRuntime(this, project, 'storage')?.component.images === 'binary';
    const images: [number, Buffer][] = [];
    const parts = binary ? m.parts.map((part, index) => {
      if (part.type !== 'image' || !part.data) return part;
      images.push([index, Buffer.from(part.data, 'base64')]);
      return {...part, data:''};
    }) : m.parts;
    const write = () => {
      this.db.prepare('INSERT INTO messages(id,session,role,text,parts,created,input,output,cost,origin,model,duration,context_usage,cache_read,cache_write,prompt_context) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(m.id,m.session,m.role,m.text,JSON.stringify(parts),m.created,m.input,m.output,m.cost,m.origin??m.id,m.model??null,m.duration??null,
          m.contextUsage ? JSON.stringify(m.contextUsage) : null,m.cache?.read??null,m.cache?.write??null,
          promptContext ? JSON.stringify(promptContext) : null);
      sessionLog(this, m.session)?.append(m);
      if (images.length) {
        const insert = this.db.prepare('INSERT INTO message_image_payloads VALUES(?,?,?)');
        for (const [index, payload] of images) insert.run(m.id, index, payload);
      }
      this.db.prepare('UPDATE sessions SET updated=? WHERE id=?').run(m.created,m.session);
    };
    if (!this.db.isTransaction) this.tx(write);
    else write();
  }
  skills(project: string): Skill[] {
    return this.db.prepare('SELECT id,name,body,source FROM skills WHERE project=? ORDER BY name').all(project) as unknown as Skill[];
  }
  importSkill(project: string, name: string, data: string) {
    const s=parseSkill(data,'import/'+name);
    const id=project+'-'+s.id;
    this.db.prepare('INSERT INTO skills VALUES(?,?,?,?,?) ON CONFLICT(project,source) DO UPDATE SET name=excluded.name,body=excluded.body').run(id,project,s.name,s.body,s.source);
    return id;
  }
  saveSkillDraft(project:string,name:unknown,body:unknown) {
    const draft=validateSkillDraft(name,body), id=randomUUID();
    this.db.prepare('INSERT INTO skills VALUES(?,?,?,?,?)').run(id,project,draft.name,draft.body,'generated/'+id+'/SKILL.md');
    return id;
  }
  tasks(session: string): Task[] {
    return this.db.prepare('SELECT * FROM tasks WHERE session=? ORDER BY position,rowid').all(session) as unknown as Task[];
  }
  addTask(session: string, text: string, done = false) {
    this.db.prepare('INSERT INTO tasks(id,session,text,done,position) VALUES(?,?,?,?,(SELECT coalesce(max(position),0)+1 FROM tasks WHERE session=?))')
      .run(randomUUID(),session,requiredText(text,400),Number(done),session);
  }
  usage(project?: string): UsageTotals {
    // Match the detailed report. A fork or a restored backup may contain
    // copies of a reply, and only assistant messages represent model usage.
    const row = this.db.prepare(`SELECT total(input) AS input,total(output) AS output,total(cost) AS cost,
      count(*) AS turns,count(input) AS measured,count(output) AS outputMeasured,count(cost) AS priced,
      total(cache_read) AS cacheRead,total(cache_write) AS cacheWrite,
      total(input) FILTER (WHERE cache_read IS NOT NULL) AS cacheInput,count(cache_read) AS cacheTurns
      FROM (SELECT max(m.input) AS input,max(m.output) AS output,max(m.cost) AS cost,
          max(m.cache_read) AS cache_read,max(m.cache_write) AS cache_write
        FROM messages m JOIN sessions s ON s.id=m.session WHERE m.role='assistant' ${project ? 'AND s.project=?' : ''}
        GROUP BY coalesce(nullif(m.origin,''),m.id))`).get(...(project?[project]:[]));
    const {cacheRead,cacheWrite,cacheInput,cacheTurns,...totals} = row as unknown as UsageTotals & {
      cacheRead:number; cacheWrite:number; cacheInput:number; cacheTurns:number;
    };
    if (cacheTurns) totals.cache = {read:cacheRead,write:cacheWrite,input:cacheInput,turns:cacheTurns};
    return totals;
  }
}
