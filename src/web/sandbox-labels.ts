import type { IsolationBackendStatus, SandboxBackend, SandboxMode } from '../shared/permissions.js';
import { t } from './i18n.js';

export function sandboxModeLabel(mode: SandboxMode) {
  return t({ auto: 'sandboxAutomatic', windows: 'sandboxWindowsNative', wsl: 'sandboxWslMode' }[mode]);
}

export function sandboxBackendLabel(backend: SandboxBackend | 'unsupported') {
  return {
    bubblewrap: 'Bubblewrap', seatbelt: 'Seatbelt', appcontainer: 'AppContainer',
    plugin: t('runtimeSandbox'),
    'wsl-bubblewrap': 'WSL · Bubblewrap', unsupported: t('sandboxNoBackend'),
  }[backend];
}

export function sandboxStatusLabel(status: IsolationBackendStatus) {
  if (status.supported) return t('sandboxAvailable');
  return status.reasonKey ? t(status.reasonKey) : status.reason ?? t('sandboxUnsupported');
}

export function sandboxDescription(status: IsolationBackendStatus) {
  if (status.supported && status.plugin) return status.plugin.name + ' · ' + t('runtimeSandboxScope');
  if (status.supported) return t(status.backend === 'seatbelt' ? 'sandboxSeatbeltScope' : 'sandboxOfflineScope');
  return sandboxStatusLabel(status);
}

export function sandboxPlatformLabel(platform: IsolationBackendStatus['platform']) {
  return { windows: 'Windows', macos: 'macOS', linux: 'Linux', wsl: 'WSL', other: t('sandboxOtherPlatform') }[platform];
}

export function sandboxSummary(status: IsolationBackendStatus) {
  return [sandboxPlatformLabel(status.platform), sandboxBackendLabel(status.backend), status.plugin?.name, status.wslDistro, sandboxStatusLabel(status)].filter(Boolean).join(' · ');
}
