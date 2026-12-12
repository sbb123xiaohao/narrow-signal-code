import { Problem, nonempty, str } from '../shared/contracts.js';
import type { Edit, MergeConflict, MergePreview } from '../shared/contracts.js';
import { lineDiff, sourceLines } from '../shared/line-diff.js';
import { digest, FILE_LIMIT, readSource } from './files.js';

type Change = { start: number; end: number; replacement: string[]; side: 'disk' | 'proposal' };

function changes(original: string, updated: string, side: Change['side']) {
  const diff = lineDiff(original, updated);
  if (!diff) return null;
  const hunks: Change[] = [];
  let line = 0;
  let hunk: Change | undefined;
  for (const item of diff) {
    if (item.kind === 'same') {
      line++;
      hunk = undefined;
      continue;
    }
    if (!hunk) {
      hunk = { start: line, end: line, replacement: [], side };
      hunks.push(hunk);
    }
    if (item.kind === 'remove') hunk.end = ++line;
    else hunk.replacement.push(item.text);
  }
  return hunks;
}

function applyChanges(lines: string[], start: number, end: number, hunks: Change[]) {
  let cursor = start;
  const chunks: string[] = [];
  for (const hunk of hunks) {
    chunks.push(lines.slice(cursor, hunk.start).join(''), hunk.replacement.join(''));
    cursor = hunk.end;
  }
  chunks.push(lines.slice(cursor, end).join(''));
  return chunks.join('');
}

export function mergeText(base: string, disk: string, proposal: string): (string | MergeConflict)[] {
  if (disk === base) return [proposal];
  if (proposal === base || disk === proposal) return [disk];
  const diskChanges = changes(base, disk, 'disk');
  const proposedChanges = changes(base, proposal, 'proposal');
  if (!diskChanges || !proposedChanges) return [{ line: 1, base, disk, proposal }];

  const lines = sourceLines(base);
  const hunks = [...diskChanges, ...proposedChanges].sort((a, b) => a.start - b.start || a.end - b.end);
  const segments: (string | MergeConflict)[] = [];
  let cursor = 0;
  for (let index = 0; index < hunks.length;) {
    const first = hunks[index];
    const start = first.start;
    let end = first.end;
    const group = [first];
    // An adjacent insertion may already be part of the other side's replacement.
    // Treat that boundary as a conflict instead of duplicating inserted text.
    while (++index < hunks.length) {
      const next = hunks[index];
      const sharedBoundary = next.start === end && (start === end || next.start === next.end);
      if (next.start >= end && !sharedBoundary) break;
      group.push(next);
      end = Math.max(end, next.end);
    }
    if (start > cursor) segments.push(lines.slice(cursor, start).join(''));
    const original = lines.slice(start, end).join('');
    const onDisk = applyChanges(lines, start, end, group.filter(change => change.side === 'disk'));
    const suggested = applyChanges(lines, start, end, group.filter(change => change.side === 'proposal'));
    if (onDisk === suggested || suggested === original) segments.push(onDisk);
    else if (onDisk === original) segments.push(suggested);
    else segments.push({ line: start + 1, base: original, disk: onDisk, proposal: suggested });
    cursor = end;
  }
  if (cursor < lines.length) segments.push(lines.slice(cursor).join(''));
  return segments;
}

function mergeRevision(root: string, edit: Edit) {
  if (edit.status !== 'pending') throw new Problem(409, 'changed');
  const original = edit.before;
  const disk = readSource(root, edit.path, true);
  const proposed = edit.after;
  if (original === null || proposed === null || disk === null) throw new Problem(409, 'merge_unavailable', edit.path);
  const revision = digest(JSON.stringify([edit.id, edit.path, original, edit.after, disk]));
  return { original, proposed, disk, revision };
}

export function previewMerge(root: string, edit: Edit): MergePreview {
  const { original, proposed, disk, revision } = mergeRevision(root, edit);
  return { path: edit.path, disk, revision, segments: mergeText(original, disk, proposed) };
}

export function resolveMerge(root: string, edit: Edit, body: Record<string, unknown>): Edit {
  const { disk, revision } = mergeRevision(root, edit);
  if (nonempty(body.revision, 64) !== revision) throw new Problem(409, 'merge_stale', edit.path);
  const after = str(body.content, FILE_LIMIT, 'merge_content');
  if (after.includes('\0') || Buffer.byteLength(after) > FILE_LIMIT) throw new Problem(400, 'merge_content');
  return { ...edit, before: disk, after };
}
