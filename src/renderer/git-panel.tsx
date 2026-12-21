import {createSignal,For,Show} from 'solid-js';
import {GitBranch,RefreshCw,X} from 'lucide-solid';
import type {GitFile,GitPreview,GitSnapshot,WorktreeInfo} from '../shared/git.js';
import {promptTextLimit} from '../shared/contracts.js';
import {api} from '../web/ui.js';
import {showDialog} from '../web/modal-focus.js';
import {t} from '../web/i18n.js';

type Props={session:string;root:string;busy:boolean;readOnly:boolean;open(root:string):void;reload():Promise<void>;
  draft:string;use(text:string):void};
type Action={name:string;fields:Record<string,unknown>;description:string};
const short=(sha:string)=>sha.slice(0,9);

function PatchView(props:{text:string}) {
  const lines=()=>props.text.split('\n');
  return <pre tabindex="0"><Show when={lines().length<=2500} fallback={props.text}>
    <For each={lines()}>{line=><span classList={{
      'git-plus':line.startsWith('+')&&!line.startsWith('+++'),
      'git-minus':line.startsWith('-')&&!line.startsWith('---'),
      'git-hunk':line.startsWith('@@'),
    }}>{line+'\n'}</span>}</For>
  </Show></pre>;
}

export function GitPanel(props:Props){
  let dialog!:HTMLDialogElement;
  const [state,setState]=createSignal<GitSnapshot>(),[pending,setPending]=createSignal<Action>();
  const [preview,setPreview]=createSignal<GitPreview>(),[title,setTitle]=createSignal(''),[tree,setTree]=createSignal<WorktreeInfo>();
  const [busy,setBusy]=createSignal(false),[error,setError]=createSignal(''),[changed,setChanged]=createSignal(false);
  const [branch,setBranch]=createSignal(''),[message,setMessage]=createSignal(''),[tab,setTab]=createSignal('changes');
  const staged=()=>state()?.changes.filter(file=>file.staged)??[];
  const blocked=()=>props.readOnly||busy()||Boolean(state()?.operation);
  const request=<T,>(action:string,fields:Record<string,unknown>={})=>api<T>('git',{
    session:props.session,trusted:true,version:state()?.version,action,...fields,
  });
  function resetPreview(){setTree(undefined);setPreview(undefined);setPending(undefined);}
  async function load(){
    setState(await request<GitSnapshot>('status'));
    resetPreview();
  }
  async function perform(fn:()=>Promise<void>){
    if(busy())return;
    setError('');setBusy(true);
    try{await fn();}
    catch(e){setError((e as Error).message);setPending(undefined);}
    finally{setBusy(false);}
  }
  const showFile=(row:GitFile,index:boolean)=>perform(async()=>{
    resetPreview();setTitle(row.path);
    setPreview(await request<GitPreview>('diff',{path:row.path,staged:index}));
    dialog.querySelector('.git-preview')?.scrollIntoView({block:'nearest'});
  });
  const inspect=(item:WorktreeInfo)=>perform(async()=>{
    resetPreview();setTitle(item.branch);
    const result=await request<GitPreview>('preview',{id:item.id});
    const current=result.source && result.source!==item.head ? {...item,head:result.source} : item;
    if(current!==item) setState(repo=>repo && {...repo,worktrees:repo.worktrees.map(row=>row.id===item.id?current:row)});
    setTree(current);
    setPreview(result);
    dialog.querySelector('.git-preview')?.scrollIntoView({block:'nearest'});
  });
  function confirm(name:string,fields:Record<string,unknown>,description:string){
    setPending({name,fields,description});setError('');
    queueMicrotask(()=>dialog.querySelector<HTMLElement>('.git-confirm')?.focus());
  }
  const apply=()=>perform(async()=>{
    const action=pending();
    if(!action||props.readOnly)return;
    await request(action.name,{...action.fields,confirm:true});
    setPending(undefined);setChanged(true);
    if(action.name==='commit')setMessage('');
    if(action.name==='branch'||action.name==='create')setBranch('');
    await load();
  });
  const openTree=(root:string)=>{setChanged(false);dialog.close();props.open(root);};
  const quotedDraft=()=>[props.draft,t('gitQuote')+' '+title(),preview()?.diff].filter(Boolean).join('\n\n');
  const addDiff=()=>{
    props.use(quotedDraft());
    dialog.close();
  };
  const files=(list:GitFile[],index:boolean)=><For each={list}>{file=>
    <div class="git-file">
      <code>{file.code}</code>
      <button class="git-path" title={file.path} disabled={busy()} onClick={()=>void showFile(file,index)}>{file.path}</button>
      <button class="button quiet compact" disabled={blocked() || file.conflict}
        onClick={()=>confirm(index?'unstage':'stage',{paths:[file.path]},file.path)}>{t(index?'git.unstage':'git.stage')}</button>
    </div>}
  </For>;
  return <>
    <button id="open-project-git" class="icon-button" data-testid="git" aria-label={t('gitTitle')} title={t('gitTitle')}
      disabled={props.busy} onClick={()=>{setError('');setState(undefined);resetPreview();setTab('changes');showDialog(dialog);}}>
      <GitBranch size={17} aria-hidden="true"/>
    </button>
    <dialog ref={dialog} class="feature-dialog git-panel" aria-labelledby="git-title" onCancel={event=>{if(busy())event.preventDefault();}}
      onClose={()=>{if(changed()){setChanged(false);void props.reload();}}}>
      <header class="agent-head">
        <h2 id="git-title"><GitBranch size={17}/> {t('gitTitle')}</h2>
        <Show when={state()}><button class="icon-button" aria-label={t('refresh')} disabled={busy()} onClick={()=>void perform(load)}><RefreshCw size={16}/></button></Show>
        <button class="icon-button" aria-label={t('close')} disabled={busy()} onClick={()=>dialog.close()}><X size={18}/></button>
      </header>
      <small class="git-root">{props.root}</small>
      <Show when={busy()}><p role="status">{t('loading')}</p></Show>
      <Show when={error()}><p class="git-error" role="alert">{error()}</p>
        <Show when={state()}><button class="button quiet compact" disabled={busy()} onClick={()=>void perform(load)}>{t('refresh')}</button></Show>
      </Show>
      <Show when={state()} fallback={<>
        <p>{t('gitTrust')}</p>
        <Show when={pending()?.name==='init'} fallback={
          <div class="agent-actions">
            <button class="button quiet" disabled={busy()||props.readOnly} onClick={()=>confirm('init',{},props.root)}>{t('git.init')}</button>
            <button class="button primary" disabled={busy()} onClick={()=>void perform(load)}>{t('gitOpen')}</button>
          </div>}>
          <div class="git-confirm" tabindex="-1"><strong>{t('gitInitConfirm')}</strong>
            <div class="agent-actions">
              <button class="button quiet" disabled={busy()} onClick={()=>setPending(undefined)}>{t('cancel')}</button>
              <button class="button primary" disabled={busy()} onClick={()=>void apply()}>{t('gitConfirm')}</button>
            </div>
          </div>
        </Show>
      </>}>{repo=><>
        <div class="git-summary">
          <code>{repo().branch||'HEAD'} · {short(repo().head)||t('gitUnborn')}</code>
          <Show when={props.readOnly}><strong>{t('runLocked')}</strong></Show>
          <Show when={repo().operation}><strong title={repo().operation}>{t('gitInProgress')}</strong></Show>
        </div>
        <Show when={pending()}>{action=>
          <div class="git-confirm" tabindex="-1">
            <strong>{t('git.'+action().name)}</strong>
            <pre>{action().description}</pre>
            <small>{t('gitEffects')}</small>
            <div class="agent-actions"><button class="button quiet compact" disabled={busy()} onClick={()=>setPending(undefined)}>{t('cancel')}</button>
              <button class="button primary compact" disabled={busy()||props.readOnly} onClick={()=>void apply()}>{t('gitConfirm')}</button></div>
          </div>}
        </Show>
        <Show when={!pending()}>
          <div class="git-tabs">
            <For each={['changes','branches','worktrees']}>{name=>
              <button class="button quiet compact" aria-pressed={tab()===name} disabled={busy()}
                onClick={()=>{setTab(name);resetPreview();setError('');}}>{t('git.'+name)}</button>}
            </For>
          </div>
          <div class="git-columns" classList={{'has-preview':!!preview()}}>
            <Show when={tab()} keyed>{active=><section>
              <Show when={active==='changes'}>
                <h3>{t('gitWorking')}</h3>
                <Show when={!repo().changes.length}><small>{t('gitClean')}</small></Show>
                {files(repo().changes.filter(item=>item.changed),false)}
                <h3>{t('gitIndex')} · {staged().length}</h3>
                {files(staged(),true)}
                <label>{t('gitMessage')}<textarea rows="2" maxLength={4000} value={message()} onInput={e=>setMessage(e.currentTarget.value)}/></label>
                <div class="agent-actions">
                  <button class="button primary compact" disabled={blocked()||!message().trim()||!staged().length}
                    onClick={()=>confirm('commit',{paths:staged().map(file=>file.path),message:message()},
                      message()+'\n\n'+staged().map(file=>file.path).join('\n'))}>{t('git.commit')}</button>
                </div>
              </Show>
              <Show when={active!=='changes'}>
                <label>{t('gitNewBranch')}<input value={branch()} maxLength={128} onInput={e=>setBranch(e.currentTarget.value)}/></label>
                <div class="agent-actions"><button class="button primary compact" disabled={blocked()||!branch().trim()||!repo().head}
                  onClick={()=>confirm(tab()==='branches'?'branch':'create',{branch:branch().trim()},
                    branch()+' · '+short(repo().head)+(tab()==='worktrees'?'\n'+t('gitTreeTip'):''))}>
                  {t(tab()==='branches'?'git.branch':'git.create')}</button></div>
              </Show>
              <Show when={active==='branches'}>
                <For each={repo().branches}>{name=>
                  <div class="agent-queued"><span>{name}</span><Show when={name!==repo().branch} fallback={<small>HEAD</small>}>
                    <button class="button quiet compact" disabled={blocked()} onClick={()=>confirm('switch',{branch:name},name)}>{t('git.switch')}</button>
                  </Show></div>}</For>
                <h3>{t('gitHistory')}</h3>
                <For each={repo().history}>{row=><div class="agent-queued"><code>{short(row.id)}</code><span>{row.subject}</span></div>}</For>
              </Show>
              <Show when={active==='worktrees'}>
                <p class="hint">{t('gitTreeTip')}</p>
                <For each={repo().worktrees}>{item=>
                  <div class="git-tree">
                    <strong>{item.branch||'HEAD'} · {short(item.head)}</strong> {item.current?t('gitCurrent'):item.locked?t('gitLocked'):''}
                    <small>{item.root}</small>
                    <Show when={!item.current&&!item.missing}>
                      <div class="agent-actions">
                        <button class="button quiet compact" disabled={busy()} onClick={()=>openTree(item.root)}>{t('gitOpenTree')}</button>
                        <Show when={item.id}><button class="button quiet compact" disabled={busy()} onClick={()=>void inspect(item)}>{t('gitPreview')}</button></Show>
                      </div>
                    </Show>
                  </div>}
                </For>
              </Show>
            </section>}</Show>
            <Show when={preview()}>{result=>
              <section class="git-preview">
                <strong>{title()}</strong>
                <Show when={result().source}><small>{short(result().base!)} → {short(result().source!)}</small></Show>
                <Show when={result().dirty}><small>{t('gitTreeDirty')}</small></Show>
                <Show when={result().ignored}><small>{t('gitIgnored')}</small></Show>
                <Show when={result().truncated}><small>{t('gitTruncated')}</small></Show>
                <PatchView text={result().diff||t('gitEmpty')}/>
                <div class="agent-actions">
                  <button class="button quiet compact" disabled={!result().diff||quotedDraft().length>promptTextLimit}
                    onClick={addDiff}>{t('gitAddDraft')}</button>
                  <Show when={tree()}>{target=><>
                    <button class="button primary compact" disabled={blocked()||!result().canMerge}
                      onClick={()=>confirm('merge',{id:target().id,previewVersion:result().version},title()+' → '+repo().branch+'\n'+result().files?.join('\n'))}>{t('git.merge')}</button>
                    <button class="button quiet compact" disabled={blocked()||!result().canRemove}
                      onClick={()=>confirm('remove',{id:target().id,previewVersion:result().version},target().root+'\n'+t('gitKeepBranch'))}>{t('git.remove')}</button>
                  </>}</Show>
                </div>
                <Show when={tree()&&!result().canMerge}><small>{t('gitMergeTip')}</small></Show>
              </section>}
            </Show>
          </div>
        </Show>
      </>}</Show>
    </dialog>
  </>;
}
