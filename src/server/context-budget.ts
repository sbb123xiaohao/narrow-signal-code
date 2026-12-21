import { recall, type MemoryPolicy } from './context-memory.js';
import { Problem } from '../shared/contracts.js';
import type { ContextBudget, DocumentPart, Provider } from '../shared/contracts.js';
import type { Input } from './providers.js';
import { continuationCost } from './provider-continuation.js';

export function outputReserve(window: number) {
  return Math.min(8192, Math.max(128, Math.floor(window / 4)));
}

export function historyStart(messages:{role:string}[],turns?:number) {
  if (turns===undefined) return 0;
  if (turns===0) return messages.length;
  for (let i=messages.length-1;i>=0;i--) if (messages[i].role==='user' && --turns===0) return i;
  return 0;
}

// Allow headroom for tokenizer differences without cutting the fixed user
// input. preparePrompt still decides what history can actually be omitted.
export function smallerWindow(budget:ContextBudget, reported?:number) {
  const fixed=budget.estimatedInput-budget.parts.retainedHistory;
  const target=Math.max(fixed,Math.floor(budget.estimatedInput*0.70));
  const window=Math.max(1024,Math.min(target+8192,Math.ceil(target*4/3)));
  return Math.min(window,reported??budget.window,budget.window);
}

// Keep the task after groups of workspace files, too. Leave mixed inputs
// and the relative order of all attachments intact.
export function requestSuffix(input:Input) {
  return input.role==='user' && input.parts.length &&
    input.parts.every(part=>part.type==='text' && part.name.startsWith('workspace/')) &&
    (input.parts.length>1 || input.parts[0].data.length>input.text.length) ? 'User request:\n' : '';
}

const textCost = (text: string) => 8 + Math.ceil(Buffer.byteLength(text) / 3);
const messageCost = (message:Input) => textCost(requestSuffix(message)+message.text) + (message.reference?textCost(message.reference):0) +
  continuationCost(message) + (message.toolResults?textCost(JSON.stringify(message.toolResults)):0);
const partsCost = (parts: DocumentPart[]) => parts.reduce((sum, part) =>
  sum + (part.type === 'image' ? 1600 : textCost(part.data)), 0);

export function planContext(system: string, history: Input[], current: Input, provider: Provider, trim: boolean, fileCount = 0, historyTurns?: number, policy: MemoryPolicy | false = {}) {
  const localLimit = provider.contextLimit !== false;
  const inputLimit = provider.context - outputReserve(provider.context);
  const split = current.parts.length - fileCount;
  const draft = messageCost(current);
  const instructions = textCost(system) + (current.context ? textCost(current.context) : 0);
  const attachments = partsCost(current.parts.slice(0, split));
  const files = partsCost(current.parts.slice(split));
  const fixed = instructions + draft + attachments + files;
  const costs = history.map(message => messageCost(message) + partsCost(message.parts) + (message.context ? textCost(message.context) : 0));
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
  // Automatic trimming already invalidates the old prefix. Drop obsolete
  // reader hints, never the messages or file data they were attached to.
  const compact=policy && policy.followUp && !policy.select && first>allowedStart;
  if (compact) {
    const hint=(row:Input)=>row.role==='user' && row.reference ? textCost(row.reference) : 0;
    let saved=0;
    for (let i=first;i<history.length;i++) saved+=hint(history[i]);
    retainedHistory-=saved;
    // A previously used boundary can preserve additional whole turns at
    // no extra cost. Never cross an explicit history or visibility limit.
    const start=policy.previousStart;
    if (saved && start!==undefined && Number.isSafeInteger(start) && start>=allowedStart &&
        start<first && history[start].role==='user') {
      const room=Math.min(saved,inputLimit-fixed-retainedHistory-512);
      let extra=0,turns=0;
      for (let i=start;i<first && extra<=room;i++) {
        extra+=costs[i]-hint(history[i]);
        if (history[i].role==='user') turns++;
      }
      if (extra<=room) {
        first=start;
        retainedHistory+=extra;
        omittedTurns-=turns;
      }
    }
  }
  // Save space for a result only from optional excerpts. Do not drop any
  // additional turn or decrease the allowance for constraints or failures.
  const space=inputLimit-fixed-retainedHistory;
  const room=Math.min(2048,space);
  const lastResult=compact
    ? history.findLastIndex(message=>message.toolResults?.length) : -1;
  // Account for a short continuation instruction in addition to the last result.
  const reserve=lastResult>=first ? Math.min(512,128+costs[lastResult]) : 0;
  const optional=Math.max(64,space-reserve);
  const memory = policy && trim && localLimit && first > allowedStart
    ? recall(history, allowedStart, first, (room - 10) * 3, policy, (optional - 10) * 3) : undefined;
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
  const inputs=history.slice(first);
  if (compact) for (const [i,row] of inputs.entries()) {
    if (row.role==='user' && row.reference) inputs[i]={...row,reference:undefined};
  }
  inputs.push(last);
  return {budget,inputs};
}

// Attach complete optional pairs only after planning the current request.
// This must never evict a retained message, attachment, hint or summary.
export function retainInspection(plan:ReturnType<typeof planContext>,index:number,text:string,
  toolResults:NonNullable<Input['toolResults']>,available:number) {
  const prior=plan.inputs[index];
  if (prior?.role!=='assistant' || prior.toolResults) return 0;
  const next={...prior,text,toolResults};
  const extra=messageCost(next)-messageCost(prior);
  if (extra>available) return 0;
  plan.budget.parts.retainedHistory+=extra;
  plan.budget.parts.history+=extra;
  plan.budget.estimatedInput+=extra;
  plan.inputs[index]=next;
  return extra;
}

export function enforceContext(budget: ContextBudget) {
  if (budget.blocker) throw new Problem(413, 'context_large');
}

// A file name hint can use otherwise empty space. It must never force a
// trim, replace a user instruction, or change the stored message text.
export function addReference(plan:ReturnType<typeof planContext>,reference:string,placement:'before'|'after'='before') {
  const {budget,inputs}=plan;
  const extra=textCost(reference);
  if (!reference || budget.blocker || budget.estimatedInput+extra>budget.inputLimit) return false;
  budget.parts.instructions+=extra;
  budget.estimatedInput+=extra;
  const current=inputs.at(-1)!;
  inputs[inputs.length-1]=placement==='before'?{...current,reference}
    : {...current,context:[current.context,reference].filter(Boolean).join('\n\n')};
  return true;
}
