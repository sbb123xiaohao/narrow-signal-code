// Progress frames describe observable events only. Never forward prompts, tool
// arguments, credentials, or a provider's internal reasoning to the indicator.
export const modelPhases = ['thinking', 'retrying', 'preparingTool'] as const;
export type ModelPhase = typeof modelPhases[number];
export const toolPhases = ['readingProject', 'searchingProject', 'searchingWeb', 'runningChecks', 'runningCommand', 'usingTool'] as const;
export type ToolPhase = typeof toolPhases[number];
export type ReplyPhase = ModelPhase | ToolPhase | 'answering' | 'stopping';

export function trailingProtocolBlocks(text: string) {
  const source = text.trimEnd();
  const blocks: { index: number; end: number; body: string }[] = [];
  let open: { marker: string; index: number; bodyStart: number; protocol: boolean } | undefined;
  for (const line of source.matchAll(/^ {0,3}(\x60{3,}|~{3,})([^\r\n]*)/gm)) {
    const [, marker, suffix] = line;
    if (open) {
      if (marker[0] !== open.marker[0] || marker.length < open.marker.length || suffix.trim()) continue;
      if (open.protocol) {
        const end = line.index + line[0].length;
        if (blocks.length && source.slice(blocks.at(-1)!.end, open.index).trim()) blocks.length = 0;
        blocks.push({index:open.index,end,body:source.slice(open.bodyStart,line.index)});
      }
      open = undefined;
      continue;
    }
    if (marker[0] === '\x60' && suffix.includes('\x60')) continue;
    open = { marker, index: line.index, bodyStart: line.index + line[0].length,
      protocol: suffix.trim().toLowerCase() === 'nuvora' };
  }
  const pending = open?.protocol
    ? blocks.length && !source.slice(blocks.at(-1)!.end, open.index).trim() ? blocks[0].index : open.index
    : undefined;
  return {blocks: blocks.at(-1)?.end === source.length ? blocks : [], unfinished: open?.protocol === true, pending};
}

// The definitive parser still runs on the server. During streaming, withhold
// an unfinished machine-readable tail but preserve literal examples in code.
export function previewReply(text: string) {
  if (!/nuvora/i.test(text)) return text;
  const {blocks, pending} = trailingProtocolBlocks(text);
  const at = blocks[0]?.index ?? pending;
  return at === undefined ? text : text.slice(0, at).trimEnd();
}
