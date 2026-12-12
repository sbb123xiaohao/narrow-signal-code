import type { Mode, Overview, Project, SessionView, WorkspaceBoot } from '../shared/contracts.js';
export type { UIProvider, WorkspaceBoot } from '../shared/contracts.js';

interface WorkspaceReader {
  boot(): WorkspaceBoot | undefined;
  overview(): Overview | undefined;
  view(): SessionView | undefined;
  mode(): Mode;
  skillIds(): readonly string[];
  pluginIds(): readonly string[];
  mountShortcutSettings(content: HTMLElement): () => void;
  mountPermissionSettings(content: HTMLElement): () => void;
  mountChatGptPlan(content: HTMLElement): () => void;
}

let reader: WorkspaceReader | undefined;

export function connectWorkspace(value: WorkspaceReader) {
  reader = value;
  return () => { if (reader === value) reader = undefined; };
}

export function workspace() {
  if (!reader) throw new Error('The workspace has not mounted.');
  return reader;
}

export const getBoot = () => workspace().boot()!;
export function getProject(): Project {
  const project = getBoot().project;
  if (!project) throw new Error('project_required');
  return project;
}
export const getView = () => workspace().view()!;
export const getOver = () => workspace().overview()!;
export const provider = () => getBoot().settings.providers.find(p => p.id === getBoot().settings.active)!;
