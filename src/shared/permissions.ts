import type { Core, Project } from './contracts.js';

export type PermissionDecision = 'allow' | 'ask' | 'deny';
export type PermissionSource = 'builtin' | 'user' | 'project' | 'session' | 'migrated' | 'plugin';
export type ApprovalAction = 'once' | 'session' | 'always' | 'deny';
export type AuditDecision = ApprovalAction | 'auto_allow' | 'auto_deny';
export const approvalModes = ['manual', 'auto', 'full'] as const;
export type ApprovalMode = typeof approvalModes[number];

export type PermissionCapabilityId =
  | 'file-read'
  | 'file-edit'
  | 'plugin-tool'
  | 'agent-command'
  | 'local-terminal'
  | 'web-search';

export interface PermissionCapabilitySummary {
  id: PermissionCapabilityId;
  core: Core;
  status: 'active' | 'pending' | 'disabled' | 'external';
  scope: string;
  /** Interface text key for a fixed scope message. `scope` then holds its Chinese fallback. */
  scopeKey?: string;
  source: PermissionSource;
  approvalMode?: ApprovalMode;
  note?: string;
}

export interface PermissionRule {
  id: string;
  core: Core;
  project: string;
  plugin: string;
  tool: string;
  target: string;
  decision: PermissionDecision;
  source: PermissionSource;
  createdAt: number;
  updatedAt: number;
}

export interface SessionPermissionGrant {
  id: string;
  core: Core;
  project: string;
  session: string;
  plugin: string;
  tool: string;
  target: string;
  decision: 'allow';
  source: 'session';
  expiresAt: number | null;
  createdAt: number;
}

export interface ProjectPolicyRuleDraft {
  plugin: string;
  tool: string;
  target: string;
  decision: PermissionDecision;
  reason?: string;
}

export interface ProjectPolicyReview {
  project: string;
  path: string;
  hash: string;
  status: 'pending' | 'accepted' | 'rejected';
  rules: ProjectPolicyRuleDraft[];
  reviewedAt: number | null;
}

export interface PermissionAuditEntry {
  id: string;
  core: Core;
  project: string;
  session: string | null;
  plugin: string;
  tool: string;
  action: string;
  target: string;
  decision: AuditDecision;
  effectiveScope: string;
  source: PermissionSource;
  createdAt: number;
}


export type ExecutorKind = 'work-checks' | 'quickjs' | 'openclaw' | 'mcp' | 'restricted-command';
export type IsolationPlatform = 'windows' | 'linux' | 'wsl' | 'macos' | 'other';
export const sandboxModes = ['auto', 'windows', 'wsl'] as const;
export type SandboxMode = typeof sandboxModes[number];
export const sandboxBackends = ['bubblewrap', 'seatbelt', 'appcontainer', 'wsl-bubblewrap'] as const;
export type NativeSandboxBackend = typeof sandboxBackends[number];
export type SandboxBackend = NativeSandboxBackend | 'plugin';
export type SandboxReason = 'sandboxSelectProject' | 'sandboxProjectRequired' | 'sandboxDaily' | 'sandboxUnsupported' |
  'sandboxCpu' | 'sandboxProbeFailed' | 'sandboxProbePending' | 'sandboxBubblewrapMissing' |
  'sandboxSeatbeltMissing' | 'sandboxLauncherMissing' | 'sandboxWslMissing';

export interface IsolationBackendStatus {
  platform: IsolationPlatform;
  supported: boolean;
  backend: SandboxBackend | 'unsupported';
  plugin?: { name: string; revision: string; description: string };
  wslDistro?: string;
  mode: SandboxMode;
  reason: string | null;
  reasonKey?: SandboxReason;
  writableRoots: string[];
  networkMode: 'offline' | 'restricted';
}

export interface ExecutorStatus {
  kind: ExecutorKind;
  label: string;
  isolated: boolean;
  mechanism: string;
  networkScope: string;
  /** Interface text keys. The matching fields hold the Chinese fallback text. */
  labelKey?: string;
  mechanismKey?: string;
  networkKey?: string;
}

export interface NetworkStatusSummary {
  modelConnection: {
    scope: string;
    provider: string;
    active: boolean;
  };
  toolNetwork: {
    scope: string;
    offlineByDefault: boolean;
    allowedTargets: string[];
  };
}

export interface IsolationSnapshot {
  backend: IsolationBackendStatus;
  executors: ExecutorStatus[];
  network: NetworkStatusSummary;
}

export interface PermissionSnapshot {
  core: Core;
  project: Project | null;
  capabilities: PermissionCapabilitySummary[];
  rules: PermissionRule[];
  grants: SessionPermissionGrant[];
  projectPolicy: ProjectPolicyReview | null;
  audit: PermissionAuditEntry[];
  isolation?: IsolationSnapshot;
}

export const permissionDecisions: readonly PermissionDecision[] = ['allow', 'ask', 'deny'];
export const approvalActions: readonly ApprovalAction[] = ['once', 'session', 'always', 'deny'];
export const permissionTargetLimit = 8192;

const tokenPatterns: readonly RegExp[] = [
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{12,}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\b([A-Z0-9_]*(?:TOKEN|SECRET|KEY|PASSWORD|PASS|CREDENTIAL|AUTH)[A-Z0-9_]*)\s*=\s*([^\s"'`;]+|"[^"]*"|'[^']*')/g,
  /\b(password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)\s*[:=]\s*([^\s,;]+)/gi,
];

export function redactSensitiveText(input: string): string {
  if (!input) return '';
  let text = input;
  text = text.replace(tokenPatterns[0], 'Bearer [REDACTED]');
  text = text.replace(tokenPatterns[1], '[REDACTED_KEY]');
  text = text.replace(tokenPatterns[2], '[REDACTED_TOKEN]');
  text = text.replace(tokenPatterns[3], '[REDACTED_TOKEN]');
  text = text.replace(tokenPatterns[4], '[REDACTED_AWS_KEY]');
  text = text.replace(tokenPatterns[5], '$1=[REDACTED]');
  text = text.replace(tokenPatterns[6], '$1=[REDACTED]');
  return text;
}
