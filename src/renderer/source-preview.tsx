import { For, Show, batch, createEffect, createMemo, createSignal, onCleanup, onMount } from 'solid-js';
import { ArrowLeft, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Copy, RefreshCw, Search } from 'lucide-solid';
import { indexSource, type SourceDocument, type SourceLocation } from '../shared/source-preview.js';
import { api, size } from '../web/ui.js';
import { t } from '../web/i18n.js';
import './source-preview.css';

const pageSize=100;
type Position={line:number;column?:number;length?:number};

export function SourcePreview(props:{
  target:SourceLocation;
  selected:boolean;
  toggle():void;
  close():void;
  notify(message:string):void;
  locale:string;
}) {
  const [file,setFile]=createSignal<SourceDocument>();
  const [error,setError]=createSignal('');
  const [query,setQuery]=createSignal('');
  const [hit,setHit]=createSignal(0);
  const [cursor,setCursor]=createSignal<Position>({line:props.target.line??1,column:props.target.column});
  const label=(key:string)=>{props.locale;return t(key);};
  let request:AbortController|undefined;
  let root!:HTMLDivElement, search:HTMLInputElement|undefined;
  const index=createMemo(()=>indexSource(file()?.text??''));
  const count=()=>index().count;
  const matches=createMemo(()=>index().find(query()));
  const current=createMemo<Position>(()=>{
    if(matches().length) return {...index().at(matches()[hit()]),length:query().length};
    const selected=cursor();
    return selected.line<=count()?selected:{line:count()};
  });
  const first=()=>Math.max(0,Math.floor((current().line-1)/pageSize))*pageSize+1;
  const last=()=>Math.min(first()+pageSize-1,count());
  const rows=createMemo(()=>Array.from({length:last()-first()+1},(_,i)=>first()+i));
  const stale=()=>Boolean((props.target.version && props.target.version!==file()?.version) ||
    (props.target.line && props.target.line>count()));

  async function load() {
    request?.abort();
    const next=new AbortController();
    request=next;
    batch(()=>{setFile(undefined);setError('');setHit(0);});
    try {
      const data=await api<SourceDocument>('file?path='+encodeURIComponent(props.target.path)+'&preview=1',undefined,'work',next.signal);
      if(!next.signal.aborted)setFile(data);
    } catch(reason) {
      if(!next.signal.aborted)setError(reason instanceof Error?reason.message:t('error'));
    }
  }
  onMount(()=>{
    root.closest('.panel-content')?.scrollTo(0,0);
    void load();
  });
  onCleanup(()=>request?.abort());

  createEffect(()=>{
    if(!file())return;
    const target=current();
    const frame=requestAnimationFrame(()=>{
      const row=root.querySelector<HTMLElement>('[data-line="'+target.line+'"]');
      const area=root.querySelector('pre');
      if(!area||!row)return;
      area.scrollTop=row.offsetTop-(area.clientHeight-row.offsetHeight)/2;
      const mark=row.querySelector('mark');
      area.scrollLeft=mark?Math.max(0,mark.offsetLeft-area.clientWidth/2):0;
    });
    onCleanup(()=>cancelAnimationFrame(frame));
  });
  function jump(number:number) {
    if(!Number.isSafeInteger(number)||number<1||number>count())return;
    batch(()=>{setQuery('');setHit(0);setCursor({line:number});});
  }
  function step(delta:number) {
    const total=matches().length;
    if(total)setHit(i=>(i+delta+total)%total);
  }
  async function copy() {
    try { await navigator.clipboard.writeText(props.target.path); props.notify(t('copied')); }
    catch { props.notify(t('copyFailed')); }
  }
  function lineContent(number:number) {
    const text=index().line(number);
    const target=current();
    if(number!==target.line||!target.column||target.column>text.length)return text;
    let start=target.column-1;
    if(start>0&&/[\uDC00-\uDFFF]/.test(text.charAt(start)))start--;
    const end=start+(target.length??(text.codePointAt(start)!>0xffff?2:1));
    return <>{text.slice(0,start)}<mark>{text.slice(start,end)}</mark>{text.slice(end)}</>;
  }
  return <div class="source-preview" ref={root} onKeyDown={event=>{
    if(search && (event.ctrlKey||event.metaKey) && event.key.toLowerCase()==='f'){
      event.preventDefault();search.focus();search.select();
    }
  }}>
    <div class="source-header">
      <button class="subtle-link" onClick={props.close}><ArrowLeft size={14}/>{label('files')}</button>
      <div class="source-tools">
        <button class="icon-button" title={label('copyFilePath')} aria-label={label('copyFilePath')} onClick={()=>void copy()}><Copy size={14}/></button>
        <button class="icon-button" title={label('refresh')} aria-label={label('refresh')} onClick={()=>void load()}><RefreshCw size={14}/></button>
        <button class="subtle-link" classList={{selected:props.selected}} disabled={!file()?.canAttach&&!props.selected}
          onClick={props.toggle}>{label(props.selected?'removeContext':'addContext')}</button>
      </div>
    </div>
    <div class="source-path"><bdi>{props.target.path}</bdi></div>
    <Show when={file()} fallback={<pre role="status" class="source-status">{error()||label('loading')}</pre>}>{data=><>
      <Show when={stale()}><p class="source-warning" role="status">{label('sourceChanged')}</p></Show>
      <Show when={!data().canAttach}><p class="panel-help">{size(data().bytes)} · {label('sourceReadOnly')}</p></Show>
      <Show when={count()} fallback={<pre class="source-status">{label('sourceEmpty')}</pre>}>
        <div class="source-find">
          <Search size={14} aria-hidden="true"/>
          <input type="search" ref={search} maxlength={160} value={query()} placeholder={label('sourceSearch')}
            aria-label={label('sourceSearch')} onInput={e=>batch(()=>{setHit(0);setQuery(e.currentTarget.value);})}
            onKeyDown={event=>{
              if(event.isComposing)return;
              if(event.key==='Enter'){event.preventDefault();step(event.shiftKey?-1:1);}
              if(event.key==='Escape'&&query()){
                event.preventDefault();event.stopPropagation();setQuery('');
              }
            }}/>
          <Show when={query()}><small role="status">{matches().length?hit()+1:0}/{matches().length}</small></Show>
          <button class="icon-button" disabled={!matches().length} aria-label={label('sourcePrevious')} title={label('sourcePrevious')} onClick={()=>step(-1)}><ChevronUp size={15}/></button>
          <button class="icon-button" disabled={!matches().length} aria-label={label('sourceNext')} title={label('sourceNext')} onClick={()=>step(1)}><ChevronDown size={15}/></button>
        </div>
        <pre class="source-lines" tabindex="0" aria-label={props.target.path} style={{'--gutter':String(count()).length+2+'ch'}}><For each={rows()}>{number=>
          <span data-line={number} classList={{'current-line':number===current().line}}>{lineContent(number)}{number<last()?'\n':''}</span>
        }</For></pre>
        <div class="source-pages">
          <label>{label('sourceLine')} <input type="number" min="1" max={count()} value={current().line}
            aria-label={label('sourceJump')} title={label('sourceJump')} onChange={e=>{
              jump(e.currentTarget.valueAsNumber);
              e.currentTarget.value=String(current().line);
            }} onKeyDown={event=>{
              if(event.key==='Enter'){event.preventDefault();event.currentTarget.blur();}
            }}/></label>
          <small>{first()}–{last()} / {count()}</small>
          <Show when={count()>pageSize}>
            <button class="icon-button" aria-label={label('sourcePrevPage')} title={label('sourcePrevPage')} disabled={first()===1}
              onClick={()=>jump(first()-pageSize)}><ChevronLeft size={15}/></button>
            <button class="icon-button" aria-label={label('sourceNextPage')} title={label('sourceNextPage')} disabled={last()===count()}
              onClick={()=>jump(last()+1)}><ChevronRight size={15}/></button>
          </Show>
        </div>
      </Show>
    </>}</Show>
  </div>;
}
