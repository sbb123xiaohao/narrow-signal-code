import { For, Show, batch, createSignal, onCleanup } from 'solid-js';
import { Search } from 'lucide-solid';
import type { Core, HistoryMatch } from '../shared/contracts.js';
import { api, core, projectId } from '../web/ui.js';
import { t } from '../web/i18n.js';

export function createHistorySearch() {
  const [query, setQuery] = createSignal('');
  const [matches, setMatches] = createSignal<HistoryMatch[]>([]);
  const [attachmentsOnly, setAttachmentsOnly] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [searched, setSearched] = createSignal(false);
  const [error, setError] = createSignal('');
  let generation = 0;

  function clearResults() {
    generation++;
    batch(() => { setMatches([]); setError(''); setBusy(false); setSearched(false); });
  }

  function editQuery(text: string) {
    batch(() => { setQuery(text); clearResults(); });
  }

  async function search() {
    const text = query().trim();
    if (!text) { clearResults(); return; }
    const ticket = ++generation, scope = { core, projectId };
    const current = () => ticket === generation && core === scope.core && projectId === scope.projectId;
    batch(() => { setBusy(true); setError(''); setMatches([]); setSearched(false); });
    try {
      const queryString = new URLSearchParams({ q: text });
      if (attachmentsOnly()) queryString.set('scope', 'attachments');
      const result = await api<{ matches: HistoryMatch[] }>('history/search?' + queryString, undefined, scope.core);
      if (current()) batch(() => { setMatches(result.matches); setSearched(true); });
    } catch (reason) {
      if (current()) setError(reason instanceof Error ? reason.message : t('error'));
    } finally {
      if (current()) setBusy(false);
    }
  }

  function filterAttachments(enabled: boolean) {
    setAttachmentsOnly(enabled);
    if (query().trim()) void search();
  }

  onCleanup(() => { generation++; });
  return { query, editQuery, matches, attachmentsOnly, filterAttachments, busy, searched, error, reset: () => editQuery(''), search };
}

export function HistorySearchPanel(props: {
  state: ReturnType<typeof createHistorySearch>;
  core: Core;
  locale: string;
  untitled: string;
  openMatch(match: HistoryMatch): Promise<void>;
  tr(key: string, fallback: string): string;
}) {
  const { state, tr } = props;
  return <div class="panel-content history-content">
    <form class="file-filter history-search" onSubmit={event => { event.preventDefault(); void state.search(); }}>
      <Search size={14} />
      <input value={state.query()} onInput={event => state.editQuery(event.currentTarget.value)}
        placeholder={tr('historySearch', '搜索标题和消息')} aria-label={tr('historySearch', '搜索历史')} />
      <button type="submit" disabled={state.busy()}>{state.busy() ? '…' : tr('search', '搜索')}</button>
    </form>
    <label class="settings-check history-scope">
      <input type="checkbox" checked={state.attachmentsOnly()} onChange={event => state.filterAttachments(event.currentTarget.checked)} />
      <span>{tr('attachmentTextOnly', '仅搜索附件正文')}</span>
    </label>
    <Show when={state.error()}><p class="settings-error" role="alert">{state.error()}</p></Show>
    <Show when={state.searched() && !state.busy() && !state.matches().length}>
      <p class="history-empty">{tr('historyEmpty', '没有匹配的会话或消息')}</p>
    </Show>
    <div class="history-results">
      <For each={state.matches()}>{match =>
        <button class="history-result" onClick={() => void props.openMatch(match)}>
          <span class="history-result-top">
            <strong>{match.title || tr(match.main ? (props.core === 'daily' ? 'main' : 'projectSession') : 'untitled', props.untitled)}</strong>
            <time>{new Intl.DateTimeFormat(props.locale, { month: 'short', day: 'numeric' }).format(match.time)}</time>
          </span>
          <Show when={match.attachment}><small>{match.attachment}</small></Show>
          <Show when={match.snippet}><span class="history-snippet">{match.snippet}</span></Show>
        </button>
      }</For>
    </div>
  </div>;
}
