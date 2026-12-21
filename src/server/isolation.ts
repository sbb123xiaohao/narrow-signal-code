import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Core, Project } from '../shared/contracts.js';
import type { Store } from './store.js';
import { chosenRuntime } from './runtime-components.js';
import type { IsolationBackendStatus, IsolationPlatform, IsolationSnapshot, SandboxBackend,
  NativeSandboxBackend, SandboxMode, SandboxReason } from '../shared/permissions.js';
import { IsolatedWorkspace, probeLinux } from './isolation-linux.js';
import { seatbeltDriver } from './isolation-macos.js';
import { appContainerDriver } from './isolation-windows.js';
import { wslDriver } from './isolation-wsl.js';
import type { SandboxDriver } from './isolation-runtime.js';

export { IsolatedWorkspace, sanitizedToolEnv } from './isolation-linux.js';
export { workspaceBytesLimit } from './isolation-runtime.js';

const drivers: Record<NativeSandboxBackend, SandboxDriver> = {
  bubblewrap: { probe: probeLinux, create: () => new IsolatedWorkspace() },
  seatbelt: seatbeltDriver, appcontainer: appContainerDriver, 'wsl-bubblewrap': wslDriver,
};
const probeResults = new Map<string, { until: number; reason: SandboxReason | null }>();
const inFlight = new Map<string, Promise<SandboxReason | null>>();
const probeKey = (backend: SandboxBackend, distro?: string) => backend === 'wsl-bubblewrap' && distro ? `${backend}:${distro}` : backend;
const probeMessages: Record<SandboxReason, string> = {
  sandboxSelectProject: '请先选择工作项目。',
  sandboxProjectRequired: '请选择独立的项目目录。',
  sandboxDaily: '请切换到工作空间，再运行项目命令。',
  sandboxUnsupported: '当前平台没有可用的受限指令底座。',
  sandboxCpu: '当前 CPU 架构没有可用的受限指令底座。',
  sandboxProbeFailed: '系统未通过隔离探测。',
  sandboxProbePending: '正在验证沙盒。',
  sandboxBubblewrapMissing: '系统缺少 Bubblewrap。',
  sandboxSeatbeltMissing: '系统缺少 sandbox-exec。',
  sandboxLauncherMissing: '此包缺少 Windows AppContainer 启动器。',
  sandboxWslMissing: '系统缺少可用的 WSL 启动器。',
};
const backendLabels: Record<SandboxBackend, string> = {
  plugin: 'QuickJS',
  bubblewrap: 'Bubblewrap', seatbelt: 'Seatbelt', appcontainer: 'AppContainer', 'wsl-bubblewrap': 'WSL · Bubblewrap',
};

export function detectIsolationPlatform(): IsolationPlatform {
  if (process.platform === 'win32') return 'windows';
  if (process.platform === 'darwin') return 'macos';
  if (process.platform !== 'linux') return 'other';
  if (process.env.WSL_DISTRO_NAME) return 'wsl';
  try {
    if (/microsoft/i.test(fs.readFileSync('/proc/version', 'utf8'))) return 'wsl';
  } catch { /* /proc may be absent. */ }
  return 'linux';
}

export function sandboxCandidates(platform: IsolationPlatform, mode: SandboxMode): NativeSandboxBackend[] {
  switch (platform) {
    case 'windows': return mode === 'auto' ? ['appcontainer', 'wsl-bubblewrap'] : [mode === 'windows' ? 'appcontainer' : 'wsl-bubblewrap'];
    case 'linux': case 'wsl': return ['bubblewrap'];
    case 'macos': return ['seatbelt'];
    default: return [];
  }
}

function status(platform: IsolationPlatform, mode: SandboxMode, backend: SandboxBackend | 'unsupported', reason: SandboxReason | null): IsolationBackendStatus {
  return {
    platform, mode, backend, supported: reason === null,
    reason: reason ? probeMessages[reason] : null, ...(reason ? { reasonKey: reason } : {}),
    writableRoots: reason ? [] : ['项目隔离副本', '独立临时目录'], networkMode: 'offline',
  };
}

function projectReason(project: string | null) {
  if (!project) return 'sandboxSelectProject';
  if (!path.relative(path.parse(project).root, project) || !path.relative(os.homedir(), project)) return 'sandboxProjectRequired';
}

export function probeIsolationBackend(projectRoot: string | null, mode: SandboxMode = 'auto', distro?: string): IsolationBackendStatus {
  const platform = detectIsolationPlatform();
  if (platform !== 'windows') mode = 'auto';
  const candidates = sandboxCandidates(platform, mode);
  if (!candidates.length) return status(platform, mode, 'unsupported', 'sandboxUnsupported');
  const reason = projectReason(projectRoot);
  if (reason) return status(platform, mode, candidates[0], reason);
  let current = status(platform, mode, candidates[0], 'sandboxProbePending');
  for (const backend of candidates) {
    const cached = probeResults.get(probeKey(backend, distro));
    current = status(platform, mode, backend, backend === 'bubblewrap' ? probeLinux() : cached ? cached.reason : 'sandboxProbePending');
    if (backend === 'wsl-bubblewrap' && distro) current.wslDistro = distro;
    if (current.supported || current.reasonKey === 'sandboxProbePending') return current;
  }
  return current;
}

async function verify(backend: NativeSandboxBackend, distro?: string) {
  const key = probeKey(backend, distro);
  const cached = probeResults.get(key);
  if (cached && Date.now() < cached.until) return cached.reason;
  const pending = inFlight.get(key);
  if (pending) return pending;
  const attempt = Promise.resolve().then(() => backend === 'wsl-bubblewrap' ? wslDriver.probe(distro) : drivers[backend].probe()).catch((): SandboxReason => 'sandboxProbeFailed')
    .then(reason => {
      probeResults.set(key, { reason, until: Date.now() + (reason === null ? 30_000 : 8_000) });
      return reason;
    }).finally(() => inFlight.delete(key));
  inFlight.set(key, attempt);
  return attempt;
}

export async function refreshIsolationBackend(projectRoot: string | null, mode: SandboxMode = 'auto', distro?: string) {
  const platform = detectIsolationPlatform();
  if (projectReason(projectRoot) || platform === 'other' || platform === 'linux' || platform === 'wsl') {
    return probeIsolationBackend(projectRoot, mode, distro);
  }
  for (const backend of sandboxCandidates(platform, mode)) {
    if (await verify(backend, distro) === null) break;
  }
  return probeIsolationBackend(projectRoot, mode, distro);
}

export function projectSandbox(store: Store, project: Project | null, refresh?: false): IsolationBackendStatus;
export function projectSandbox(store: Store, project: Project | null, refresh: true): IsolationBackendStatus | Promise<IsolationBackendStatus>;
export function projectSandbox(store: Store, project: Project | null, refresh = false) {
  const settings = store.settings();
  const provider = project && chosenRuntime(store, project.id, 'sandbox');
  if (provider) {
    const current = status(detectIsolationPlatform(), settings.sandboxMode ?? 'auto', 'plugin', projectReason(project.root) ?? null);
    current.plugin = { name: provider.name, revision: provider.revision, description: provider.component.description };
    current.writableRoots = [];
    return current;
  }
  const probe = refresh ? refreshIsolationBackend : probeIsolationBackend;
  return probe(project?.root ?? null, settings.sandboxMode, settings.wslDistro);
}

export function createIsolatedWorkspace(backend: NativeSandboxBackend, distro?: string) {
  return backend === 'wsl-bubblewrap' ? wslDriver.create(distro) : drivers[backend].create();
}

export function buildIsolationSnapshot(input: {
  core: Core;
  projectRoot: string | null;
  providerName: string;
  providerConnected: boolean;
  openClawConfigured: boolean;
  mcpConfigured?: boolean;
  backend?: IsolationBackendStatus;
}): IsolationSnapshot {
  const platform = detectIsolationPlatform();
  const backend = input.core === 'daily' ? status(platform, 'auto', 'unsupported', 'sandboxDaily') :
    input.backend ?? probeIsolationBackend(input.projectRoot);
  return {
    backend,
    executors: [
      {
        kind: 'work-checks', label: '内置只读项目检查', labelKey: 'permExecutorChecks', isolated: true,
        mechanism: input.core === 'work' ? '进程内只读检查' : '仅工作空间提供',
        mechanismKey: input.core === 'work' ? 'permChecksWork' : 'permChecksDaily',
        networkScope: '无网络访问', networkKey: 'permChecksNetwork',
      },
      {
        kind: 'quickjs', label: 'JavaScript 插件沙箱', labelKey: 'permExecutorQuickjs', isolated: true,
        mechanism: 'QuickJS WASM', networkScope: '无网络与 Node API', networkKey: 'permQuickjsNetwork',
      },
      {
        kind: 'openclaw', label: 'OpenClaw 工具', labelKey: 'permExecutorOpenclaw', isolated: false,
        mechanism: input.openClawConfigured ? '由本机网关执行' : '未配置网关',
        networkScope: input.openClawConfigured ? '由网关管理' : '未启用',
      },
      {
        kind: 'mcp', label: 'MCP', isolated: false,
        mechanism: input.mcpConfigured ? '由配置的服务执行' : '未连接服务',
        networkScope: input.mcpConfigured ? '由服务管理' : '未启用',
      },
      {
        kind: 'restricted-command', label: '受限 Agent 指令', isolated: backend.supported,
        mechanism: backend.plugin?.name ?? (backend.backend !== 'unsupported' && backend.supported ? backendLabels[backend.backend] : backend.reason ?? ''),
        networkScope: backend.supported ? '离线' : '未启用',
      },
    ],
    network: {
      modelConnection: {
        scope: input.providerConnected ? '已配置 ' + input.providerName : '未配置模型连接',
        provider: input.providerName, active: input.providerConnected,
      },
      toolNetwork: {
        scope: backend.supported ? '受限指令在离线沙箱内运行' : '受限指令未启用',
        offlineByDefault: true, allowedTargets: [],
      },
    },
  };
}
