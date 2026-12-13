import { randomUUID } from 'node:crypto';
import { callsPerReplyLimit, Problem, str } from '../shared/contracts.js';
import { replay, selectTurnTools, type Turn } from './assistant.js';
import { describeTools } from './plugins.js';
import { chosenRuntime, componentObject } from './runtime-components.js';

export type AgentAction =
  | { action: 'model'; instruction?: string }
  | { action: 'reply'; text: string }
  | { action: 'tools'; text: string; calls: unknown[] };

export interface AgentStepResult {
  text: string;
  omitted: number;
  pluginBlocked: number;
  protocolErrors: number;
  blocked?: string[];
  review: boolean;
}

function readAction(value: Record<string, unknown>, step: number): AgentAction | undefined {
  const { action, instruction, text, calls } = value;
  if (action === 'stop' && step > 0) return;
  if (action === 'model' && (instruction === undefined || (typeof instruction === 'string' && instruction.length <= 8_000))) {
    return { action, instruction };
  }
  if (action === 'reply' && typeof text === 'string' && text.trim()) return { action, text };
  if (action === 'tools' && Array.isArray(calls) && calls.length && calls.length <= callsPerReplyLimit &&
      (text === undefined || typeof text === 'string')) return { action, text: text ?? '', calls };
  throw new Problem(422, 'runtime_failed', 'agentLoop');
}

// The provider chooses actions. Only the host can commit a step, authorize
// tools and advance through a review boundary. One client request owns the run.
export async function runAgentLoop(turn: Turn, execute: (step: Turn) => Promise<AgentStepResult>) {
  const { store, project, session, raw, plugins, signal, send } = turn;
  if (replay(store, session, raw, () => {})) {
    await plugins.runAutoAllowed(project, session.id, raw.id, signal);
    signal.throwIfAborted();
    send('done', { id: raw.id });
    return;
  }
  const provider = chosenRuntime(store, project.id, 'agentLoop');
  const maxSteps = provider ? provider.component.maxSteps ?? 4 : 1;
  let state: unknown = null;
  let previous: unknown = null;
  let last: AgentStepResult | undefined;
  for (let index = 0; index < maxSteps; index++) {
    signal.throwIfAborted();
    let action: AgentAction = { action: 'model' };
    const tools = selectTurnTools(turn);
    if (provider) {
      provider.assertCurrent();
      const plan = componentObject('agentLoop', provider.invoke({
        step: index, maxSteps, state, previous, mode: raw.mode, text: str(raw.text ?? '', 48_000),
        plugins: raw.pluginIds ?? [], tools: describeTools(tools), model: turn.provider.model,
      }));
      const next = readAction(plan, index);
      if (!next) break;
      action = next;
      state = plan.state ?? null;
    }
    const request = index === 0 ? raw : {
      ...raw, id: randomUUID(), attachments: [], toolResultId: undefined,
      text: 'Continue the current request using the recorded results of the previous step.',
    };
    if (index) send('step', { index });
    last = await execute({ ...turn, tools, raw: request, step: { index, action, assertCurrent: provider?.assertCurrent } });
    await plugins.runAutoAllowed(project, session.id, request.id, signal);
    signal.throwIfAborted();
    if (!provider || index + 1 === maxSteps || last.review || last.blocked?.length || last.pluginBlocked || last.protocolErrors) break;
    const pending = store.db.prepare(`SELECT 1 FROM plugin_calls WHERE message=? AND status IN ('pending','running')
      UNION ALL SELECT 1 FROM edits WHERE message=? AND status='pending' LIMIT 1`).get(request.id, request.id);
    if (pending) break;
    const receipts = plugins.receipts(session.id, raw.mode).filter(row => row.message === request.id).map(row => row.receipt);
    previous = { text: last.text, receipts };
  }
  send('done', { id: raw.id, omitted: last?.omitted, blocked: last?.blocked,
    pluginBlocked: last?.pluginBlocked, protocolErrors: last?.protocolErrors });
}
