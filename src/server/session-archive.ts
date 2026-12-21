import { Problem, requiredText, storedText, clipText } from '../shared/contracts.js';
import type { ChatMessage, ContextUsage, Core, DocumentPart, Project } from '../shared/contracts.js';
import { sessionArchiveLimit, sessionItemLimit, type SessionRemoval } from '../shared/session-archive.js';
import { attachments } from './assistant.js';
import { digest, FILE_LIMIT, isWorkspacePath } from './files.js';
import type { Store } from './store.js';
import { readCache } from '../shared/cache-usage.js';

const format = 'nuvora-session';

// Scope the confirmation to the selected session. Other conversations can
// keep receiving messages while this dialog is open. Never load attachments.
export function removalPreview(store:Store,project:string,id:string):SessionRemoval {
  const session=store.getSession(project,id);
  const rows=(query:string)=>store.db.prepare(query+' WHERE session=? ORDER BY rowid').all(id);
  const messages=rows('SELECT id FROM messages');
  const tasks=rows('SELECT id,revision,position,done FROM tasks');
  const edits=rows('SELECT id,status FROM edits');
  const schedules=rows('SELECT id,text,due,repeat,timezone,provider,status,paused,queued_at FROM scheduled_messages');
  const link=store.db.prepare('SELECT thread,enabled FROM live_links WHERE session=?').get(id);
  const revision=digest(JSON.stringify([session,messages,tasks,edits,schedules,link,
    rows('SELECT id,status FROM plans'),rows('SELECT id,status FROM plugin_calls'),
    rows('SELECT id FROM agent_inputs'),rows('SELECT id,status FROM agent_runs'),
    rows('SELECT id,status FROM investigations')]));
  return {id,title:session.title,main:session.main,messages:messages.length,tasks:tasks.length,
    applied:edits.filter(edit=>edit.status==='applied').length,schedules:schedules.length,linked:Boolean(link),revision};
}

type ArchivedMessage = Omit<ChatMessage, 'id' | 'session'>;
type Snapshot = {
  format: typeof format;
  version: 1;
  core: Core;
  title: string;
  messages: ArchivedMessage[];
  tasks: { text: string; done: boolean }[];
};

const invalid = () => new Problem(400, 'session_archive_invalid');
const text = (value:unknown,limit:number) => storedText(value,limit,'session_archive_invalid');
const required = (value:unknown,limit:number) => requiredText(value,limit,'session_archive_invalid');
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  return value as Record<string, unknown>;
}

function count(value: unknown) {
  if (value == null) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw invalid();
  return value;
}

function context(value: unknown): ContextUsage | undefined {
  if (value == null) return;
  const raw = record(value);
  const estimatedInput = count(raw.estimatedInput), omittedTurns = count(raw.omittedTurns), omittedMessages = count(raw.omittedMessages);
  if (estimatedInput === null || omittedTurns === null || omittedMessages === null || omittedTurns > omittedMessages) throw invalid();
  return { estimatedInput, omittedTurns, omittedMessages };
}

function parts(value: unknown): DocumentPart[] {
  if (!Array.isArray(value) || value.length > 18) throw invalid();
  const items = value.map(record);
  // Investigation excerpts carry a project path and two line numbers.
  // They may exceed the upload filename limit and never require a disk read.
  const projectFile = (item: Record<string, unknown>) => {
    if (item.type !== 'text' || typeof item.name !== 'string') return false;
    if (item.name.startsWith('workspace/') && item.name.length <= 510) return true;
    if (item.name.length <= 200) return false;
    const label = /^(.{1,500})#L([1-9]\d{0,6})-L([1-9]\d{0,6})$/.exec(item.name);
    return Boolean(label && isWorkspacePath(label[1]) && Number(label[2]) <= Number(label[3]));
  };
  const files = items.filter(projectFile);
  if (files.length > 12) throw invalid();
  const uploads = attachments(items.filter(item => !projectFile(item)));
  let next = 0;
  return items.map(item => {
    if (!projectFile(item)) return uploads[next++];
    const name = text(item.name,518);
    const data = text(item.data,FILE_LIMIT);
    if (Buffer.byteLength(data) > FILE_LIMIT) throw invalid();
    return { name, type: 'text', data };
  });
}

function archiveMessage(value: unknown): ArchivedMessage {
  const raw = record(value);
  const { role, created, cost } = raw;
  if ((role !== 'user' && role !== 'assistant') || typeof created !== 'number' || !Number.isSafeInteger(created) ||
      Math.abs(created) > 8.64e15 || (cost != null && (typeof cost !== 'number' || !Number.isFinite(cost) || cost < 0))) throw invalid();
  const origin = raw.origin == null ? undefined : required(raw.origin,80);
  const input=count(raw.input),cache=readCache(raw.cache,input);
  return {
    role, created, origin,
    text: text(raw.text,500_000),
    parts: parts(raw.parts),
    input, output: count(raw.output), cost: cost ?? null, cache,
    model: raw.model == null ? null : text(raw.model,160),
    duration: count(raw.duration), contextUsage: context(raw.contextUsage),
  };
}

function snapshot(store: Store, project: Project, core: Core, id: string, payloads:boolean): Snapshot {
  const session = store.getSession(project.id, id);
  const storage = store.db.prepare(`SELECT count(*) AS messages,
    coalesce(sum(length(cast(coalesce(text,'') AS blob))+length(cast(parts AS blob))),0) AS bytes
    FROM messages WHERE session=?`).get(id)!;
  const tasks = store.tasks(id);
  if (Number(storage.messages) > sessionItemLimit || Number(storage.bytes) > sessionArchiveLimit || tasks.length > sessionItemLimit)
    throw new Problem(413, 'session_archive_large');
  if (payloads) {
    // Account for base64 expansion before reading binary storage providers.
    const images=store.db.prepare(`SELECT coalesce(sum(((length(i.payload)+2)/3)*4),0) AS bytes
      FROM message_image_payloads i JOIN messages m ON m.id=i.message WHERE m.session=?`).get(id)!;
    if(Number(images.bytes)+Number(storage.bytes)>sessionArchiveLimit)throw new Problem(413,'session_archive_large');
  }
  return {
    format, version: 1, core,
    title: clipText(session.title.trim() || project.name.trim() || 'Narrow Signal',150),
    messages: store.history(id, payloads, false, true).map(m => ({
      origin: m.origin || m.id, role: m.role, text: m.text, created: m.created, parts: m.parts,
      input: m.input, output: m.output, cost: m.cost, model: m.model, duration: m.duration, contextUsage: m.contextUsage, cache:m.cache,
    })),
    tasks: tasks.map(task => ({ text: task.text, done: Boolean(task.done) })),
  };
}

const inline = (text: string) => text.replace(/\s+/g, ' ').replace(/[\\`*_\[\]<>#]/g, '\\$&');
function markdown(data: Snapshot) {
  const text = ['# ' + inline(data.title), '', `Core: ${data.core}`];
  for (const message of data.messages) {
    text.push('', `## ${message.role === 'user' ? 'User' : 'Assistant'} · ${new Date(message.created).toISOString()}`, '', message.text);
    if (message.parts.length) text.push('', ...message.parts.map(part => '- ' + inline(part.name)));
  }
  if (data.tasks.length) text.push('', '## TODO', '', ...data.tasks.map(task =>
    '- [' + (task.done ? 'x' : ' ') + '] ' + inline(task.text)));
  return text.join('\n') + '\n';
}

export function exportSession(store: Store, project: Project, core: Core, id: string, mode: 'json' | 'md') {
  const data = snapshot(store, project, core, id,mode==='json');
  const content = mode === 'md' ? markdown(data) : JSON.stringify(data);
  if (Buffer.byteLength(content) > sessionArchiveLimit) throw new Problem(413, 'session_archive_large');
  return content;
}

export function importSession(store: Store, project: string, core: Core, data: Record<string, unknown>) {
  if (data.format !== format || data.version !== 1 || (data.core !== 'daily' && data.core !== 'work') ||
      !Array.isArray(data.messages) || data.messages.length > sessionItemLimit || !Array.isArray(data.tasks) || data.tasks.length > sessionItemLimit) throw invalid();
  if (data.core !== core) throw new Problem(400, 'session_archive_core', data.core);
  if (core === 'daily' && data.tasks.length) throw invalid();
  const title = required(data.title,150);
  const messages = data.messages.map(archiveMessage);
  const tasks = data.tasks.map(value => {
    const task = record(value);
    if (typeof task.done !== 'boolean') throw invalid();
    return { text: required(task.text,400), done: task.done };
  });
  return store.restoreSession(project,title,messages,tasks);
}
