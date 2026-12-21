import { For, Show, createMemo, createSignal } from 'solid-js';
import { ChevronRight, Search } from 'lucide-solid';
import { t } from '../web/i18n.js';
import { api, size, toast } from '../web/ui.js';
import { resultUrl, searchServiceName, type SearchResult } from '../shared/web-search.js';
import { workspaceToolSource, workspaceOperations, type PluginCall } from '../shared/plugins.js';
import type { SourceLocation } from '../shared/source-preview.js';

export function workspaceTitle(call: PluginCall) {
  if (call.plugin !== workspaceToolSource || !workspaceOperations.some(op => op === call.tool)) return;
  const {path, other, name, pattern, query, directory, stream} = call.args;
  const target = [path, other, name, query, pattern, directory, stream].filter(Boolean).join(' · ');
  return [t('workAction.' + call.tool), target].filter(Boolean).join(' · ');
}

type Row = {path?: string; bytes?: number; directory?: boolean; line?: number; column?: number; text?: string; kind?: string};
type Output = {results: Row[]; version?:string; next?: string; skipped?: number; indexTruncated?: boolean; navigation?: {method?: string; partial?: boolean}};

// The host records the operation separately from a manifest's tool alias.
// A replacement executor may return arbitrary JSON and has no disk snapshot.
function sourceOperation(call:PluginCall) {
  if (call.toolExecutor || call.status!=='done')return;
  return workspaceOperations.find(op=>call.target?.startsWith('workspace:'+op+':'));
}

function sourceLocation(call:PluginCall,row:Row,version?:string):SourceLocation|undefined {
  const operation=sourceOperation(call);
  if(!operation || row.directory || operation==='read-result')return;
  const path=row.path??(operation==='compare-files'&&row.kind==='add'?call.args.other:call.args.path);
  if(typeof path!=='string'||!path)return;
  return {path,line:row.line,column:row.column,version};
}

function readRows(call: PluginCall): Output | undefined {
  if (!call.output || !sourceOperation(call)) return;
  try {
    const page = JSON.parse(call.output);
    if (!Array.isArray(page?.results) || !page.results.every((row: Row) => row &&
      (typeof row.path === 'string' || typeof row.text === 'string'))) return;
    return page;
  } catch { return; }
}

function webResults(call: PluginCall) {
  if (!call.output || !searchServiceName(call.target) || call.toolExecutor || call.status !== 'done') return;
  try {
    const data = JSON.parse(call.output);
    if (!Array.isArray(data?.results)) return;
    const rows = (data.results as SearchResult[]).slice(0,5).flatMap((item,index) => {
      const url = resultUrl(item?.url);
      if (!url || typeof item.title !== 'string') return [];
      const snippet = typeof item.snippet === 'string'
        ? item.snippet.replace(/(^|\s)#{1,6}\s+/g,'$1').replace(/\x60+/g,'').replace(/\*\*([^*]+)\*\*/g,'$1')
        : '';
      return [{url,index,title:item.title,snippet}];
    });
    return {rows,summary:typeof data.summary==='string' ? data.summary : ''};
  } catch { return; }
}

export function ToolOutput(props: {call: PluginCall; session:string; canContinue?:boolean;openSource(location:SourceLocation):void}) {
  const web = createMemo(() => webResults(props.call));
  const page = createMemo(() => readRows(props.call));
  const [expanded, setExpanded] = createSignal(false);
  const [raw, setRaw] = createSignal(false);
  const formatted = () => {
    const output = props.call.output!;
    try { return JSON.stringify(JSON.parse(output), null, 2); }
    catch { return output; }
  };
  return <Show when={page()} fallback={
    <Show when={web()} fallback={<pre>{formatted()}</pre>}>{data => <details class="web-evidence" open={props.canContinue}>
      <summary>
        <Search size={14} aria-hidden="true" />
        <span title={String(props.call.args.query)}>{searchServiceName(props.call.target)} · {String(props.call.args.query)}</span>
        <small>{t('webSources')} · {data().rows.length}</small>
        <ChevronRight size={14} aria-hidden="true" />
      </summary>
      <Show when={data().summary}><p>{data().summary}</p></Show>
      <ol>
        <For each={data().rows} fallback={<li>{t('workNoResults')}</li>}>{row =>
          <li>
            <a target="_blank" rel="noopener noreferrer" href={row.url.href} title={row.url.href} onClick={event => {
              if (!window.nuvoraWindow) return;
              event.preventDefault();
              void api('web-search/open',{session:props.session,id:props.call.id,index:row.index})
                .catch(error=>toast(error.message));
            }}>{row.title}</a>
            <small>{row.url.hostname}</small>
            <Show when={row.snippet}><p>{row.snippet}</p></Show>
          </li>
        }</For>
      </ol>
      <Show when={props.canContinue}>
        <button class="subtle-link" data-act="plugin-continue" data-v={props.call.id}>{t('pluginContinue')}</button>
      </Show>
    </details>}</Show>
  }>{data => <>
    <div class="workspace-evidence">
      <For each={expanded() ? data().results : data().results.slice(0, 4)} fallback={<small>{t('workNoResults')}</small>}>
        {row => <div class="evidence-line">
          <Show when={sourceLocation(props.call,row,data().version)} keyed fallback={<>
            <Show when={row.path}><bdi>{row.path}{row.directory?'/':''}</bdi></Show>
            <Show when={row.line!=null}><small>{row.line}</small></Show>
          </>}>{target=>{
            const line=target.line?':'+target.line+((target.column??0)>1?':'+target.column:''):'';
            const title=()=>t('sourceOpen')+' · '+target.path+line;
            return <button type="button" class="evidence-source" title={title()} aria-label={title()} onClick={()=>props.openSource(target)}>
              <Show when={row.path}><bdi>{row.path}</bdi></Show>
              <Show when={line}><small>{row.path?line:line.slice(1)}</small></Show>
            </button>;
          }}</Show>
          <Show when={row.bytes != null}><small>{size(row.bytes!)}</small></Show>
          <Show when={row.text != null}><code>{row.kind === 'add' ? '+ ' : row.kind === 'remove' ? '− ' : ''}{row.text}</code></Show>
        </div>}
      </For>
    </div>
    <div class="evidence-notes">
      <Show when={data().results.length > 4}>
        <button class="subtle-link" aria-expanded={expanded()} onClick={() => setExpanded(!expanded())}>
          {t(expanded() ? 'workHideRows' : 'workMoreRows')} · {data().results.length}
        </button>
      </Show>
      <Show when={data().next || data().indexTruncated || data().navigation?.partial}>
        <small>{t('workIncomplete')}</small>
      </Show>
      <Show when={Boolean(data().skipped)}><small>{t('workSkipped').replace('{n}', String(data().skipped))}</small></Show>
      <Show when={data().navigation?.method === 'lexical'}><small>{t('workLexical')}</small></Show>
    </div>
    <details class="raw-evidence" onToggle={event => setRaw(event.currentTarget.open)}>
      <summary>{t('workRaw')}</summary>
      <small>{t('projectExploration')} / {sourceOperation(props.call)}</small>
      <Show when={raw()}><pre>{formatted()}</pre></Show>
    </details>
  </>}</Show>;
}
