import { Problem } from '../shared/contracts.js';
import { preparePrompt, recordTurn, replay, respond, scheduledReply } from './assistant.js';
import type { Prompt, ScheduledRequest, Turn, TurnRequest } from './assistant.js';

const persona='You are Narrow Signal Daily, a personal conversation assistant.';

export function dailyScheduledReply(request:ScheduledRequest) {
  return scheduledReply(request,persona);
}

function checkDaily(raw: Prompt) {
  if (raw.mode !== 'chat' || raw.files?.length || raw.taskId!==undefined) throw new Problem(400, 'core_mode');
}

function prepareDaily(turn: TurnRequest, preview: boolean) {
  const {project,store,session}=turn;
  return preparePrompt(turn, [
    persona,
    'Answer conversationally and focus on the current conversation. Do not edit files or create work tasks.',
    store.companionId(project.id)===session.id?'In this conversation you are the user’s Narrow Signal workspace companion. Keep a friendly, concise tone.':'',
  ], preview);
}

export function dailyContext(turn: TurnRequest) {
  checkDaily(turn.raw);
  return prepareDaily(turn,true).budget;
}

export async function dailyTurn(turn: Turn) {
  const {raw,store,session,send}=turn;
  checkDaily(raw);
  if (replay(store, session, raw, ()=>{})) {
    // The exchange can have committed before its auto-approved tools ran.
    await turn.plugins.runAutoAllowed(turn.project, session.id, raw.id, turn.signal);
    turn.signal.throwIfAborted();
    send('done',{id:raw.id});
    return;
  }
  const response = await respond(turn,prepareDaily(turn,false));
  const pluginBlocked = recordTurn(turn, response);
  await turn.plugins.runAutoAllowed(turn.project, session.id, raw.id, turn.signal);
  turn.signal.throwIfAborted();
  send('done', {id: raw.id, omitted: response.contextUsage.omittedMessages, pluginBlocked,
    protocolErrors: response.parsed.invalidBlocks});
}
