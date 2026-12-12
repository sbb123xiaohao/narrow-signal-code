import { For, Show, createMemo, createSignal, onCleanup, onMount } from 'solid-js';
import { render } from 'solid-js/web';
import { Keyboard, Search } from 'lucide-solid';
import { isEditableShortcut, shortcutIds, shortcutModifiers } from '../shared/shortcuts.js';
import type { EditableShortcutId, ShortcutChange, ShortcutId } from '../shared/shortcuts.js';
import { t } from '../web/i18n.js';
import { Modal } from './modal.js';
import { shortcutFromEvent, shortcutIsComposing } from './shortcut-input.js';
import { formatShortcut, normalizeShortcutSearch, shortcutName } from './shortcut-labels.js';
import { shortcutPreferences } from './shortcut-preferences.js';

type Capture = { id: EditableShortcutId | null };

function ShortcutSettings() {
  const [query, setQuery] = createSignal('');
  const [capture, setCapture] = createSignal<Capture>();
  const [saving, setSaving] = createSignal(false);
  const captureName = () => {
    const id = capture()?.id;
    return id ? shortcutName(id) : t('shortcutSearchKey');
  };
  const [status, setStatus] = createSignal('');
  const [error, setError] = createSignal('');
  const labelFor = (id: ShortcutId) =>
    formatShortcut(shortcutPreferences.binding(id), shortcutPreferences.platform());

  const filtered = createMemo(() => {
    const text = query().trim().toLowerCase();
    const key = normalizeShortcutSearch(text);
    return !text ? shortcutIds : shortcutIds.filter(id =>
      shortcutName(id).toLowerCase().includes(text) ||
      (key && normalizeShortcutSearch(labelFor(id)).includes(key)));
  });

  function startCapture(id: EditableShortcutId | null) {
    setError('');
    setStatus('');
    setCapture({ id });
  }

  function cancelCapture() {
    setCapture(undefined);
    setError('');
  }

  async function save(change: ShortcutChange) {
    if (saving()) return false;
    setSaving(true);
    setStatus('');
    setError('');
    try {
      const result = await shortcutPreferences.change(change);
      if (result.ok) {
        setStatus(t('shortcutSaved'));
        return true;
      }
      const message = result.reason === 'conflict'
        ? t('shortcutConflict').replace('{action}', shortcutName(result.id)).replace('{other}', shortcutName(result.other))
        : t(result.reason === 'reserved' ? 'shortcutReserved' : 'shortcutInvalid');
      setError(message);
    } catch {
      setError(t('shortcutSaveFailed'));
    } finally {
      setSaving(false);
    }
    return false;
  }

  async function record(event: KeyboardEvent) {
    const session = capture();
    if (!session || event.defaultPrevented || shortcutIsComposing(event) ||
        !document.hasFocus() || event.key === 'Escape') return;
    if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey) return;
    event.preventDefault();
    if (saving() || event.repeat || shortcutModifiers.some(key => event.key === key)) return;
    const binding = shortcutFromEvent(event);
    if (!binding) {
      setError(t('shortcutInvalid'));
      return;
    }
    if (session.id === null) {
      setQuery(formatShortcut(binding, shortcutPreferences.platform()));
      cancelCapture();
    } else if (await save({ type: 'assign', id: session.id, binding }) && capture() === session) {
      cancelCapture();
    }
  }

  function cancelOnBlur() { if (capture()) cancelCapture(); }
  onMount(() => window.addEventListener('blur', cancelOnBlur));
  onCleanup(() => window.removeEventListener('blur', cancelOnBlur));

  return (
    <section class="shortcut-settings" aria-labelledby="shortcut-heading">
      <div class="shortcut-settings-heading">
        <h3 id="shortcut-heading">{t('shortcuts')}</h3>
        <button type="button" class="btn" disabled={saving()} onClick={() => void save({ type: 'resetAll' })}>
          {t('shortcutResetAll')}
        </button>
      </div>
      <div class="shortcut-filter">
        <label class="shortcut-search">
          <Search size={16} aria-hidden="true" />
          <input type="search" aria-label={t('shortcutSearch')} placeholder={t('shortcutSearch')}
            value={query()} onInput={event => setQuery(event.currentTarget.value)} />
        </label>
        <button type="button" class="btn" disabled={saving()} onClick={() => startCapture(null)}>
          <Keyboard size={16} aria-hidden="true" />
          {t('shortcutSearchKey')}
        </button>
      </div>
      <ul class="shortcut-list">
        <For each={filtered()}>{id => (
          <li class="shortcut-row" data-shortcut-id={id}>
            <span class="shortcut-name">{shortcutName(id)}</span>
            <Show when={labelFor(id)} fallback={<span class="shortcut-unbound">{t('shortcutUnbound')}</span>}>
              {text => <kbd>{text()}</kbd>}
            </Show>
            <div class="shortcut-row-actions">
              {isEditableShortcut(id) ? <>
                <button type="button" class="btn" disabled={saving()} onClick={() => startCapture(id)}
                  aria-label={t('shortcutChange') + ' · ' + shortcutName(id)}>{t('shortcutChange')}</button>
                <button type="button" class="btn" disabled={saving()}
                  onClick={() => void save({ type: 'assign', id, binding: null })}
                  aria-label={t('shortcutClear') + ' · ' + shortcutName(id)}>{t('shortcutClear')}</button>
                <button type="button" class="btn" disabled={saving()}
                  onClick={() => void save({ type: 'reset', id })}
                  aria-label={t('shortcutReset') + ' · ' + shortcutName(id)}>{t('shortcutReset')}</button>
              </> : <span class="shortcut-unbound">{t('shortcutFixed')}</span>}
            </div>
          </li>
        )}</For>
      </ul>
      <Show when={!filtered().length}><p class="hint">{t('shortcutNoResults')}</p></Show>
      <p class="shortcut-status" role="status">{status()}</p>
      <Show when={error() && !capture()}><p class="formerror" role="alert">{error()}</p></Show>
      <Modal open={Boolean(capture())} close={() => { if (!saving()) cancelCapture(); }}
        class="shortcut-capture" titleId="shortcut-capture-heading">
        <header class="dialoghead">
          <h2 id="shortcut-capture-heading">{captureName()}</h2>
        </header>
        <div class="shortcut-capture-body">
          <p id="shortcut-capture-help">{t('shortcutCapture')}</p>
          <input readonly autofocus aria-label={t('shortcutCaptureInput')} aria-describedby="shortcut-capture-help"
            placeholder={t('shortcutCaptureInput')} onKeyDown={record} />
          <Show when={error()}><p class="formerror" role="alert">{error()}</p></Show>
          <div class="dialogactions">
            <button type="button" class="btn" disabled={saving()} onClick={cancelCapture}>{t('cancel')}</button>
          </div>
        </div>
      </Modal>
    </section>
  );
}

export function mountShortcutSettings(root: HTMLElement) {
  return render(() => <ShortcutSettings />, root.querySelector<HTMLElement>('[data-shortcut-settings]')!);
}
