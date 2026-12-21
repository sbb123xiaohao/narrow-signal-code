import type { InstalledPlugin, PluginCall } from './plugins.js';
import type { Repeat } from './schedules.js';
import type { ApprovalMode, IsolationBackendStatus, SandboxMode } from './permissions.js';
import type { DesktopShortcutProfile } from './shortcuts.js';

export type Mode = 'chat' | 'plan' | 'build';
export const promptTextLimit = 48_000;
export type Core = 'daily' | 'work';
export interface LoginStartupStatus {
  supported: boolean;
  enabled: boolean;
  needsUpdate?: boolean;
}
export type Kind = 'compatible' | 'anthropic' | 'opencode' | 'chatgpt';
export const reasoningEfforts = ['default', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type ReasoningEffort = typeof reasoningEfforts[number];
export type ReasoningLevel = Exclude<ReasoningEffort, 'default'>;
export const providerLimit = 64;
export interface Provider {
  id: string; name: string; kind: Kind; base: string; model: string;
  env: string; context: number; inputRate: number; outputRate: number;
  contextLimit?: boolean;
  ratesKnown?: boolean;
  effort?: ReasoningEffort;
  supportedEfforts?: ReasoningLevel[];
  promptCache?: boolean;
  planAccount?: string;
}
export interface CacheUsage { read:number; write:number }
export interface TokenUsage {
  input: number | null;
  output: number | null;
  cache?: CacheUsage;
}
export interface ContextUsage {
  estimatedInput: number;
  omittedTurns: number;
  omittedMessages: number;
}
export type MemoryExcerpt = {source:string; kind:'goal'|'request'|'constraint'|'failure'; text:string};
export interface ContextBudget extends ContextUsage {
  summary?: {tokens:number; items:MemoryExcerpt[]};
  model: string;
  window: number;
  inputLimit: number;
  localLimit: boolean;
  blocker: 'current' | 'history' | null;
  hasText: boolean;
  parts: {
    instructions: number;
    draft: number;
    attachments: number;
    files: number;
    history: number;
    retainedHistory: number;
  };
}
export interface UsageTotals {
  input: number;
  output: number;
  cost: number;
  turns: number;
  measured: number;
  outputMeasured: number;
  priced: number;
  cache?: CacheUsage & { input:number; turns:number };
}
export type UsageScope = 'session' | 'project' | 'core';
export interface UsageReport {
  scope: UsageScope;
  from: number;
  to: number;
  timezone: string;
  totals: UsageTotals;
  days: { day: string; totals: UsageTotals }[];
  models: { model: string | null; totals: UsageTotals }[];
}
export interface WslDistribution {
  name: string;
  isDefault: boolean;
  state: string;
  version: number;
}
export interface CloudConnection {
  id: string;
  name: string;
  endpoint: string;
  kind?: 'api' | 'ssh' | 'sync' | 'custom';
  note?: string;
}
export interface ConnectionsSnapshot {
  platform: string;
  wslDistro: string;
  wslDistros: WslDistribution[];
  cloudConnections: CloudConnection[];
  activeCloudId: string;
}
export interface Settings {
  active: string; providers: Provider[]; trim: boolean; approval: ApprovalMode;
  sandboxMode?: SandboxMode;
  wslDistro?: string;
  cloudConnections?: CloudConnection[];
  activeCloudId?: string;
}
export interface Project { id: string; root: string; name: string }
export interface Session {
  id: string; project: string; title: string; main: number; updated: number;
  task_current: string | null; task_auto: number; pinned: number;
}
export interface HistoryMatch {
  session: string; title: string; main: number; message: string | null; snippet: string; time: number;
  attachment?: string; part?: number;
}
export interface HistoryPage { matches: HistoryMatch[]; next?: string }
export interface FileEntry { path: string; bytes: number }
export interface DocumentPart { name: string; type: 'text' | 'image'; data: string; mime?: string }
export interface ChatMessage {
  id: string; origin?: string; session: string; role: 'user' | 'assistant'; text: string;
  parts: DocumentPart[]; created: number; input: number | null; output: number | null; cost: number | null;
  model?: string | null; duration?: number | null;
  contextUsage?: ContextUsage;
  cache?: CacheUsage;
}
export interface Task { id: string; session: string; text: string; done: number; position: number; revision: number }
export interface TaskRun {
  id: string; task: string | null; text: string; status: 'review' | 'accepted' | 'superseded';
  blocked: number; pending: number;
}
export interface ReviewIssue {path:string;code:string;line:number;column:number;message?:string}
export interface Edit {
  id: string; session: string; path: string; before: string | null; after: string | null;
  reviewIssue?:ReviewIssue;
  status: 'pending' | 'applied' | 'rejected' | 'undone'; message?: string | null;
  before_mode?: number | null; after_mode?: number | null;
  tool_call?: string | null;
}
export function editReviewKey(edit: Pick<Edit, 'id' | 'message' | 'tool_call'>) {
  if (edit.tool_call) return 'tool:' + edit.tool_call;
  if (edit.message) return 'message:' + edit.message;
  return 'edit:' + edit.id;
}
export const modelEditLimit = 12;
export const commandEditLimit = 40;
export const callsPerReplyLimit = 4;
export const reviewEditLimit = modelEditLimit + callsPerReplyLimit * commandEditLimit;
export interface MergeConflict {
  line: number;
  base: string;
  disk: string;
  proposal: string;
}
export interface MergePreview {
  path: string;
  disk: string;
  revision: string;
  segments: (string | MergeConflict)[];
}
export interface SkillSummary {
  id: string; name: string; source: string; description?: string; modes?: Mode[];
}
export interface Skill extends SkillSummary { body: string }
export const skillSelectionLimit = 6;
export function skillFitsMode(skill: SkillSummary, mode: Mode) {
  return !skill.modes || skill.modes.includes(mode);
}
export interface DraftPlan { id: string; tasks: string[]; status: 'pending' | 'accepted' | 'rejected' }
export type InvestigationEvidence={path:string;start:number;end:number;digest:string;text:string;clipped:boolean};
export type Investigation={id:string;child:string;status:'running'|'done'|'failed'|'cancelled';started:number;finished?:number;
  question:string;evidence:InvestigationEvidence[];error?:string;result?:string;input?:number;output?:number;cost?:number;model?:string};
export type AgentLimit = {steps:number; tokens:number; usd:number};
export type AgentInput = {id:string; run:string|null; kind:'steer'|'queue'; text:string; created:number};
export type AgentRun = {
  id:string; goal:string; status:string; limit:AgentLimit; steps:number;
  tokens:number; usd:number; unknownTokens:boolean; unknownCost:boolean;
};
export type AgentControl = {readOnly:boolean; limit:AgentLimit; inputs:AgentInput[]; run?:AgentRun};
export interface SessionView {
  control?: AgentControl;
  fork?: {parent:string|null;message:string};
  session: Session; messages: ChatMessage[]; tasks: Task[]; edits: Edit[]; plans: DraftPlan[]; pluginCalls: PluginCall[];
  taskRuns: TaskRun[];
  jobs?:{id:string;status:string;error:string|null;started:number;finished:number|null}[];
  agent?: {
    message:string; step:number; changed:boolean;
    reviewIssue?:ReviewIssue;
    checks:{id:string; command:string; status:'passed'|'failed'|'unverified'|'partial'|'timeout'|'cancelled'; outdated:boolean; incomplete?:boolean}[];
    resume?:{mode:Mode; ready:boolean; lastApproval?:string; taskId?:string; restrictedCommands:boolean; editFromReads?:boolean;
      files:string[]; pluginIds:string[]; webSearch:boolean; workChecks:boolean};
  };
}
export interface Overview {
  files: FileEntry[]; truncated: boolean; skills: SkillSummary[]; branch: string; plugins: InstalledPlugin[];
  themePlugin: string;
  runtimePlugins?: import('./runtime-components.js').RuntimeBindings;
  componentPlugins?: Partial<Record<import('./component-customization.js').ComponentName, string>>;
}
// A display-only grouping within the current core, never used for authorization.
export type UIProvider = Provider & { modelSourceId?: string; hasKey?: boolean; rememberedKey?: boolean; planLabel?: string };
export interface WorkspaceBoot {
  core: Core;
  project: Project | null;
  projects: Project[];
  sessions: Session[];
  settings: Omit<Settings, 'providers'> & { providers: UIProvider[] };
  usage: UsageTotals;
  coreUsage?: UsageTotals;
  version: string;
  nativePicker: boolean;
  nativeTerminal?: boolean;
  webSearchAvailable?: boolean;
  webSearch?: import('./web-search.js').SearchSettings;
  connections?: ConnectionsSnapshot;
  restrictedCommands?: IsolationBackendStatus;
  desktopShortcuts?: DesktopShortcutProfile;
  pets?: import('./desktop-pet.js').PetCatalog;
  modelKeyStorage: boolean;
  syncRevision: number;
  historyRevision?: number;
  pluginRevision?: string;
  editRecovery?: string[];
}
export interface WorkspaceSnapshot {
  boot: WorkspaceBoot;
  view?: SessionView;
  overview?: Overview;
}
export interface ScheduledMessage {
  id: string;
  revision: string;
  session: string;
  sessionTitle: string;
  sessionMain: number;
  text: string;
  due: number;
  repeat: Repeat;
  timezone: string;
  queued: boolean;
  providerName: string;
  model: string;
  status: 'pending' | 'running' | 'done' | 'failed' | 'paused';
  error: string | null;
  message: string | null;
  resultSession: string | null;
}
export class Problem extends Error {
  status: number; code: string;
  constructor(status: number, code: string, detail = '') {
    super(detail || code); this.status = status; this.code = code;
  }
}
export const uid = () => crypto.randomUUID();
export function str(value: unknown, max: number, field = 'invalid_input'): string {
  if (typeof value !== 'string' || value.length > max) throw new Problem(400, field);
  return value;
}
// SQLite text round-trips through UTF-8. Embedded NULs can hide the suffix
// when read back, and a lone surrogate would be replaced before storage.
export function isPlainText(value: string) {
  return !/[\0\uD800-\uDFFF]/u.test(value);
}
export function storedText(value: unknown, max: number, field = 'invalid_input') {
  const text = str(value, max, field);
  if (!isPlainText(text)) throw new Problem(400, field);
  return text;
}
export function requiredText(value: unknown, max: number, field = 'invalid_input') {
  const text = storedText(value, max, field).trim();
  if (!text) throw new Problem(400, field);
  return text;
}
export function clipText(value: string, limit: number) {
  if (value.length <= limit) return value;
  return value.slice(0, /[\uDC00-\uDFFF]/.test(value.charAt(limit)) ? limit - 1 : limit);
}
export function nonempty(value: unknown, max: number, field = 'invalid_input'): string {
  const text = str(value, max, field).trim();
  if (!text) throw new Problem(400, field);
  return text;
}
