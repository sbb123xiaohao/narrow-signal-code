export function* numberedLines(text: string): Generator<[number, string]> {
  let start = 0, number = 1;
  for (const newline of text.matchAll(/\r\n?|\n/g)) {
    yield [number++, text.slice(start, newline.index)];
    start = newline.index + newline[0].length;
  }
  if (start < text.length) yield [number, text.slice(start)];
}

// Match positions belong to the search string, which can be longer than
// the source after lowercasing. Return complete characters in the original.
export function sourceRange(display: string, searchable: string, start: number, end: number) {
  if (searchable.length !== display.length) {
    let offset = 0, from = 0, to = 0;
    for (const character of display) {
      if (offset >= end) break;
      offset += character.toLowerCase().length;
      if (offset <= start) from += character.length;
      to += character.length;
    }
    start = from;
    end = to;
  }
  if (start > 0 && /[\uDC00-\uDFFF]/.test(display.charAt(start))) start--;
  if (/[\uDC00-\uDFFF]/.test(display.charAt(end))) end++;
  return {start, end};
}
