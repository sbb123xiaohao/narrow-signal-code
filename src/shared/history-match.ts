export const foldHistory = (text: string) => text.normalize('NFC').toLowerCase();

// SQLite searches folded text. Map offsets back to the original snapshot,
// including decomposed accents and letters that expand when lowercased.
export function indexHistory(text: string) {
  const folded = foldHistory(text);
  let starts: Uint32Array | undefined, ends: Uint32Array | undefined;
  if (folded.length !== text.length || text !== text.normalize('NFC')) {
    starts = new Uint32Array(folded.length);
    ends = new Uint32Array(folded.length);
    let cursor = 0;
    for (const { segment, index } of new Intl.Segmenter().segment(text)) {
      const next = cursor + foldHistory(segment).length;
      starts.fill(index, cursor, next);
      ends.fill(index + segment.length, cursor, next);
      cursor = next;
    }
  }
  return function find(query: string, firstOnly = false) {
    const term = foldHistory(query);
    const offsets = new Uint32Array(!term ? 0 : firstOnly ? 1 : Math.floor(folded.length / term.length));
    let length = 0, offset = 0;
    while (length < offsets.length) {
      const next = folded.indexOf(term, offset);
      if (next < 0) break;
      offsets[length++] = next;
      offset = next + term.length;
    }
    return {
      length,
      at(position: number) {
        if (position < 0 || position >= length) return;
        const start = offsets[position], end = start + term.length;
        return { start: starts?.[start] ?? start, end: ends?.[end - 1] ?? end };
      },
    };
  };
}
