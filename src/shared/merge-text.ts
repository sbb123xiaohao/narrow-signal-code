import { lineDiff, sourceLines } from './line-diff.js';

// Each fragment starts at a logical line boundary. If a CR-only line meets
// an LF-only blank line, plain concatenation turns two breaks into one CRLF.
export function joinMergeLines(lines: string[]) {
  let endsInCR = false;
  return lines.map(line => {
    if (!line) return '';
    const split = endsInCR && line.startsWith('\n');
    endsInCR = line.endsWith('\r');
    return split ? '\r' + line : line;
  }).join('');
}

// Textarea values always use LF. Match unchanged lines first, then reuse the
// endings of replaced lines and the nearest local ending for inserted lines.
export function restoreNewlines(value: string, template: string, fallback = '\n') {
  const normalized = template.replace(/\r\n?/g, '\n');
  if (value === normalized) return template;
  if (!value.includes('\n')) return value;
  const endings = template.match(/\r\n?|\n/g) ?? [];
  const first = endings[0] ?? fallback;
  if (endings.every(ending => ending === first)) return value.replaceAll('\n', first);

  const original = sourceLines(template);
  const rows = lineDiff(normalized, value);
  const result: string[] = [];
  function replace(start: number, count: number, inserted: string[]) {
    for (let i = 0; i < inserted.length; i++) {
      const text = inserted[i];
      const index = start + Math.min(i, count - 1);
      const ending = endings[index] ?? endings[index - 1] ?? first;
      result.push(text.endsWith('\n') ? text.slice(0, -1) + ending : text);
    }
  }
  if (!rows) {
    // A large rewrite can exceed the diff budget. Keep both unchanged ends.
    const before = sourceLines(normalized), after = sourceLines(value);
    let start = 0, suffix = 0;
    const length = Math.min(before.length, after.length);
    while (start < length && before[start] === after[start]) start++;
    while (suffix < length - start && before.at(-1 - suffix) === after.at(-1 - suffix)) suffix++;
    replace(start, original.length - start - suffix, after.slice(start, after.length - suffix));
    return joinMergeLines([original.slice(0, start).join(''), joinMergeLines(result), original.slice(original.length - suffix).join('')]);
  }
  let cursor = 0;
  for (let i = 0; i < rows.length;) {
    if (rows[i].kind === 'same') {
      result.push(original[cursor++]);
      i++;
      continue;
    }
    const start = cursor, added: string[] = [];
    while (i < rows.length && rows[i].kind !== 'same') {
      const row = rows[i++];
      if (row.kind === 'remove') cursor++;
      else added.push(row.text);
    }
    replace(start, cursor - start, added);
  }
  return joinMergeLines(result);
}
