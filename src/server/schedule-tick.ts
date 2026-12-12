import path from 'node:path';
import os from 'node:os';
import { openWorkspace } from './workspace-runtime.js';
import type { WorkspaceLease } from './workspace-runtime.js';
import { ReminderScheduler } from './reminders.js';
import type { NativeReminders } from './reminders.js';
import { ScheduledMessages } from './scheduled-messages.js';
import { createCoreServices } from './core-runtime.js';
import type { Core } from '../shared/contracts.js';
import type { ModelVault } from './model-vault.js';
import { ChatGptPlan } from './chatgpt-plan.js';
import type { ChatGptProtection } from './chatgpt-plan-store.js';

export function workspaceHome() {
  return path.resolve(process.env.NUVORA_HOME ?? path.join(os.homedir(),'.nuvora-code'));
}

export async function scheduleTick(dir: string, native?: NativeReminders, vault?: ModelVault, lease?: WorkspaceLease, protection?: ChatGptProtection) {
  const workspace=await openWorkspace(dir,lease);
  const {work,daily}=workspace;
  const chatGpt = new ChatGptPlan(workspace.dir, protection);
  try {
    const stores = { work, daily };
    const enabled:Core[] = (['daily','work'] as const).filter(core=>stores[core].kv('backgroundSchedules',false));
    if (!enabled.length) return;
    const reminders = new ReminderScheduler(stores,native);
    const schedules = new ScheduledMessages(createCoreServices(stores,vault),chatGpt);
    try { await Promise.all([reminders.check(enabled),schedules.check(enabled)]); }
    finally { await Promise.all([reminders.close(),schedules.close()]); }
  } finally { chatGpt.close(); workspace.close(); }
}
