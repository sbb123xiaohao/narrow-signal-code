import { recall, type MemoryPolicy } from './context-memory.js';
import { Problem } from '../shared/contracts.js';
import type { ContextBudget, DocumentPart, Provider } from '../shared/contracts.js';
import type { Input } from './providers.js';

export function outputReserve(window: number) {
  return Math.min(8192, Math.max(128, Math.floor(window / 4)));
}

const textCost = (text: string) => 8 + Math.ceil(Buffer.byteLength(text) / 3);
const partsCost = (parts: DocumentPart[]) => parts.reduce((sum, part) =>
  sum + (part.type === 'image' ? 1600 : textCost(part.data)), 0);

export function planContext(system: string, history: Input[], current: Input, provider: Provider, trim: boolean, fileCount = 0, historyTurns?: number, policy: MemoryPolicy | false = {}) {
  const localLimit = provider.contextLimit !== false;
  const inputLimit = provider.context - outputReserve(provider.context);
  const split = current.parts.length - fileCount;
  const draft = textCost(current.text);
  const instructions = textCost(system) + (current.context ? textCost(current.context) : 0);
  const attachments = partsCost(current.parts.slice(0, split));
  const files = partsCost(current.parts.slice(split));
  const fixed = instructions + draft + attachments + files;
  const costs = history.map(message => textCost(message.text) + partsCost(message.parts) + (message.toolResults ? textCost(JSON.stringify(message.toolResults)) : 0) + (message.context ? textCost(message.context) : 0));
  const totalHistory = costs.reduce((sum, cost) => sum + cost, 0);
  let retainedHistory = totalHistory;
  let first = 0;
  let omittedTurns = 0;
  let allowedStart = 0;
  const turns = historyTurns === undefined ? 0 : history.filter(message => message.role === 'user').length;
  while (first < history.length && ((historyTurns !== undefined && (historyTurns === 0 || turns - omittedTurns > historyTurns)) ||
    (localLimit && trim && fixed <= inputLimit && fixed + retainedHistory > inputLimit))) {
    const excluded = historyTurns !== undefined && (historyTurns === 0 || turns - omittedTurns > historyTurns);
    if (history[first].role === 'user') omittedTurns++;
    // Keep each retained user message together with all replies that follow it.
    do { retainedHistory -= costs[first++]; }
    while (first < history.length && history[first].role === 'assistant');
    if (excluded) allowedStart = first;
  }
  // An explicit history policy is a visibility boundary. Only messages
  // actually dropped for space are candidates for local, extractive recall.
  const room = Math.min(2048, inputLimit - fixed - retainedHistory);
  const memory = policy && trim && localLimit && first > allowedStart
    ? recall(history, allowedStart, first, (room - 10) * 3, policy) : undefined;
  let last = current;
  let summary: ContextBudget['summary'];
  if (memory) {
    const prior = current.context ?? '';
    const context = [prior, memory.context].filter(Boolean).join('\n\n');
    const tokens = textCost(context) - (prior ? textCost(prior) : 0);
    retainedHistory += tokens;
    last = {...current, context};
    summary = {tokens, items:memory.items};
  }
  const estimatedInput = fixed + retainedHistory;
  const blocker = localLimit && estimatedInput > inputLimit
    ? fixed > inputLimit ? 'current' : 'history'
    : null;
  const budget: ContextBudget = {
    ...(summary ? {summary} : {}),
    model: provider.model, window: provider.context, inputLimit, localLimit, blocker,
    hasText: Boolean(current.text), estimatedInput, omittedTurns, omittedMessages: first,
    parts: { instructions, draft, attachments, files, history: totalHistory, retainedHistory },
  };
  return { budget, inputs: [...history.slice(first), last] };
}

export function enforceContext(budget: ContextBudget) {
  if (budget.blocker) throw new Problem(413, 'context_large');
}
