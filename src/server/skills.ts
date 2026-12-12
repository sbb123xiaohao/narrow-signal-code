import fs from 'node:fs';
import path from 'node:path';
import { Problem, skillFitsMode, skillSelectionLimit } from '../shared/contracts.js';
import type { Mode, Skill, SkillSummary } from '../shared/contracts.js';
import type { InstalledPlugin } from '../shared/plugins.js';
import { digest } from './files.js';
import type { Plugins } from './plugins.js';
import type { Store } from './store.js';

const skillBytes = 32_768;
const metadataBytes = 4_096;
const projectFolders = ['.nuvora/skills', '.dsh/skills', '.opencode/skills', '.agents/skills', 'skills'];

function metadata(text: string, source: string) {
  const header = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  const frontmatter = header?.[1] ?? '';
  const bodyStart = header?.[0].length ?? 0;
  const fallback = path.posix.basename(source) !== 'SKILL.md'
    ? path.posix.basename(source, '.md')
    : path.posix.basename(path.posix.dirname(source));
  const title = /^name:[ \t]*(.+?)[ \t]*$/m.exec(frontmatter)?.[1]
    ?? /^#[ \t]+([^\r\n]+)/m.exec(text.slice(bodyStart))?.[1]
    ?? fallback;
  const unquote = (value: string) => value.trim().replace(/^['"]|['"]$/g, '').trim();
  const name = unquote(title).slice(0, 70);
  if (!name) throw new Problem(400, 'invalid_skill');
  const descriptionField = /^description:[ \t]*([^\r\n]*)(?:\r?\n|$)((?:[ \t]+[^\r\n]*(?:\r?\n|$))*)/m.exec(frontmatter);
  const value = descriptionField?.[1].trim() ?? '';
  const description = unquote(/^[|>][-+]?$/.test(value) ? descriptionField![2] : value)
    .replace(/\s+/g, ' ').slice(0, 320);
  const summary: SkillSummary = {
    id: digest(source).slice(0, 24), name, source, ...(description ? { description } : {}),
  };
  return { summary, bodyStart };
}

export function parseSkill(markdown: string, source: string): Skill {
  if (Buffer.byteLength(markdown) > skillBytes || markdown.includes('\0') || !markdown.trim()) {
    throw new Problem(400, 'invalid_skill');
  }
  const text = markdown.replace(/^\uFEFF/, '');
  const { summary, bodyStart } = metadata(text, source);
  return { ...summary, body: text.slice(bodyStart).trim() || summary.name };
}

function projectSkillSources(root?: string) {
  if (!root) return [];
  const sources: string[] = [];
  for (const folder of projectFolders) {
    const directory = path.join(root, folder);
    try {
      if (fs.realpathSync(directory) !== directory) continue;
      const entries = fs.readdirSync(directory, { withFileTypes: true })
        .sort((a, b) => a.name.localeCompare(b.name, 'en'));
      for (const item of entries.slice(0, 100)) {
        if (item.isDirectory()) sources.push(folder + '/' + item.name + '/SKILL.md');
        else if (['.nuvora/skills', '.dsh/skills'].includes(folder) && item.isFile() && item.name.endsWith('.md')) {
          sources.push(folder + '/' + item.name);
        }
      }
    } catch { /* Missing or unreadable directories are omitted. */ }
  }
  return sources;
}

function readProjectSkill(root: string, source: string, limit: number) {
  const full = path.join(root, source);
  try {
    if (fs.realpathSync(full) !== full) return;
    const stat = fs.lstatSync(full);
    if (!stat.isFile() || stat.size === 0 || stat.size > skillBytes) return;
    const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
    const fd = fs.openSync(full, O_RDONLY | (O_NOFOLLOW ?? 0) | (O_NONBLOCK ?? 0));
    try {
      const actual = fs.fstatSync(fd);
      if (!actual.isFile() || actual.dev !== stat.dev || actual.ino !== stat.ino || actual.size > skillBytes) return;
      const bytes = Buffer.alloc(limit + 1);
      let length = 0;
      while (length < bytes.length) {
        const count = fs.readSync(fd, bytes, length, bytes.length - length, null);
        if (!count) break;
        length += count;
      }
      if (length > skillBytes || bytes.subarray(0, length).includes(0)) return;
      return new TextDecoder('utf-8', { fatal: true }).decode(
        bytes.subarray(0, Math.min(length, limit)), { stream: length > limit },
      );
    } finally { fs.closeSync(fd); }
  } catch { /* Ignore unavailable skill files. */ }
}

function registeredSkills(store: Store, project: string, plugins: InstalledPlugin[]): Skill[] {
  return [...store.skills(project), ...plugins.flatMap(plugin => {
    if (!plugin.enabled) return [];
    return (plugin.manifest.skills ?? []).map(skill => {
      const source = 'plugin/' + plugin.manifest.id + '/' + skill.id;
      return { ...skill, source, modes: plugin.manifest.modes, id: digest(source + '\0' + plugin.revision).slice(0, 24) };
    });
  })];
}

export function listSkills(store: Store, project: string, plugins: InstalledPlugin[], root?: string): SkillSummary[] {
  const skills = registeredSkills(store, project, plugins).map(({ body, ...summary }) => summary);
  if (!root) return skills;
  for (const source of projectSkillSources(root)) {
    const prefix = readProjectSkill(root, source, metadataBytes);
    if (!prefix) continue;
    try { skills.push(metadata(prefix, source).summary); }
    catch { /* Skip malformed metadata. */ }
  }
  return skills;
}

export function selectedSkills(store: Store, plugins: Plugins, project: string, mode: Mode, ids: unknown, root?: string) {
  if (ids === undefined || ids === null) return [];
  if (!Array.isArray(ids) || ids.length > skillSelectionLimit || ids.some(id => typeof id !== 'string')) {
    throw new Problem(400, 'invalid_input');
  }
  if (!ids.length) return [];
  const registered = new Map(registeredSkills(store, project, plugins.list(project)).map(skill => [skill.id, skill]));
  const sources = new Map(projectSkillSources(root).map(source => [digest(source).slice(0, 24), source]));
  return [...new Set<string>(ids)].map(id => {
    let skill = registered.get(id);
    const source = sources.get(id);
    if (!skill && root && source) {
      const text = readProjectSkill(root, source, skillBytes);
      if (text?.trim()) skill = parseSkill(text, source);
    }
    if (!skill || !skillFitsMode(skill, mode)) throw new Problem(404, 'skill_missing');
    return 'User-selected skill ' + JSON.stringify(skill.name) + ':\n' + skill.body;
  });
}
