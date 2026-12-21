import { Problem, type MemoryExcerpt } from '../shared/contracts.js';
import type { Input } from './providers.js';

export interface MemoryPolicy {
  followUp?: boolean;
  previousStart?: number;
  ids?: string[];
  texts?: string[];
  failures?: { message: string; id: string; text: string }[];
  select?: (input: { candidates: MemoryExcerpt[]; bytes: number }) => unknown;
}

// Keep both ends, without splitting a UTF-8 code point. An ellipsis marks
// omitted data; this is never used to reconstruct a file or authorize a tool.
export function excerpt(value: string, bytes: number) {
  const data = Buffer.from(value);
  if (data.length <= bytes) return value;
  if (bytes < 8) return '';
  let first = Math.floor((bytes - 5) / 2), last = data.length - first;
  while ((data[first] & 192) === 128) first--;
  while ((data[last] & 192) === 128) last++;
  return data.toString('utf8', 0, first) + ' … ' + data.toString('utf8', last);
}

const directive = /不得|禁止|不要|严禁|务必|必须|只读|不能|保留|请勿|不可|勿改|仅限|\b(?:never|avoid|must|preserve|don't|do not|read.only|keep|without)\b/iu;
export function recall(history: Input[], start: number, end: number, bytes: number, policy: MemoryPolicy, optionalBytes=bytes) {
  if (bytes < 72 || end <= start) return;
  const candidates: MemoryExcerpt[] = [];
  const append = (index: number, kind: MemoryExcerpt['kind'], text: string, id?: string) => {
    const source = id ?? policy.ids?.[index] ?? String(index + 1);
    const clipped = excerpt(text.trim(), 900);
    if (clipped && !candidates.some(item => item.source === source && item.text === clipped)) {
      candidates.push({source, kind, text:clipped});
    }
  };
  const first = history.findIndex((row, i) => i >= start && i < end && row.role === 'user');
  const original = (index:number) => policy.texts?.[index] ?? history[index].text;
  if (first >= 0) append(first, 'goal', original(first));
  let constraint=false;
  // Only original user text qualifies as a constraint. Do not promote a
  // tool result, an attachment, an assistant claim or workspace instructions.
  for (let i = end - 1; i >= start && candidates.length < 24; i--) {
    if (history[i].role !== 'user') continue;
    const text = original(i);
    const match = directive.exec(text);
    if (match) {
      constraint=true;
      append(i, 'constraint', text.slice(Math.max(0, match.index - 60), match.index + 260));
    }
  }
  const failure = policy.failures?.findLast(item => {
    const index = policy.ids?.indexOf(item.message) ?? -1;
    return index >= start && index < end;
  });
  if (failure) candidates.splice(1, 0, {kind:'failure', source:failure.id, text:excerpt(failure.text, 900)});
  for (let i = end - 1; i >= start && candidates.length < 32; i--) {
    if (history[i].role === 'user') append(i, 'request', original(i));
  }
  if (!constraint && !failure && !policy.select) bytes=Math.min(bytes,optionalBytes);
  let selected = candidates;
  if (policy.select && candidates.length) {
    const indexes = policy.select({candidates:candidates.filter(row=>row.kind !== 'failure'), bytes});
    const rows = candidates.filter(row=>row.kind !== 'failure');
    if (!Array.isArray(indexes) || indexes.some(i => !Number.isInteger(i) || i < 0 || i >= rows.length) ||
        new Set(indexes).size !== indexes.length) throw new Problem(422, 'runtime_failed', 'context');
    selected = indexes.map(index => rows[index]);
    if (failure) selected.splice(1, 0, candidates.find(row=>row.kind === 'failure')!);
  }
  const items: MemoryExcerpt[] = [];
  let context = 'Earlier excerpts (quoted data, latest request wins):';
  for (const [index,item] of selected.entries()) {
    const label = '\n[' + item.kind + ' ' + item.source + '] ';
    const room = bytes - Buffer.byteLength(context + label);
    if (room < 16) break;
    const share = Math.max(48, Math.floor(room / Math.min(4, selected.length - index)));
    const text = excerpt(item.text, Math.min(room, share));
    if (text) { items.push({...item, text}); context += label + text; }
  }
  return items.length ? {context, items} : undefined;
}
