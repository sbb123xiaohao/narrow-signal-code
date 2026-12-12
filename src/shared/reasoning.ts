import { reasoningEfforts, type Kind, type Provider, type ReasoningEffort, type ReasoningLevel } from './contracts.js';

type Model = Pick<Provider,'kind'|'model'|'supportedEfforts'>;
const standard: ReasoningLevel[] = ['low','medium','high'];
const extended: ReasoningLevel[] = [...standard,'xhigh'];
const full: ReasoningLevel[] = [...extended,'max'];
const levels = reasoningEfforts.filter((value): value is ReasoningLevel => value !== 'default');

// A catalog can list level names or descriptors. Only pass recognized values to the UI.
export function advertisedEfforts(item: Record<string,unknown>): ReasoningLevel[] | undefined {
  const list = item.supported_reasoning_levels ?? item.supported_reasoning_efforts ?? item.reasoning_efforts;
  if (!Array.isArray(list)) return;
  const names = new Set(list.slice(0,32).map(entry => typeof entry === 'string' ? entry : entry?.effort ?? entry?.level));
  const found = levels.filter(level => names.has(level));
  if (!list.length || found.length) return found;
}

export function validEfforts(value: unknown): value is ReasoningLevel[] {
  return Array.isArray(value) && value.length <= levels.length && new Set(value).size === value.length &&
    value.every(level => levels.includes(level));
}

function inferredLevels(kind: Kind, model: string): ReasoningLevel[] {
  const id = model.trim().toLowerCase().split('/').pop()!.replace(/-\d{4}-?\d{2}-?\d{2}$/, '')
    .replace(/^gpt-([56])-(\d)(?=-|$)/,'gpt-$1.$2').replace(/^claude-(\w+)-(\d)\.(\d)/,'claude-$1-$2-$3');
  if (kind === 'anthropic' || id.startsWith('claude-')) {
    if (/^claude-(opus|sonnet)-4-6\b/.test(id)) return [...standard,'max'];
    if (/^claude-.*-(?:3|4-[015])\b/.test(id)) return standard;
    return full;
  }
  if (/^gpt-6(?:\.\d+)?-(?:astra|sol)\b/.test(id) && id !== 'gpt-6-sol') return full;
  if (/^gpt-(?:6|5\.6)\b/.test(id)) return ['none',...full];
  if (/^gpt-5(?:\.\d+)?-codex\b/.test(id)) return /^gpt-5(?:\.1)?-codex(?:-mini)?$/.test(id) ? standard : extended;
  if (/^gpt-5\.[245]-pro\b/.test(id)) return ['medium','high','xhigh'];
  if (/^gpt-5\.[2345]\b/.test(id)) return ['none',...extended];
  if (/^gpt-5\.1\b/.test(id)) return ['none',...standard];
  if (id === 'gpt-5-pro') return ['high'];
  if (/^gpt-5(?:-mini|-nano)?$/.test(id)) return ['minimal',...standard];
  if (/^o[134](?:-|$)/.test(id)) return standard;
  if (/^gpt-(?:3\.5|4)(?:[o.-]|$)/.test(id)) return [];
  // Custom model names may be aliases. Leave the protocol's levels available.
  return levels;
}

export function effortOptions(p: Model): ReasoningEffort[] {
  if (p.kind === 'opencode') return ['default'];
  const supported = p.supportedEfforts ?? inferredLevels(p.kind,p.model);
  const protocol = p.kind === 'anthropic' ? full : levels;
  return ['default', ...protocol.filter(level => supported.includes(level))];
}

export function selectedEffort(p: Model & Pick<Provider,'effort'>): ReasoningEffort {
  return p.effort && effortOptions(p).includes(p.effort) ? p.effort : 'default';
}
