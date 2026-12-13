import { Problem } from '../shared/contracts.js';
import { preparePrompt, recordTurn, respond, scheduledReply } from './assistant.js';
import { runAgentLoop } from './agent-loop.js';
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
  checkDaily(turn.raw);
  return runAgentLoop(turn, async step => {
    const response = await respond(step,prepareDaily(step,false));
    const pluginBlocked = recordTurn(step, response);
    return { text: response.parsed.text, omitted: response.contextUsage.omittedMessages, pluginBlocked,
      protocolErrors: response.parsed.invalidBlocks, review: false };
  });
}
