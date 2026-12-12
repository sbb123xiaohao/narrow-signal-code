import { saveRuntimeSettings } from '../web/runtime-settings.js';
import type { ConnectionsSnapshot } from '../shared/contracts.js';
import { workspace } from '../web/state.js';
import { lang, setLang, t } from '../web/i18n.js';
import { api, core, daily, guardDialogLoad, modal, projectId, toast } from '../web/ui.js';
import { getView } from '../web/state.js';
import { generateSkill, saveSkill, skillEditor } from '../web/skills.js';
import {
  accountScreen,
  addProvider,
  confirmDialog,
  discover,
  paintSettings,
  pickFile,
  providerForm,
  refreshWslSettings,
  settings,
  startTotp,
} from '../web/modals.js';
import { isAccountForm, sendAccountCode, submitSecurityForm } from '../web/account-security.js';
import { mediaSlots, petSourceKey, saveAsset, saveBg, setPref } from '../web/appearance.js';
import { showIntro } from '../web/intro.js';
import { setBackgroundScheduler, setDesktopPetVisible, setStartup } from '../web/personalization.js';
import { updateRelease } from '../web/updates.js';
import type { Conversation } from './conversation.js';

export function createPreferenceFeatures({
  conversation,
  reload: load,
  refreshHistory,
  appearanceChanged,
}: {
  conversation: Conversation;
  reload(id?: string, reset?: boolean, project?: string): Promise<void>;
  refreshHistory(): Promise<void>;
  appearanceChanged(): void;
}) {
  async function action(act: string, val: string, el?: HTMLElement) {
    if (act === 'settings' || act === 'models' || act === 'skills' || act === 'pref-tab') {
      if (act === 'pref-tab' && val === 'models-add') {
        await settings('models', true);
        return;
      }
      await settings(act === 'settings' ? 'general' : act === 'pref-tab' ? val : act);
      return;
    }
    if (act === 'intro-preview') {
      await showIntro(true);
      return;
    }
    if (act === 'personal-pet-frequency') {
      setPref('petFrequency', val);
      appearanceChanged();
      return;
    }
    if (act === 'personal-pet-source' && el instanceof HTMLSelectElement) {
      setPref(petSourceKey(core, projectId), val);
      await load(getView()?.session.id);
      if (el.isConnected && modal.open) {
        paintSettings();
        document.getElementById('pet-source')?.focus();
      }
      return;
    }
    if (act === 'personal-desktop-pet' && el instanceof HTMLInputElement) {
      const enabled = el.checked;
      el.disabled = true;
      try { await setDesktopPetVisible(enabled); }
      catch (error) { el.checked = !enabled; throw error; }
      finally { el.disabled = false; }
      return;
    }
    if (act === 'desktop-update') {
      const button = el instanceof HTMLButtonElement ? el : undefined;
      if (button) button.disabled = true;
      try {
        await updateRelease(val);
        if (val === 'restart' || val === 'rollback') toast(t('updateRestarting'));
        else if (el?.isConnected) paintSettings();
      } finally {
        if (button) button.disabled = false;
      }
      return;
    }
    if (
      act === 'personal-toggle' &&
      el instanceof HTMLInputElement &&
      ['intro', 'introFullscreen', 'greeting', 'pet', 'petFollow'].includes(val)
    ) {
      setPref(val, el.checked ? 'on' : 'off');
      if (val === 'pet' || val === 'petFollow') { appearanceChanged(); return; }
      paintSettings();
      return;
    }
    if (
      act === 'login-startup' ||
      act === 'update-startup' ||
      act === 'background-scheduler' ||
      act === 'repair-scheduler'
    ) {
      const checkbox = el instanceof HTMLInputElement ? el : null;
      const enabled = checkbox?.checked ?? true;
      if (checkbox) checkbox.disabled = true;
      try {
        await (act === 'background-scheduler' || act === 'repair-scheduler'
          ? setBackgroundScheduler(enabled)
          : setStartup(enabled));
        if (el?.isConnected) paintSettings();
      } catch (error) {
        if (checkbox) checkbox.checked = !enabled;
        throw error;
      } finally {
        if (checkbox) checkbox.disabled = false;
      }
      return;
    }
    if ((act === 'personal-upload' || act === 'personal-remove') && val === 'intro') {
      const file = act === 'personal-upload' ? (await pickFile(mediaSlots[val].accept))[0] : undefined;
      if (act === 'personal-upload' && !file) return;
      await saveAsset(val, file);
      if (el?.isConnected) paintSettings();
      return;
    }
    if (act === 'provider-add') {
      addProvider();
      return;
    }
    if (act === 'discover') {
      await discover();
      return;
    }
    if (act === 'background') {
      const f = (await pickFile(mediaSlots.background.accept))[0];
      if (f) await saveBg(f);
      paintSettings();
      return;
    }
    if (act === 'remove-bg') {
      await saveBg();
      paintSettings();
      return;
    }
    if (act === 'skill-toggle') {
      conversation.toggleSkill(val);
      paintSettings();
      return;
    }
    if (act === 'import-skill') {
      const f = (await pickFile('.md,text/markdown,text/plain'))[0];
      if (!f) return;
      if (f.size > 32768) throw Error(t('limit') + ' · 32 KiB');
      await api('skill', { name: f.name, body: await f.text() });
      await load();
      paintSettings();
      return;
    }
    if (act === 'skill-editor') {
      skillEditor();
      return;
    }
    if (act === 'sync-refresh') {
      await settings('sync');
      return;
    }
    if (act === 'account-send' && el instanceof HTMLButtonElement) {
      await sendAccountCode(val, el);
      return;
    }
    if (act === 'account-recover' || act === 'account-login') {
      if (act === 'account-login') await api('sync/login-cancel', {});
      if (!el?.isConnected || !modal.open) return;
      accountScreen(act === 'account-recover', el.closest('form'));
      await settings('sync');
      return;
    }
    if (act === 'live-open' || act === 'sync-pull') {
      const current = guardDialogLoad();
      const opened = await (act === 'live-open'
        ? api<{ session: string; project: string }>('sync/live-open', { id: val })
        : api<{ id: string }>('sync/pull', { id: val })).catch(error => {
        if (current()) throw error;
      });
      if (!opened || !current()) return;
      modal.close();
      if ('session' in opened) await load(opened.session, true, opened.project);
      else await load(opened.id, true);
      return;
    }
    if (act === 'live-remove') {
      confirmDialog('live-delete', t('liveRemove'), t('liveRemoveHelp'), val);
      return;
    }
    if (act === 'live-delete') {
      await api('sync/live-delete', { id: val });
      await settings('sync');
      return;
    }
    if (['live-start', 'live-now', 'live-toggle', 'live-detach'].includes(act)) {
      const id = getView().session.id;
      try {
        await api('sync/' + (act === 'live-toggle' ? 'live-enable' : act), { session: id, enabled: val === 'resume' });
      } catch (error) {
        if (modal.open) await settings('sync');
        throw error;
      }
      if (modal.open) await settings('sync');
      await refreshHistory();
      return;
    }
    if (act === 'sync-push') {
      const current = guardDialogLoad();
      try {
        await api('sync/push', { session: getView().session.id });
      } catch (error) {
        if (current()) throw error;
        return;
      }
      if (current()) await settings('sync');
      return;
    }
    if (act === 'sync-remove') {
      confirmDialog('sync-delete', t('remove'), t('history'), val);
      return;
    }
    if (act === 'sync-delete') {
      await api('sync/remove', { id: val });
      await settings('sync');
      return;
    }
    if (act === 'totp-start' && el instanceof HTMLButtonElement) {
      el.disabled = true;
      try {
        await startTotp();
      } finally {
        el.disabled = false;
      }
      return;
    }
    if (act === 'refresh-wsl') {
      await refreshWslSettings(el);
      return;
    }
    if (act === 'start-wsl') {
      const form = el?.closest('form');
      const select = form?.querySelector<HTMLSelectElement>('select[name="wslDistro"]');
      const result = await api<{ distro: string; connections: ConnectionsSnapshot }>(
        'connections/wsl/start', { distro: select?.value ?? '' }, 'work');
      if (await refreshWslSettings(el, result.connections)) {
        if (core === 'work') await load();
        toast(t('wslStarted') + ' ' + (result.distro || 'WSL'));
      }
      return;
    }
    if (act === 'add-cloud-conn') {
      const form = el?.closest('form');
      const nameEl = form?.querySelector<HTMLInputElement>('#cloud-conn-name');
      const endpointEl = form?.querySelector<HTMLInputElement>('#cloud-conn-endpoint');
      const kindEl = form?.querySelector<HTMLSelectElement>('#cloud-conn-kind');
      const name = nameEl?.value.trim() || '';
      const endpoint = endpointEl?.value.trim() || '';
      const kind = (kindEl?.value || 'custom') as 'api' | 'ssh' | 'sync' | 'custom';
      if (!name || !endpoint) return;
      const existing = workspace().boot()?.settings.cloudConnections || [];
      const id = crypto.randomUUID();
      const next = [...existing, { id, name, endpoint, kind }];
      await Promise.all([
        api('settings', { cloudConnections: next, activeCloudId: id }, 'daily'),
        api('settings', { cloudConnections: next, activeCloudId: id }, 'work'),
      ]);
      await load();
      if (el?.isConnected && modal.open) paintSettings();
      toast(t('saved'));
      return;
    }
    if (act === 'remove-cloud-conn') {
      const existing = workspace().boot()?.settings.cloudConnections || [];
      const next = existing.filter(c => c.id !== val);
      const activeCloudId = workspace().boot()?.settings.activeCloudId === val ? (next[0]?.id || '') : (workspace().boot()?.settings.activeCloudId || '');
      await Promise.all([
        api('settings', { cloudConnections: next, activeCloudId }, 'daily'),
        api('settings', { cloudConnections: next, activeCloudId }, 'work'),
      ]);
      await load();
      if (el?.isConnected && modal.open) paintSettings();
      return;
    }
    if (act === 'logout') {
      await api('sync/logout', {});
      await settings('sync');
    }
  }

  async function submit(form: HTMLFormElement, d: FormData, submitter: HTMLElement | null) {
    const formId = form.getAttribute('id'),
      fields = Object.fromEntries(d);
    if (formId === 'model-form') {
      const target = core;
      const changes = providerForm();
      const payload = { ...changes, active: changes.provider.id };
      const save = form.querySelector<HTMLButtonElement>('button.primary')!;
      save.disabled = true;
      try {
        await api('settings', payload, target);
        if (core === target) await load();
        if (modal.open && form.isConnected) modal.close();
        toast(t('saved'));
      } finally {
        save.disabled = false;
      }
      return;
    }
    if (formId === 'general-form') {
      const cloudPatch = d.has('activeCloudId') ? { activeCloudId: d.get('activeCloudId') } : {};
      const trim = d.has('trim');
      await Promise.all([
        api('settings', { trim, ...cloudPatch }, 'daily'),
        api(
          'settings',
          {
            trim,
            ...(d.has('wslDistro') ? { wslDistro: d.get('wslDistro') } : {}),
            ...(d.has('sandboxMode') ? { sandboxMode: d.get('sandboxMode') } : {}),
            ...cloudPatch,
          },
          'work',
        ),
      ]);
      setLang(String(d.get('locale')));
      setPref('theme', String(d.get('theme')));
      for (const key of ['motion', 'sound']) setPref(key, d.has(key) ? 'on' : 'off');
      appearanceChanged();
      if (form.isConnected && modal.open) modal.close();
      await load();
      toast(t('saved'));
      return;
    }
    if (formId === 'runtime-components-form') {
      const buttons = form.querySelectorAll<HTMLButtonElement>('button');
      if (form.getAttribute('aria-busy') === 'true') return;
      form.setAttribute('aria-busy', 'true');
      buttons.forEach(button => button.disabled = true);
      try {
        await saveRuntimeSettings(d, submitter instanceof HTMLButtonElement && submitter.value === 'reset');
        await load();
        if (form.isConnected && modal.open) paintSettings();
        toast(t('saved'));
      } finally {
        form.removeAttribute('aria-busy');
        buttons.forEach(button => button.disabled = false);
      }
      return;
    }
    if (formId === 'skill-draft') {
      await generateSkill(form, d);
      return;
    }
    if (formId === 'skill-save') {
      if (!(await saveSkill(form, d))) return;
      await load();
      if (modal.open && form.isConnected) paintSettings();
      return;
    }
    if (formId === 'sync-auth') {
      if (form.getAttribute('aria-busy') === 'true') return;
      const which = (submitter as HTMLButtonElement | null)?.value === 'register' ? 'register' : 'login';
      form.setAttribute('aria-busy', 'true');
      try {
        await api('sync/' + which, { ...fields, locale: lang() });
        if (form.isConnected && modal.open) {
          accountScreen(false, form);
          await settings('sync');
        }
      } finally {
        form.removeAttribute('aria-busy');
      }
      return;
    }
    if (isAccountForm(formId)) {
      const route = await submitSecurityForm(form, fields);
      if (!route || !form.isConnected || !modal.open) return;
      if (route === 'password-reset' || route === 'password-change') {
        accountScreen(false, form);
        toast(t('accountPasswordUpdated'));
      }
      await settings('sync');
    }
  }

  modal.addEventListener('input', event => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || target.id !== 'preferences-search') return;
    const query = target.value.trim().toLowerCase();
    for (const tab of modal.querySelectorAll<HTMLButtonElement>('.preftab')) {
      const text = (tab.textContent ?? '').toLowerCase();
      tab.hidden = Boolean(query) && !text.includes(query);
    }
    for (const group of modal.querySelectorAll<HTMLElement>('[data-nav-group]')) {
      let next = group.nextElementSibling;
      let anyVisible = false;
      while (next && !next.hasAttribute('data-nav-group')) {
        if (next instanceof HTMLButtonElement && !next.hidden) { anyVisible = true; break; }
        next = next.nextElementSibling;
      }
      group.hidden = !anyVisible;
    }
  });

  return { action, submit };
}
