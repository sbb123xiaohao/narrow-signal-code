import { For, Show, batch, createEffect, createMemo, createSignal, on, onCleanup } from 'solid-js';
import { FileText, Search } from 'lucide-solid';
import type { Core, HistoryMatch, HistoryPage } from '../shared/contracts.js';
import { indexHistory } from '../shared/history-match.js';
import { sentAttachment } from '../web/history.js';
import { api, core, projectId } from '../web/ui.js';
import { t } from '../web/i18n.js';

export function createHistorySearch(readSession:()=>string|undefined) {
  // A sync poll can replace the whole view for an unrelated task or tab.
  // Only a different session ID invalidates a session-scoped search.
  const activeSession = createMemo(readSession);
  const [query, setQuery] = createSignal('');
  const [matches, setMatches] = createSignal<HistoryMatch[]>([]);
  const [attachmentsOnly, setAttachmentsOnly] = createSignal(false);
  const [currentOnly, setCurrentOnly] = createSignal(false);
  const [next, setNext] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const [searched, setSearched] = createSignal(false);
  const [error, setError] = createSignal('');
  let generation = 0;

  function clearResults() {
    generation++;
    batch(() => { setMatches([]); setNext(''); setError(''); setBusy(false); setSearched(false); });
  }

  function editQuery(text: string) {
    batch(() => { setQuery(text); clearResults(); });
  }

  async function search(append=false) {
    const text = query().trim();
    const session=currentOnly()?activeSession():undefined;
    if (!text || (currentOnly()&&!session)) { clearResults(); return; }
    if (append&&(!next()||busy()))return;
    const ticket = ++generation, scope = { core, projectId };
    const current = () => ticket === generation && core === scope.core && projectId === scope.projectId &&
      (!session || session===activeSession());
    batch(() => {
      setBusy(true); setError('');
      if(!append){setMatches([]);setNext('');setSearched(false);}
    });
    try {
      const queryString = new URLSearchParams({ q: text });
      if (attachmentsOnly()) queryString.set('scope', 'attachments');
      if (session)queryString.set('session',session);
      if (append)queryString.set('cursor',next());
      const result = await api<HistoryPage>('history/search?' + queryString, undefined, scope.core);
      if (current()) batch(() => {
        setMatches(previous=>append?[...previous,...result.matches]:result.matches);
        setNext(result.next??'');
        setSearched(true);
      });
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
  function filterSession(enabled:boolean) {
    setCurrentOnly(enabled);
    if(query().trim())void search();
  }

  createEffect(on(activeSession,()=>{if(currentOnly())clearResults();},{defer:true}));
  onCleanup(() => { generation++; });
  function reset() {
    batch(() => { setAttachmentsOnly(false); setCurrentOnly(false); editQuery(''); });
  }
  return { query, editQuery, matches, next, currentOnly, filterSession, attachmentsOnly, filterAttachments, busy, searched, error, reset, search, clearResults };
}

function highlight(value:string,query:string) {
  const text=value.normalize('NFC');
  const hit=indexHistory(text)(query.trim().replace(/\s+/g,' '),true).at(0);
  return hit?<>{text.slice(0,hit.start)}<mark>{text.slice(hit.start,hit.end)}</mark>{text.slice(hit.end)}</>:text;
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
      <input type="search" maxLength={100} value={state.query()} onInput={event => state.editQuery(event.currentTarget.value)}
        placeholder={tr('historySearch', '搜索标题和消息')} aria-label={tr('historySearch', '搜索历史')} />
      <button type="submit" disabled={state.busy()}>{state.busy() ? '…' : tr('search', '搜索')}</button>
    </form>
    <div class="history-filters">
    <label class="settings-check history-current">
      <input type="checkbox" checked={state.currentOnly()} onChange={event=>state.filterSession(event.currentTarget.checked)}/>
      <span>{tr('historyCurrent','仅当前会话')}</span>
    </label>
    <label class="settings-check history-scope">
      <input type="checkbox" checked={state.attachmentsOnly()} onChange={event => state.filterAttachments(event.currentTarget.checked)} />
      <span>{tr('attachmentTextOnly', '仅搜索附件正文')}</span>
    </label>
    </div>
    <Show when={state.searched() && !state.busy() && !state.matches().length}>
      <p class="history-empty">{tr('historyEmpty', '没有匹配的会话或消息')}</p>
    </Show>
    <Show when={state.matches().length}>
      <small class="history-count" role="status">{tr('historyShown','已显示')} · {state.matches().length}{state.next()?'+':''}</small>
    </Show>
    <div class="history-results" aria-busy={state.busy()}>
      <For each={state.matches()}>{match =>
        <div class="history-entry">
        <button class="history-result" onClick={() => void props.openMatch(match)}>
          <span class="history-result-top">
            <strong>{match.title ? highlight(match.title,state.query()) : tr(match.main ? (props.core === 'daily' ? 'main' : 'projectSession') : 'untitled', props.untitled)}</strong>
            <time>{new Intl.DateTimeFormat(props.locale, { month: 'short', day: 'numeric' }).format(match.time)}</time>
          </span>
          <Show when={match.attachment}><small>{match.attachment}</small></Show>
          <Show when={match.snippet}><span class="history-snippet">{highlight(match.snippet,state.query())}</span></Show>
        </button>
        <Show when={match.attachment && match.message && match.part!==undefined}>
          <button type="button" class="icon-button history-preview" title={tr('sentAttachment','已发送的附件')}
            aria-label={tr('sentAttachment','已发送的附件')+' · '+match.attachment}
            onClick={()=>sentAttachment(match.session,match.message!,match.part!,match.attachment!,state.query())}>
            <FileText size={15} aria-hidden="true"/>
          </button>
        </Show>
        </div>
      }</For>
    </div>
    <Show when={state.error()}><p class="settings-error" role="alert">{state.error()}</p></Show>
    <Show when={state.next()}>
      <button type="button" class="button quiet history-more" disabled={state.busy()} onClick={()=>void state.search(true)}>
        {state.busy()?'…':tr('historyMore','加载更多结果')}
      </button>
    </Show>
  </div>;
}
