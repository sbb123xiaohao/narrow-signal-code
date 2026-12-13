import { randomUUID } from 'node:crypto';
import { Problem, nonempty, str } from '../shared/contracts.js';
import type { ChatMessage, ContextUsage, Core, DocumentPart, Project } from '../shared/contracts.js';
import { sessionArchiveLimit } from '../shared/session-archive.js';
import { attachments } from './assistant.js';
import { FILE_LIMIT } from './files.js';
import type { Store } from './store.js';
import { readCache } from '../shared/cache-usage.js';

const format = 'nuvora-session';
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
  const projectFile = (item: Record<string, unknown>) => item.type === 'text' && typeof item.name === 'string' && item.name.startsWith('workspace/');
  const files = items.filter(projectFile);
  if (files.length > 12) throw invalid();
  const uploads = attachments(items.filter(item => !projectFile(item)));
  let next = 0;
  return items.map(item => {
    if (!projectFile(item)) return uploads[next++];
    const name = nonempty(item.name, 510, 'session_archive_invalid');
    const data = str(item.data, FILE_LIMIT, 'session_archive_invalid');
    if (Buffer.byteLength(data) > FILE_LIMIT || data.includes('\0')) throw invalid();
    return { name, type: 'text', data };
  });
}

function archiveMessage(value: unknown): ArchivedMessage {
  const raw = record(value);
  const { role, created, cost } = raw;
  if ((role !== 'user' && role !== 'assistant') || typeof created !== 'number' || !Number.isSafeInteger(created) ||
      Math.abs(created) > 8.64e15 || (cost != null && (typeof cost !== 'number' || !Number.isFinite(cost) || cost < 0))) throw invalid();
  const origin = raw.origin == null ? undefined : nonempty(raw.origin, 80, 'session_archive_invalid');
  const input=count(raw.input),cache=readCache(raw.cache,input);
  return {
    role, created, origin,
    text: str(raw.text, 500_000, 'session_archive_invalid'),
    parts: parts(raw.parts),
    input, output: count(raw.output), cost: cost ?? null, cache,
    model: raw.model == null ? null : str(raw.model, 160, 'session_archive_invalid'),
    duration: count(raw.duration), contextUsage: context(raw.contextUsage),
  };
}

function snapshot(store: Store, project: Project, core: Core, id: string): Snapshot {
  const session = store.getSession(project.id, id);
  const storage = store.db.prepare(`SELECT count(*) AS messages,
    coalesce(sum(length(cast(coalesce(text,'') AS blob))+length(cast(parts AS blob))),0) AS bytes
    FROM messages WHERE session=?`).get(id)!;
  const tasks = store.tasks(id);
  if (Number(storage.messages) > 5000 || Number(storage.bytes) > sessionArchiveLimit || tasks.length > 5000)
    throw new Problem(413, 'session_archive_large');
  return {
    format, version: 1, core,
    title: (session.title.trim() || project.name.trim() || 'Narrow Signal').slice(0, 150),
    messages: store.history(id, true, false, true).map(m => ({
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
  const data = snapshot(store, project, core, id);
  const content = mode === 'md' ? markdown(data) : JSON.stringify(data);
  if (Buffer.byteLength(content) > sessionArchiveLimit) throw new Problem(413, 'session_archive_large');
  return content;
}

export function importSession(store: Store, project: string, core: Core, data: Record<string, unknown>) {
  if (data.format !== format || data.version !== 1 || (data.core !== 'daily' && data.core !== 'work') ||
      !Array.isArray(data.messages) || data.messages.length > 5000 || !Array.isArray(data.tasks) || data.tasks.length > 5000) throw invalid();
  if (data.core !== core) throw new Problem(400, 'session_archive_core', data.core);
  if (core === 'daily' && data.tasks.length) throw invalid();
  const title = nonempty(data.title, 150, 'session_archive_invalid');
  const messages = data.messages.map(archiveMessage);
  const tasks = data.tasks.map(value => {
    const task = record(value);
    if (typeof task.done !== 'boolean') throw invalid();
    return { text: nonempty(task.text, 400, 'session_archive_invalid'), done: task.done };
  });
  return store.tx(() => {
    const id = store.session(project, title);
    for (const message of messages) store.message({ ...message, id: randomUUID(), session: id });
    for (const task of tasks) store.addTask(id, task.text, task.done);
    return { id };
  });
}
