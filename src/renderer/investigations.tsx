import {createSignal,For,Show,onCleanup} from 'solid-js';
import {ListChecks,X} from 'lucide-solid';
import {showDialog} from '../web/modal-focus.js';
import {api} from '../web/ui.js';
import {err,t} from '../web/i18n.js';
import {promptTextLimit,type Investigation} from '../shared/contracts.js';

type Props={session:string; paths:string[]; busy:boolean; model?:string; draft:string; use(text:string):void;open(id:string):void};
const sourceLabel=(item:Investigation['evidence'][number])=>item.path+':'+item.start+'–'+item.end;
export function Investigations(props:Props){
  let dialog!:HTMLDialogElement,disposed=false,seq=0,defaultPaths='';
  const [questions,setQuestions]=createSignal(''),[paths,setPaths]=createSignal(''),[tasks,setTasks]=createSignal<Investigation[]>([]);
  const [busy,setBusy]=createSignal(false),[selected,setSelected]=createSignal<string[]>([]),[error,setError]=createSignal('');
  const lines=(text:string)=>text.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
  const count=()=>lines(questions()).length;
  const files=()=>paths().split(/\r\n?|\n/).filter(name=>name.trim()).map(name=>{
    const match=/^(.*?):(\d+)-(\d+)$/.exec(name);
    return match?{path:match[1],start:Number(match[2]),end:Number(match[3])}:{path:name};
  });
  const summary=()=>tasks().filter(item=>item.status==='done' && selected().includes(item.id)).map(item=>
    [item.question,item.result,item.evidence.map(sourceLabel).join(' · ')].join('\n')).join('\n\n');
  const quotedDraft=()=>[props.draft,t('invQuote'),summary()].filter(Boolean).join('\n\n');
  onCleanup(()=>{disposed=true;seq++;});
  async function fetchTasks(action:string,fields:Record<string,unknown>={}){
    const ticket=++seq;
    const submitted=questions();
    setError('');
    if (action!=='wait') setBusy(true);
    try {
      const rows=await api<Investigation[]>('agent/investigate',{session:props.session,action,...fields});
      if(disposed || ticket!==seq) return;
      setTasks(rows);
      if (action==='start' && questions()===submitted) setQuestions('');
      const active=rows.find(item=>item.status==='running');
      if (active && dialog.open) queueMicrotask(()=>{if(ticket===seq && dialog.open) void fetchTasks('wait',{id:active.id});});
    } catch(e) {if(!disposed && ticket===seq)setError((e as Error).message);}
    finally {if(!disposed && ticket===seq)setBusy(false);}
  }
  function start(){
    void fetchTasks('start',{confirm:true,tasks:lines(questions()).map(question=>({question,files:files()}))});
  }
  return <>
    <button type="button" class="agent-trigger" data-testid="investigate" onClick={()=>{
      const nextPaths=props.paths.join('\n');
      if (!paths().trim() || paths()===defaultPaths) setPaths(nextPaths);
      defaultPaths=nextPaths;
      showDialog(dialog);void fetchTasks('list');
    }}><ListChecks size={15}/><strong>{t('invTitle')}</strong></button>
    <dialog ref={dialog} class="feature-dialog agent-dialog" aria-labelledby="inv-title" onClose={()=>{seq++;setBusy(false);}}>
      <header class="agent-head"><h2 id="inv-title">{t('invTitle')}</h2>
        <button class="icon-button" aria-label={t('close')} onClick={()=>dialog.close()}><X size={18}/></button>
      </header>
      <label>{t('invQuestions')}<textarea rows="3" maxlength="8003" value={questions()} onInput={e=>setQuestions(e.currentTarget.value)} /></label>
      <label>{t('invSource')}<textarea rows="2" placeholder="src/main.ts:1-80" value={paths()} onInput={e=>setPaths(e.currentTarget.value)}/></label>
      <small>{t('invHelp')}</small>
      <div class="agent-actions">
        <span>{props.model||err('model_required')}</span>
        <button class="button primary compact" disabled={busy()||!props.model||!count()||count()>4||!files().length||files().length>6}
          onClick={start}>{t('invStart')} · {count()}</button>
      </div>
      <Show when={error()}><p role="alert">{error()}</p></Show>
      <For each={tasks()}>{item=><section class="agent-report">
        <div class="agent-queued">
          <Show when={item.status==='done'}>
            <input type="checkbox" aria-label={t('invSelect')+' '+item.question} checked={selected().includes(item.id)}
              onChange={event=>setSelected(ids=>event.currentTarget.checked?[...ids,item.id]:ids.filter(id=>id!==item.id))}/>
          </Show>
          <span>{item.question}</span>
          <button disabled={item.status!=='running'&&props.busy} class="subtle-link" onClick={()=>{
            if (item.status==='running') void fetchTasks('cancel',{id:item.id});
            else {dialog.close();props.open(item.child);}
          }}>{t(item.status==='running'?'stop':'invOpen')}</button>
        </div>
        <small>{t('inv.'+item.status)} · {item.model} · {item.input??'—'} + {item.output??'—'} tokens · {item.cost==null?t('runNoCost'):'$'+Number(item.cost.toFixed(6))}</small>
        <Show when={item.error}><small>{err(item.error!)}</small></Show>
        <Show when={item.result}><p>{item.result}</p></Show>
        <For each={item.evidence}>{source=><details>
          <summary>{sourceLabel(source)} {source.clipped?'…':''}</summary><pre>{source.text}</pre><small>SHA-256 {source.digest}</small>
        </details>}</For>
      </section>}</For>
      <Show when={summary()}><div class="agent-actions">
        <button class="button primary compact" disabled={props.busy || quotedDraft().length>promptTextLimit}
          onClick={()=>{props.use(quotedDraft());dialog.close();}}>{t('invCollect')}</button>
      </div></Show>
    </dialog>
  </>;
}
