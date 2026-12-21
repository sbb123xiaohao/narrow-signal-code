import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { Problem, nonempty, str, type Core, type Project } from '../shared/contracts.js';
import {
  permissionDecisions,
  permissionTargetLimit,
  redactSensitiveText,
  type AuditDecision,
  type ApprovalMode,
  type IsolationBackendStatus,
  type PermissionAuditEntry,
  type PermissionCapabilitySummary,
  type PermissionDecision,
  type PermissionRule,
  type PermissionSnapshot,
  type PermissionSource,
  type ProjectPolicyReview,
  type ProjectPolicyRuleDraft,
  type SessionPermissionGrant,
} from '../shared/permissions.js';
import type { Store } from './store.js';
import type { PluginArguments } from '../shared/plugins.js';
import { buildIsolationSnapshot } from './isolation.js';
import { approvalPolicy } from './runtime-components.js';

interface RuleRow {
  id: string;
  core: Core;
  project: string;
  plugin: string;
  tool: string;
  target: string;
  decision: PermissionDecision;
  source: PermissionSource;
  created_at: number;
  updated_at: number;
}

interface GrantRow {
  id: string;
  core: Core;
  project: string;
  session: string;
  plugin: string;
  tool: string;
  target: string;
  decision: 'allow';
  source: 'session';
  expires_at: number | null;
  created_at: number;
}

interface ToolPermissionTarget {
  project: string;
  session: string;
  plugin: string;
  tool: string;
  target: string;
  revision: string;
  gatewayRevision?: string | null;
  executorRevision?: string | null;
}

// A grant for a replacement must never authorize the original tool or
// another executor. The effective revision also pins injected services.
export function grantTargetFor(target: string, executorRevision?: string | null) {
  if (!executorRevision) return target;
  const prefix = 'executor:' + executorRevision + ' ';
  if (prefix.length + target.length <= permissionTargetLimit) return prefix + target;
  return prefix + 'sha256:' + createHash('sha256').update(target).digest('hex');
}

interface AuditRow {
  id: string;
  core: Core;
  project: string;
  session: string | null;
  plugin: string;
  tool: string;
  action: string;
  target: string;
  decision: AuditDecision;
  effective_scope: string;
  source: PermissionSource;
  created_at: number;
}

const projectPolicyRelPath = '.nuvora/permissions.json';
const defaultGrantTtlMs = 2 * 60 * 60 * 1000;

function readRule(row: RuleRow): PermissionRule {
  return {
    id: row.id,
    core: row.core,
    project: row.project,
    plugin: row.plugin,
    tool: row.tool,
    target: row.target,
    decision: row.decision,
    source: row.source,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function readGrant(row: GrantRow): SessionPermissionGrant {
  return {
    id: row.id,
    core: row.core,
    project: row.project,
    session: row.session,
    plugin: row.plugin,
    tool: row.tool,
    target: row.target,
    decision: row.decision,
    source: row.source,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
  };
}

function readAudit(row: AuditRow): PermissionAuditEntry {
  return {
    id: row.id,
    core: row.core,
    project: row.project,
    session: row.session,
    plugin: row.plugin,
    tool: row.tool,
    action: row.action,
    target: row.target,
    decision: row.decision,
    effectiveScope: row.effective_scope,
    source: row.source,
    createdAt: row.created_at,
  };
}

function normalizePattern(value: unknown, max = 240): string {
  if (value === undefined || value === null || value === '') return '*';
  return str(value, max).trim() || '*';
}

function auditIdentifier(value: string) {
  const known = Object.values(process.env).some(env => env && (env === value || (env.length >= 8 && value.includes(env))));
  return known ? '[REDACTED]' : redactSensitiveText(value);
}

export class PermissionStore {
  readonly store: Store;
  readonly core: Core;

  private readonly searchService?: (project?:string) => string | undefined;
  constructor(store: Store, core: Core, searchService?: (project?:string) => string | undefined) {
    this.searchService = searchService;
    this.store = store;
    this.core = core;
  }

  migrateLegacy(projectId: string) {
    const key = `permissions_migrated_v1:${this.core}:${projectId}`;
    if (this.store.kv<boolean>(key, false)) return;
    const now = Date.now();
    const migrate = () => {
      const plugins = this.store.db
        .prepare('SELECT id, enabled FROM plugins WHERE project=?')
        .all(projectId) as { id: string; enabled: number }[];
      for (const plugin of plugins) {
        if (!plugin.enabled) continue;
        this.store.db
          .prepare(
            `INSERT OR IGNORE INTO permission_rules
             (id, core, project, plugin, tool, target, decision, source, created_at, updated_at)
             VALUES(?,?,?,?,?,?,?,?,?,?)`
          )
          .run(randomUUID(), this.core, projectId, plugin.id, '*', '*', 'ask', 'migrated', now, now);
      }
      this.store.put(key, true);
    };
    if (this.store.db.isTransaction) migrate();
    else this.store.tx(migrate);
  }

  clearExpiredGrants(now = Date.now()) {
    this.store.db
      .prepare('DELETE FROM permission_grants WHERE core=? AND expires_at IS NOT NULL AND expires_at<=?')
      .run(this.core, now);
  }

  listRules(projectId: string): PermissionRule[] {
    return (
      this.store.db
        .prepare("SELECT * FROM permission_rules WHERE core=? AND (project=? OR project=?) AND source<>'project' ORDER BY updated_at DESC")
        .all(this.core, projectId, '*') as unknown as RuleRow[]
    ).map(readRule);
  }

  upsertRule(input: {
    project: string;
    plugin: string;
    tool?: string;
    target?: string;
    decision: PermissionDecision;
    source?: PermissionSource;
  }): PermissionRule {
    if (!permissionDecisions.includes(input.decision)) throw new Problem(400, 'invalid_input');
    const project = normalizePattern(input.project);
    const plugin = nonempty(input.plugin, 120);
    const tool = normalizePattern(input.tool);
    const target = normalizePattern(input.target, permissionTargetLimit);
    const source: PermissionSource = input.source ?? 'user';
    const now = Date.now();
    const id = randomUUID();
    this.store.db
      .prepare(
        `INSERT INTO permission_rules (id, core, project, plugin, tool, target, decision, source, created_at, updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(core, project, plugin, tool, target)
         DO UPDATE SET decision=excluded.decision, source=excluded.source, updated_at=excluded.updated_at`
      )
      .run(id, this.core, project, plugin, tool, target, input.decision, source, now, now);
    const row = this.store.db
      .prepare('SELECT * FROM permission_rules WHERE core=? AND project=? AND plugin=? AND tool=? AND target=?')
      .get(this.core, project, plugin, tool, target) as unknown as RuleRow;
    return readRule(row);
  }

  deleteRule(id: string, project: string): boolean {
    const res = this.store.db.prepare("DELETE FROM permission_rules WHERE core=? AND id=? AND (project=? OR project='*') AND source<>'project'")
      .run(this.core, id, project);
    return Number(res.changes) > 0;
  }

  listGrants(projectId: string, sessionId?: string): SessionPermissionGrant[] {
    this.clearExpiredGrants();
    const rows = sessionId
      ? (this.store.db
          .prepare('SELECT * FROM permission_grants WHERE core=? AND project=? AND session=? ORDER BY created_at DESC')
          .all(this.core, projectId, sessionId) as unknown as GrantRow[])
      : (this.store.db
          .prepare('SELECT * FROM permission_grants WHERE core=? AND project=? ORDER BY created_at DESC')
          .all(this.core, projectId) as unknown as GrantRow[]);
    return rows.map(readGrant);
  }

  grantSession(input: ToolPermissionTarget & { ttlMs?: number | null }): SessionPermissionGrant {
    this.store.getSession(input.project, input.session);
    const now = Date.now();
    const ttl = input.ttlMs === undefined ? defaultGrantTtlMs : input.ttlMs;
    const expiresAt = ttl === null ? null : now + Math.max(60_000, ttl);
    const id = randomUUID();
    const target = nonempty(input.target, permissionTargetLimit);
    this.store.db
      .prepare(
        `INSERT INTO permission_grants
           (id, core, project, session, plugin, tool, target, decision, source, expires_at, created_at, plugin_revision, gateway_revision)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(core, project, session, plugin, tool, target)
         DO UPDATE SET expires_at=excluded.expires_at, created_at=excluded.created_at,
                       plugin_revision=excluded.plugin_revision, gateway_revision=excluded.gateway_revision`
      )
      .run(id, this.core, input.project, input.session, input.plugin, input.tool, target, 'allow', 'session',
        expiresAt, now, input.revision, input.gatewayRevision ?? '');
    const row = this.store.db
      .prepare('SELECT * FROM permission_grants WHERE core=? AND project=? AND session=? AND plugin=? AND tool=? AND target=?')
      .get(this.core, input.project, input.session, input.plugin, input.tool, target) as unknown as GrantRow;
    return readGrant(row);
  }

  revokeGrant(id: string, project?: string): boolean {
    const res = project
      ? this.store.db.prepare('DELETE FROM permission_grants WHERE core=? AND project=? AND id=?').run(this.core, project, id)
      : this.store.db.prepare('DELETE FROM permission_grants WHERE core=? AND id=?').run(this.core, id);
    return Number(res.changes) > 0;
  }

  revokePluginGrants(project: string, plugin: string) {
    this.store.db.prepare('DELETE FROM permission_grants WHERE core=? AND project=? AND plugin=?')
      .run(this.core, project, plugin);
  }

  inspectProjectPolicy(project: Project | null): ProjectPolicyReview | null {
    if (this.core !== 'work' || !project) return null;
    const file = path.join(project.root, projectPolicyRelPath);
    if (!fs.existsSync(file)) return null;
    let real: string;
    try {
      real = fs.realpathSync(file);
    } catch {
      return null;
    }
    const rel = path.relative(project.root, real);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
    let raw: string;
    try {
      const stat = fs.statSync(real);
      if (!stat.isFile() || stat.size > 64_000) return null;
      raw = fs.readFileSync(real, 'utf8');
    } catch {
      return null;
    }
    let parsed: { rules?: unknown };
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }
    if (!parsed || !Array.isArray(parsed.rules)) return null;
    const rules: ProjectPolicyRuleDraft[] = [];
    for (const item of parsed.rules) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      if (typeof rec.plugin !== 'string' || !rec.plugin.trim()) continue;
      const decision = rec.decision;
      if (decision !== 'allow' && decision !== 'ask' && decision !== 'deny') continue;
      if (rec.plugin.length > 120 ||
          (rec.tool !== undefined && (typeof rec.tool !== 'string' || rec.tool.length > 240)) ||
          (rec.target !== undefined && (typeof rec.target !== 'string' || rec.target.length > permissionTargetLimit))) continue;
      rules.push({
        plugin: rec.plugin.trim(),
        tool: typeof rec.tool === 'string' && rec.tool.trim() ? rec.tool.trim() : '*',
        target: typeof rec.target === 'string' && rec.target.trim() ? rec.target.trim() : '*',
        decision,
        ...(typeof rec.reason === 'string' && rec.reason.trim() ? { reason: rec.reason.trim().slice(0, 200) } : {}),
      });
    }
    const hash = createHash('sha256').update(raw).digest('hex');
    const existing = this.store.db
      .prepare('SELECT * FROM project_policy_reviews WHERE project=?')
      .get(project.id) as { hash: string; status: 'pending' | 'accepted' | 'rejected'; reviewed_at: number | null } | undefined;
    if (!existing || existing.hash !== hash) {
      this.store.db
        .prepare(
          `INSERT INTO project_policy_reviews (project, path, hash, status, rules, reviewed_at)
           VALUES(?,?,?,?,?,?)
           ON CONFLICT(project) DO UPDATE SET path=excluded.path, hash=excluded.hash, status='pending', rules=excluded.rules, reviewed_at=NULL`
        )
        .run(project.id, projectPolicyRelPath, hash, 'pending', JSON.stringify(rules), null);
      return { project: project.id, path: projectPolicyRelPath, hash, status: 'pending', rules, reviewedAt: null };
    }
    return {
      project: project.id,
      path: projectPolicyRelPath,
      hash,
      status: existing.status,
      rules,
      reviewedAt: existing.reviewed_at,
    };
  }

  reviewProjectPolicy(project: Project, accept: boolean, reviewedHash?: string): ProjectPolicyReview {
    const current = this.inspectProjectPolicy(project);
    if (!current) throw new Problem(404, 'project_policy_missing');
    if (reviewedHash !== undefined && current.hash !== reviewedHash) throw new Problem(409, 'project_policy_changed');
    const now = Date.now();
    const status = accept ? 'accepted' : 'rejected';
    const result = this.store.db.prepare('UPDATE project_policy_reviews SET status=?, reviewed_at=? WHERE project=? AND hash=?')
      .run(status, now, project.id, current.hash);
    if (!result.changes) throw new Problem(409, 'project_policy_changed');
    return { ...current, status, reviewedAt: now };
  }

  private effectiveProjectRules(project: ProjectPolicyReview | null): PermissionRule[] {
    if (project?.status !== 'accepted') return [];
    return project.rules.map((rule, index) => ({
      id: project.hash + ':' + index,
      core: this.core,
      project: project.project,
      plugin: rule.plugin,
      tool: rule.tool,
      target: rule.target,
      decision: rule.decision,
      source: 'project',
      createdAt: project.reviewedAt ?? 0,
      updatedAt: project.reviewedAt ?? 0,
    }));
  }

  resolveToolPermission(input: ToolPermissionTarget & { legacyTarget?: string }): {
    decision: PermissionDecision; source: PermissionSource; expiresAt: number | null; effectiveScope: string;
  } {
    this.migrateLegacy(input.project);
    const now = Date.now();
    this.clearExpiredGrants(now);
    const target = grantTargetFor(input.target, input.executorRevision);
    const legacyTarget = input.executorRevision ? target : input.legacyTarget ?? target;
    const matches = (pattern: string, value: string) => pattern === '*' || pattern === value;
    const candidates = this.listRules(input.project)
      .concat(this.effectiveProjectRules(this.inspectProjectPolicy(this.store.project(input.project))))
      .filter(rule => matches(rule.plugin, input.plugin) && matches(rule.tool, input.tool) &&
        (matches(rule.target, target) || rule.target === legacyTarget ||
          (rule.decision !== 'allow' && (rule.target === input.target || rule.target === input.legacyTarget))));
    const specificity = (rule: PermissionRule) => (
      (rule.project === '*' ? 8 : 0) + (rule.plugin === '*' ? 4 : 0) +
      (rule.tool === '*' ? 2 : 0) + (rule.target === '*' ? 1 : 0)
    );
    const sourceOrder = { user: 0, project: 1, migrated: 2, builtin: 3, session: 4, plugin: 5 };
    candidates.sort((a, b) => sourceOrder[a.source] - sourceOrder[b.source] || specificity(a) - specificity(b));
    const fromRule = (rule: PermissionRule) => ({
      decision: rule.decision,
      source: rule.source,
      expiresAt: null,
      effectiveScope: `${rule.core}:${rule.project === '*' ? 'all-projects' : rule.project} (${rule.plugin}/${rule.tool})`,
    });
    const denial = candidates.find(rule => rule.decision === 'deny');
    if (denial) return fromRule(denial);
    const grant = this.store.db
      .prepare(
        `SELECT * FROM permission_grants
         WHERE core=? AND project=? AND session=? AND plugin=? AND (tool=? OR tool='*') AND (target=? OR target=? OR target='*')
           AND plugin_revision=? AND gateway_revision=?
         ORDER BY CASE WHEN tool='*' THEN 1 ELSE 0 END, CASE WHEN target='*' THEN 1 ELSE 0 END
         LIMIT 1`
      )
      .get(this.core, input.project, input.session, input.plugin, input.tool, target, legacyTarget,
        input.revision, input.gatewayRevision ?? '') as unknown as GrantRow | undefined;
    if (grant) {
      return {
        decision: 'allow',
        source: 'session',
        expiresAt: grant.expires_at,
        effectiveScope: `session:${grant.session} (${grant.plugin}/${grant.tool})`,
      };
    }

    if (candidates.length) return fromRule(candidates[0]);

    return {
      decision: 'ask',
      source: 'builtin',
      expiresAt: null,
      effectiveScope: `${this.core}:${input.project} (${input.plugin}/${input.tool})`,
    };
  }

  resolveOperationApproval(input: ToolPermissionTarget & { legacyTarget?: string }, mode: ApprovalMode,
                           lowRisk: boolean, command: boolean, args: PluginArguments) {
    const grant = this.operationGrant(input, mode, lowRisk, command);
    const policy = approvalPolicy(this.store, input.project, this.core, mode, grant.decision, {
      operation: command ? 'command' : 'tool', plugin: input.plugin, tool: input.tool, target: input.target, input: args, lowRisk,
    });
    if (policy.decision === grant.decision) return grant;
    return { decision: policy.decision, source: 'plugin' as const, expiresAt: null,
      effectiveScope: this.core + ':' + input.project + ' (' + policy.provider + ')' };
  }

  private operationGrant(input: ToolPermissionTarget & { legacyTarget?: string }, mode: ApprovalMode,
                         lowRisk: boolean, command: boolean) {
    const resolved = this.resolveToolPermission(input);
    if (resolved.decision === 'deny') return resolved;
    if (mode === 'full' || (mode === 'auto' && lowRisk && resolved.source === 'builtin')) {
      return { ...resolved, decision: 'allow' as const, source: 'user' as const,
        expiresAt: null, effectiveScope: mode + ':' + this.core + ':' + input.project };
    }
    // Previously saved tool grants apply in automatic mode. A generic tool
    // rule cannot authorize arbitrary arguments to the command runner.
    if (mode === 'auto' && !command && resolved.decision === 'allow') return resolved;
    return { ...resolved, decision: 'ask' as const };
  }

  recordAudit(input: {
    project: string;
    session: string | null;
    plugin: string;
    tool: string;
    target: string;
    decision: AuditDecision;
    source: PermissionSource;
    scope: 'call' | 'session' | 'project' | 'all-projects';
  }): PermissionAuditEntry {
    const id = randomUUID();
    const createdAt = Date.now();
    const plugin = auditIdentifier(input.plugin);
    const tool = auditIdentifier(input.tool);
    const action = `${plugin} / ${tool}`;
    // Audit user decisions using structured identifiers. Arguments, paths, and URL text stay out of the log.
    const target = input.target.startsWith('web:') ? 'web-search' : input.target.startsWith('workspace:') ? 'workspace' :
      input.target.startsWith('mcp:') ? 'mcp-server' : input.target.startsWith('files:') ? 'selected-files' :
      /^https?:\/\//i.test(input.target) ? 'openclaw-gateway' : 'local';
    const effectiveScope = input.scope;
    this.store.db
      .prepare(
        `INSERT INTO permission_audit
         (id, core, project, session, plugin, tool, action, target, decision, effective_scope, source, created_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`
      )
      .run(id, this.core, input.project, input.session, plugin, tool, action, target, input.decision, effectiveScope, input.source, createdAt);
    return {
      id,
      core: this.core,
      project: input.project,
      session: input.session,
      plugin,
      tool,
      action,
      target,
      decision: input.decision,
      effectiveScope,
      source: input.source,
      createdAt,
    };
  }

  listAudit(projectId: string, limit = 50): PermissionAuditEntry[] {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    return (
      this.store.db
        .prepare('SELECT * FROM permission_audit WHERE core=? AND project=? ORDER BY created_at DESC LIMIT ?')
        .all(this.core, projectId, safeLimit) as unknown as AuditRow[]
    ).map(readAudit);
  }

  capabilities(project: Project | null, backend: IsolationBackendStatus, nativeTerminal: boolean): PermissionCapabilitySummary[] {
    const settings = this.store.settings();
    // A fixed message carries its interface text key; `scope` keeps the Chinese fallback.
    const scope = (text: string, scopeKey: string) => ({ scope: text, scopeKey });
    const search: PermissionCapabilitySummary[] = this.searchService?.(project?.id) ? [{
      id: 'web-search', core: this.core, status: project ? 'active' : 'disabled',
      ...scope('仅发送公开搜索词给所选服务', 'webSearchQueryOnly'), source: 'user', approvalMode: settings.approval,
    }] : [];
    if (this.core === 'work') {
      return [
        {
          id: 'file-read',
          core: 'work',
          status: project ? 'active' : 'disabled',
          ...(project ? { scope: project.root } : scope('未选择项目', 'permNoProject')),
          source: 'builtin',
        },
        {
          id: 'file-edit',
          core: 'work',
          status: project ? 'active' : 'disabled',
          ...(project ? { scope: project.root } : scope('未选择项目', 'permNoProject')),
          source: 'user',
          approvalMode: settings.approval,
        },
        {
          id: 'plugin-tool',
          core: 'work',
          status: project ? 'active' : 'disabled',
          ...scope('工作空间的插件工具和只读项目检查', 'permWorkPluginScope'),
          source: 'user',
          approvalMode: settings.approval,
        },
        {
          id: 'agent-command',
          core: 'work',
          status: backend.supported ? 'active' : 'disabled',
          ...(backend.supported ? backend.plugin ? {scope:backend.plugin.name} : scope('在离线项目副本中运行', 'sandboxOfflineScope')
            : { scope: backend.reason ?? '隔离底座不可用' }),
          source: backend.plugin ? 'plugin' : 'builtin',
          approvalMode: settings.approval,
        },
        {
          id: 'local-terminal',
          core: 'work',
          status: project && nativeTerminal ? 'external' : 'disabled',
          ...(project && nativeTerminal ? { scope: project.root } : scope('本机项目终端不可用', 'permTerminalUnavailable')),
          source: 'user',
        },
        ...search,
      ];
    }
    return [
      {
        id: 'file-read',
        core: 'daily',
        status: 'active',
        ...scope('仅用户手动添加的附件', 'permDailyAttachments'),
        source: 'builtin',
      },
      {
        id: 'file-edit',
        core: 'daily',
        status: 'disabled',
        ...scope('无项目改动入口', 'permDailyNoEdits'),
        source: 'builtin',
      },
      {
        id: 'plugin-tool',
        core: 'daily',
        status: 'active',
        ...scope('仅可使用日常空间的工具', 'permDailyPlugins'),
        source: 'user',
        approvalMode: settings.approval,
      },
      {
        id: 'agent-command',
        core: 'daily',
        status: 'disabled',
        ...scope('日常空间无法运行项目命令', 'permDailyCommandsOff'),
        source: 'builtin',
      },
      {
        id: 'local-terminal',
        core: 'daily',
        status: 'disabled',
        ...scope('请在工作空间打开项目终端', 'permDailyNoTerminal'),
        source: 'builtin',
      },
      ...search,
    ];
  }

  snapshot(project: Project | null, sessionId?: string, nativeTerminal = false, backend?: IsolationBackendStatus): PermissionSnapshot {
    if (project) this.migrateLegacy(project.id);
    const projectPolicy = this.inspectProjectPolicy(project);
    const settings = this.store.settings();
    const activeProvider = settings.providers.find(v => v.id === settings.active);
    const grants = project ? this.listGrants(project.id, sessionId) : [];
    const openClawConfigured = project
      ? Boolean(this.store.kv('openclaw:' + project.id, null))
      : false;
    const isolation = buildIsolationSnapshot({
      core: this.core,
      projectRoot: project?.root ?? null,
      providerName: activeProvider ? `${activeProvider.name}${activeProvider.model ? ' · ' + activeProvider.model : ''}` : settings.active,
      providerConnected: Boolean(activeProvider && activeProvider.model),
      openClawConfigured,
      mcpConfigured: project ? this.store.kv<unknown[]>('mcp:' + project.id, []).length > 0 : false,
      backend,
    });
    return {
      core: this.core,
      project,
      capabilities: this.capabilities(project,isolation.backend,nativeTerminal),
      rules: project ? this.listRules(project.id).concat(this.effectiveProjectRules(projectPolicy)) : [],
      grants,
      projectPolicy,
      audit: project ? this.listAudit(project.id) : [],
      isolation,
    };
  }
}
