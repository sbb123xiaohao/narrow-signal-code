type Line = { kind: 'same' | 'add' | 'remove'; text: string };
export const sourceLines = (text: string) => text.match(/[^\r\n]*(?:\r\n?|\n)|[^\r\n]+$/g) ?? [];

export function lineDiff(original: string, proposed: string): Line[] | null {
  const before = sourceLines(original);
  const after = sourceLines(proposed);
  if (!before.length) return after.map(text => ({ kind: 'add', text }));
  if (!after.length) return before.map(text => ({ kind: 'remove', text }));

  // Retain the frontier of each Myers pass to recover the additions and removals.
  // Limit work so a substantially rewritten file can fall back to the full text.
  const limit = Math.min(384, before.length + after.length);
  const center = limit + 1;
  const frontier = new Int32Array(center * 2 + 1);
  const trace: Int32Array[] = [];
  const down = (positions: Int32Array, diagonal: number, distance: number) =>
    diagonal === -distance ||
    (diagonal !== distance && positions[center + diagonal - 1] < positions[center + diagonal + 1]);
  let matches = 0;
  for (let distance = 0; distance <= limit; distance++) {
    trace.push(frontier.slice());
    for (let diagonal = -distance; diagonal <= distance; diagonal += 2) {
      const index = center + diagonal;
      let left = down(frontier, diagonal, distance) ? frontier[index + 1] : frontier[index - 1] + 1;
      let right = left - diagonal;
      while (left < before.length && right < after.length && before[left] === after[right]) {
        left++;
        right++;
        if (++matches > 1_000_000) return null;
      }
      frontier[index] = left;
      if (left >= before.length && right >= after.length) {
        const lines: Line[] = [];
        for (let step = distance; step >= 0; step--) {
          const prior = trace[step];
          const diagonal = left - right;
          const from = diagonal + (down(prior, diagonal, step) ? 1 : -1);
          const oldLeft = prior[center + from];
          const oldRight = oldLeft - from;
          while (left > oldLeft && right > oldRight) {
            lines.push({ kind: 'same', text: before[--left] });
            right--;
          }
          if (step && left === oldLeft) lines.push({ kind: 'add', text: after[--right] });
          else if (step) lines.push({ kind: 'remove', text: before[--left] });
        }
        return lines.reverse();
      }
    }
  }
  return null;
}
