import type { ReleaseStatus } from '../server/releases.js';
import { err, t } from './i18n.js';
import { getBoot } from './state.js';
import { E, icon, workspaceRequest } from './ui.js';

let release: ReleaseStatus | null = null;
let pending = '', failure = '', revision = 0;
const messages = new Set(['update_configuration', 'update_verification',
  'update_open', 'update_busy', 'update_missing', 'update_schema']);
const unavailable: Record<string, string> = {
  check: 'update_unavailable', retry: 'update_load', releases: 'update_open',
  download: 'update_download', restart: 'update_restart', rollback: 'update_restart',
};

async function request(action?: string) {
  const response = await workspaceRequest('desktop/update', action ? {action} : undefined);
  const data = await response.json();
  if (!response.ok) throw new Error(data?.code);
  return data as ReleaseStatus | null;
}

export async function readRelease() {
  if (pending) return;
  const ticket = ++revision;
  const result = await request().catch(() => null);
  if (ticket === revision) {
    release = result;
    failure = result || !window.nuvoraWindow ? '' : 'update_load';
  }
}

function statusText() {
  if (pending === 'retry') return t('loading');
  if (pending === 'check') return t('updateChecking');
  if (pending === 'download') return t('updateDownloading');
  if (pending === 'restart' || pending === 'rollback') return t('updateRestarting');
  if (failure) return err(failure);
  if (release?.staged) return t('updateStaged') + ' · ' + release.staged;
  if (release?.available) return t('updateAvailable') + ' · ' + release.available;
  if (release?.checked) return t('updateLatest');
  if (release?.automatic) return t('updateAutomatic');
  if (release?.publicReleases) return t('updateManualHelp');
  return '';
}

function actions() {
  const action = (value: string, label: string, image: string, primary = false) =>
    `<button type="button" class="btn${primary ? ' primary' : ''}" data-act="desktop-update" data-v="${value}"
      aria-disabled="${Boolean(pending)}">${icon(image)}<span>${E(label)}</span></button>`;
  if (!release) return action('retry', t('retry'), 'refresh');
  const { configured, available, staged, publicReleases, canRollback } = release;
  return [
    (configured || publicReleases) && action('check', t('updateCheck'), 'refresh'),
    publicReleases && action('releases', t(available ? 'updateGet' : 'updatePage'), 'external', Boolean(available)),
    configured && available && available !== staged &&
      action('download', t('updateDownload') + (staged ? ' ' + available : ''), 'down', !staged),
    staged && action('restart', t('updateInstall'), 'refresh', true),
    canRollback && action('rollback', t('updateRollback'), 'refresh'),
  ].filter(Boolean).join('');
}

function state() {
  const text = statusText();
  const busy = pending && pending !== 'releases';
  const mark = busy ? 'refresh' : release?.staged ? 'check' : release?.available ? 'up' : release?.checked ? 'check' : '';
  const message = text ? `<span class="release-message${failure ? ' failed' : busy ? ' pending' : ''}">${mark && !failure ? icon(mark, 15) : ''}${E(text)}</span>` : '';
  return message + (release?.failed ? `<small>${E(t('updateRecovery'))} · ${E(release.failed)}</small>` : '');
}

export function releasePanel() {
  if (!release && !window.nuvoraWindow) return '';
  return `<section class="preferences-section release-panel" aria-labelledby="release-heading" data-busy="${E(pending)}">
    <h4 id="release-heading" data-release-heading tabindex="-1">${E(t('appUpdates'))}</h4>
    <div class="general-group release-body">
      <div class="release-info">
        <span class="release-current">${E(t('updateCurrent'))} ${E(release?.current ?? getBoot().version)}</span>
        <div class="release-state" role="status" aria-atomic="true">${state()}</div>
      </div>
      <div class="actions" aria-busy="${Boolean(pending)}">${actions()}</div>
    </div>
  </section>`;
}

// Keep the rest of the dialog intact, including focus in other controls.
function refreshPanel() {
  const panel = document.querySelector<HTMLElement>('#modal[open] .release-panel');
  if (!panel) return;
  const row = panel.querySelector<HTMLElement>('.actions')!;
  const focused = document.activeElement;
  const value = focused instanceof HTMLButtonElement && row.contains(focused) ? focused.dataset.v : undefined;
  panel.dataset.busy = pending;
  panel.querySelector('.release-current')!.textContent = t('updateCurrent') + ' ' + (release?.current ?? getBoot().version);
  panel.querySelector('.release-state')!.innerHTML = state();
  row.setAttribute('aria-busy', String(Boolean(pending)));
  if (pending) {
    for (const button of row.querySelectorAll('button')) button.setAttribute('aria-disabled', 'true');
    return;
  }
  row.innerHTML = actions();
  if (value) {
    const target = [...row.querySelectorAll('button')].find(b => b.dataset.v === value)
      ?? row.querySelector<HTMLButtonElement>('button.primary') ?? row.querySelector('button');
    target?.focus({preventScroll: true});
  }
}

export async function updateRelease(action: string) {
  if (pending || !Object.hasOwn(unavailable, action)) return;
  ++revision;
  pending = action;
  failure = '';
  refreshPanel();
  try {
    const result = await request(action === 'retry' ? undefined : action);
    if (!result) throw new Error('update_unavailable');
    release = result;
    if (action === 'restart' || action === 'rollback') return;
  } catch (error) {
    if (action === 'check' && release?.publicReleases) {
      release = {...release, checked: undefined, available: undefined};
    }
    failure = error instanceof Error && messages.has(error.message) ? error.message : unavailable[action];
  }
  pending = '';
  refreshPanel();
}
