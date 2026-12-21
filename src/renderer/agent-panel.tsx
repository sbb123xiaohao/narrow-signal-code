import {createEffect,createResource,createSignal,For,onCleanup,Show} from 'solid-js';
import {ChevronRight,Gauge,History,LockKeyhole,X} from 'lucide-solid';
import type {AgentControl,AgentInput,AgentLimit,AgentRun} from '../shared/contracts.js';
import {showDialog} from '../web/modal-focus.js';
import {api} from '../web/ui.js';
import {lang,t} from '../web/i18n.js';

type HookRow={created:number;provider:string;event:string;decision:string;note?:string};

const activityStatus:Record<string,string>={
  deny:'hookDenied', continue:'hookContinue', done:'hookDone', review:'run.review', truncated:'hookTruncated',
  cancelled:'inv.cancelled', tool_cancelled:'inv.cancelled', isolated_timeout:'check.timeout',
  permission_denied:'run.blocked', failed:'check.failed', isolated_exit:'check.failed',
};

function activityLabel(item:HookRow) {
  const [phase,when]=item.event.split('.');
  const key=!item.provider && item.note ? item.note : 'hook.'+phase;
  const name=t(key), decision=item.decision;
  let result=activityStatus[decision];
  if (decision==='error') result=when==='before'?'hookError':'hookAfterError';
  if (phase==='run' && when==='after' && t('run.'+decision)!=='run.'+decision) result='run.'+decision;
  return (name===key?t('hookEvents'):name)+' · '+t(result||'hookInvalid');
}

function TaskActivity(props:{session:string;open:boolean;run?:AgentRun}) {
  const [expanded,setExpanded]=createSignal(false);
  const [events,{refetch}]=createResource(
    ()=>props.open && expanded() && [props.session,props.run?.id,props.run?.steps,props.run?.status].join('|'),
    ()=>api<HookRow[]>('agent/hooks',{session:props.session,includeBuiltIn:true}).catch(()=>null)
  );
  return <details class="agent-audit" onToggle={event=>setExpanded(event.currentTarget.open)}>
    <summary><History size={15} aria-hidden="true"/>{t('hookEvents')}<ChevronRight size={15} aria-hidden="true"/></summary>
    <div class="activity-list" aria-busy={events.loading}>
      <Show when={!events.loading} fallback={<small role="status">{t('loading')}</small>}>
        <Show when={events()!==null} fallback={<div><small>{t('hookLoadFailed')}</small>
          <button class="button quiet compact" onClick={()=>void refetch()}>{t('retry')}</button></div>}>
          <For each={events()||[]} fallback={<small>{t('hookEmpty')}</small>}>{item=>
            <div class="activity-row">
              <strong>{activityLabel(item)}</strong>
              <small>{new Date(item.created).toLocaleString(lang())} · {item.provider||t('runtimeDefault')}</small>
              <Show when={item.provider && item.note}><span>{item.note}</span></Show>
            </div>}
          </For>
        </Show>
      </Show>
    </div>
  </details>;
}

export function runSummary(run:AgentRun) {
  return [t('run.'+run.status),run.steps+'/'+run.limit.steps+' '+t('runSteps'),
    (run.unknownTokens?'≥':'')+run.tokens.toLocaleString()+(run.limit.tokens?' / '+run.limit.tokens:'')+' tokens',
    run.unknownCost?t('runNoCost'):'$'+Number(run.usd.toFixed(6))+(run.limit.usd?' / $'+run.limit.usd:'')].join(' · ');
}

type Props={session:string; state?:AgentControl; busy:boolean; draft:string; use(item:AgentInput):void;
  change(value:AgentControl):void;reload():Promise<void>};

export function AgentPanel(props:Props){
  let dialog!:HTMLDialogElement;
  const [text,setText]=createSignal(''),[saving,setSaving]=createSignal(false),[error,setError]=createSignal('');
  const [limit,setLimit]=createSignal<AgentLimit>({steps:0,tokens:0,usd:0});
  const run=()=>props.state?.run;
  const readOnly=()=>props.state?.readOnly===true;
  const active=()=>run()?.status==='running' && props.busy;
  const [open,setOpen]=createSignal(false);
  let detached=false,seq=0;
  onCleanup(()=>{detached=true;});
  async function send(action:string,fields:Record<string,unknown>={}){
    if (saving()) return false;
    const ticket=++seq;
    if(action!=='status') {setSaving(true);setError('');}
    try{
      const state=await api<AgentControl>('agent/control',{session:props.session,run:run()?.id,action,...fields});
      if (detached || ticket!==seq) return false;
      props.change(state);
      return true;
    } catch(e) {if(!detached && ticket===seq)setError((e as Error).message);return false;}
    finally {if(!detached && action!=='status')setSaving(false);}
  }
  createEffect(()=>{
    if(!open() || !props.busy) return;
    const timer=setInterval(()=>void send('status'),1500);
    onCleanup(()=>clearInterval(timer));
  });
  async function configure(lock:boolean,budget?:AgentLimit){
    const lockChanged = lock !== readOnly();
    if(await send('configure',{readOnly:lock,...budget})){
      // Saving limits already returned the new controls. Only a lock change
      // can also invalidate pending approvals and require another snapshot.
      if (lockChanged && !props.busy && !detached) {
        try { await props.reload(); }
        catch(e) { if(!detached) setError((e as Error).message); }
      }
      if (budget && !detached) dialog.close();
    }
  }
  async function compose(action:'queue'|'steer'){
    const submitted=text();
    if(await send(action,{text:submitted.trim()}) && text()===submitted) setText('');
  }
  return <>
    <button type="button" id="open-agent-controls" class="agent-trigger" data-testid="agent-panel" onClick={()=>{
      setError(''); if(props.state)setLimit(props.state.limit);
      showDialog(dialog);setOpen(true);void send('status');
    }}>
      <Show when={readOnly()} fallback={<Gauge size={15}/>}><LockKeyhole size={15}/></Show>
      <strong>{t(readOnly()?'runLocked':'agentPanel')}</strong>
      <Show when={props.busy}><span>{t('runGuide')}</span></Show>
      <Show when={props.state?.inputs.length}><span>{t('runInbox')} · {props.state?.inputs.length}</span></Show>
    </button>
    <dialog ref={dialog} class="feature-dialog agent-dialog" aria-labelledby="run-title" onClose={()=>setOpen(false)}>
      <header class="agent-head"><h2 id="run-title">{t('agentPanel')}</h2>
        <button class="icon-button" aria-label={t('close')} onClick={()=>dialog.close()}><X size={17}/></button>
      </header>
      <Show when={run()}>{item=><div class="agent-goal"><strong>{item().goal}</strong>
        <div role="status">{runSummary(item())}</div></div>}</Show>
      <TaskActivity session={props.session} open={open()} run={run()}/>
      <label class="agent-toggle"><input type="checkbox" checked={readOnly()} disabled={saving()||props.busy && readOnly()}
        onChange={e=>{const value=e.currentTarget.checked;e.currentTarget.checked=readOnly();void configure(value);}}/>
        <span>{t('runLock')}<small>{t('runLockHelp')}</small></span>
      </label>
      <label for="run-text">{t('runInbox')}</label>
      <textarea id="run-text" rows="3" maxLength={4000} value={text()} onInput={e=>setText(e.currentTarget.value)}
        placeholder={t('runInputHelp')}/>
      <div class="agent-actions">
        <Show when={active()}>
          <button class="button quiet compact" disabled={saving()} onClick={()=>void send('pause')}>{t('runPause')}</button>
          <button class="button primary compact" disabled={saving()||!text().trim()} onClick={()=>void compose('steer')}>{t('runSteer')}</button>
        </Show>
        <button class="button quiet compact" disabled={saving()||!text().trim()} onClick={()=>void compose('queue')}>{t('runQueue')}</button>
      </div>
      <small>{t('runQueueHelp')}</small>
      <For each={props.state?.inputs}>{item=><div class="agent-queued">
        <span>{t(item.kind==='steer'?'runSteer':'runQueue')} · {item.text}</span>
        <button class="button quiet compact" disabled={saving()||props.busy||Boolean(props.draft.trim())} onClick={()=>{props.use(item);dialog.close();}}>{t('runUse')}</button>
        <button class="icon-button" aria-label={t('remove')} disabled={saving()||props.busy&&item.kind==='steer'} onClick={()=>void send('remove',{id:item.id})}><X size={14}/></button>
      </div>}</For>
      <h3>{t('runLimits')}</h3>
      <div class="agent-limits">
        <For each={['steps','tokens','usd'] as const}>{key=><label>{t('limit.'+key)}
          <input type="number" min="0" max={key==='steps'?32:key==='tokens'?1e9:1e6} step={key==='usd'?'any':'1'} disabled={props.busy}
            value={limit()[key]} onInput={e=>setLimit({...limit(),[key]:Number(e.currentTarget.value)})}/></label>}
        </For>
      </div>
      <small>{t('runLimitsHelp')}</small>
      <Show when={error()}><p role="alert">{error()}</p></Show>
      <div class="agent-actions agent-save"><button class="button primary compact" disabled={props.busy||saving()} onClick={()=>void configure(readOnly(),limit())}>{t('save')}</button></div>
    </dialog>
  </>;
}
