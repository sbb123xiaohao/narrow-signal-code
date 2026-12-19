import {runSummary} from './agent-panel.js';
import { ComponentWidget, useComponentStyle } from './component-widgets.js';
import { For, Show, createSignal } from 'solid-js';
import { GitFork,BarChart3, Check, Copy, FileCode2, ListTodo, Puzzle, ShieldCheck } from 'lucide-solid';
import type { SessionView } from '../shared/contracts.js';
import { workspaceToolSource, type PluginCall } from '../shared/plugins.js';
import type { ApprovalMode } from '../shared/permissions.js';
import { api,markdown } from '../web/ui.js';
import { taskReview } from '../web/tasks.js';
import { sandboxBackendLabel } from '../web/sandbox-labels.js';
import { messageMetrics } from './message-metrics.js';
import { err, t } from '../web/i18n.js';

interface MessageProps {
  emptyTitle: string;
  view?: SessionView;
  locale: string;
  approval?: ApprovalMode;
  newMessages: string[];
  busy: boolean;
  stream: string;
  failure?: { message: string; model?: boolean };
  canRetry: boolean;
  retry(): void;
  dismissFailure(): void;
  openModels(): void;
  scrollRef(element: HTMLDivElement): void;
  openReview(): void;
  fork(message:string):void;
  selectSession(id:string):void;
  decidePlan(id: string, accept: boolean): Promise<void>;
  decidePluginCall(call: PluginCall, action: 'approve' | 'reject' | 'once' | 'session' | 'always' | 'deny' | 'background', resume?:boolean): Promise<void>;
  resume(message:string):void;
  addReadTarget(call:PluginCall):void;
  readTargets:Map<string,string>;
  activeTool?: string;
  stopPluginCall(id: string): Promise<void>;
  notify(message: string): void;
  say(key: string): string;
  tr(key: string, fallback: string): string;
}

function CommandCoverage(props:{call:PluginCall}){
  const result=()=>{
    try {return props.call.output?JSON.parse(props.call.output):undefined;} catch {return undefined;}
  };
  const coverage=()=>result()?.coverage;
  return <>
    <Show when={props.call.sandboxBackend}>{backend=>
      <small>{sandboxBackendLabel(backend())} · {t('commandOffline')}{result()?.durationMs!=null?' · '+result().durationMs+' ms':''}</small>}</Show>
    <Show when={coverage()}>{summary=><details>
      <summary>{t('commandSnapshot')} · {summary().files} {t('files')} · {Math.ceil(summary().bytes/1024)} KiB
        {result().projectFilesOmitted?' · '+t('commandMissing'):''}</summary>
      <For each={Object.entries(summary().exclusions??{}).filter(([,count])=>Boolean(count))}>{([key,value])=>
        <small>{t('snapshot.'+key)} {value===true?'':String(value)} </small>}</For>
      <small>{t('commandExcluded')}</small>
    </details>}</Show>
  </>;
}

function CommandLog(props:{call:PluginCall;session:string;notify:(message:string)=>void}){
  type Page={text:string;next?:string;omittedBytes:number;stream:string};
  const [page,setPage]=createSignal<Page>(),[loading,setLoading]=createSignal(false);
  const show=async(stream:string,cursor?:string)=>{
    if (loading()) return;
    setLoading(true);
    try { setPage(await api<Page>('command/log',{session:props.session,mode:props.call.mode,id:props.call.id,stream,cursor})); }
    catch(e) { props.notify((e as Error).message); }
    finally { setLoading(false); }
  };
  return <details><summary>{t('logPages')}</summary>
    <div class="review-actions">
      <For each={['stdout','stderr']}>{stream=>
        <button class="button quiet compact" disabled={loading()} onClick={()=>void show(stream)}>{stream}</button>}
      </For>
      <Show when={page()?.next}><button class="button quiet compact" disabled={loading()} onClick={()=>void show(page()!.stream,page()!.next)}>{t('nextPageLog')}</button></Show>
    </div>
    <Show when={page()}>{p=><>
      <small>{p().stream} · {t('logOmitted')} {p().omittedBytes}</small>
      <pre>{p().text||'∅'}</pre></>}</Show>
  </details>;
}

export function ConversationMessages(props: MessageProps) {
  const { say, tr } = props;
  const view = () => props.view;
  const locale = () => props.locale;
  const newMessages = () => props.newMessages;
  const busy = () => props.busy,
    stream = () => props.stream;
  const pendingEdits = () => view()?.edits.filter((edit) => edit.status === 'pending') ?? [];
  const pendingPlans = () => view()?.plans.filter((plan) => plan.status === 'pending') ?? [];
  const pendingPluginCalls = () => view()?.pluginCalls.filter((call) =>
    call.status === 'pending' || (call.status === 'running' && props.activeTool === call.id)) ?? [];
  const empty = () => !view()?.messages.length && !busy();
  const permissionLabel = (permission: string) => {
    switch (permission) {
      case 'fs:read': return tr('permissionFsRead', '文件读取');
      case 'fs:write': return tr('permissionFsWrite', '文件写入');
      case 'net': return tr('permissionNet', '联网');
      case 'exec': return tr('permissionExec', '执行命令');
      case 'env': return tr('permissionEnv', '环境变量');
      default: return permission;
    }
  };

  function copyMessage(text: string) {
    void navigator.clipboard
      .writeText(text)
      .then(() => props.notify(tr('copied', '已复制')))
      .catch(() => props.notify(tr('error', '复制失败')));
  }
  const resumeScope=()=>{
    const resume=view()?.agent?.resume;
    if (!resume) return '';
    return [t(resume.mode),...resume.files,...resume.pluginIds,resume.workChecks && t('workChecks'),
      resume.webSearch && t('webSearchTool'),resume.restrictedCommands && t('resumeSandbox')].filter(Boolean).join(' · ');
  };
  function readVersion(call:PluginCall) {
    if (call.status!=='done' || call.toolExecutor || !call.target?.startsWith('workspace:read-lines:') || !call.output) return;
    try {
      const {version}=JSON.parse(call.output);
      if (typeof version==='string' && /^[0-9a-f]{64}$/.test(version)) return version;
    } catch { return; }
  }
  function formatToolOutput(text: string) {
    try {
      return JSON.stringify(JSON.parse(text), null, 2);
    } catch {
      return text;
    }
  }

  const component = useComponentStyle();

  return (
    <div class="message-scroll" style={component('messages')} classList={{ 'message-scroll-empty': empty() }} ref={props.scrollRef}>
      <ComponentWidget name="messages" label={say('sessions')} />
      <Show
        when={(view()?.messages.length || 0) > 0}
        fallback={
          <Show when={empty()}>
            <section class="empty-conversation" style={component('empty-conversation')} aria-label={props.emptyTitle}>
              <ComponentWidget name="empty-conversation" label={props.emptyTitle} fallback={
                <><img src="/icon.png" class="empty-brand" alt="" />
                <h2 id="empty-conversation-title">{props.emptyTitle}</h2></>
              } />
            </section>
          </Show>
        }
      >
        <For each={view()?.messages || []}>
          {(message) => (
            <article
              id={'message-' + message.id}
              tabindex={-1}
              class="message"
              classList={{
                assistant: message.role === 'assistant',
                user: message.role === 'user',
                'message-enter': newMessages().includes(message.id),
              }}
            >
              <Show when={message.role === 'assistant'}>
                <div class="message-avatar" aria-hidden="true"><img src="/icon.png" alt="" /></div>
              </Show>
              <div class="message-body">
                <header>
                  <strong>{message.role === 'assistant' ? 'Narrow Signal' : tr('you', '你')}</strong>
                  <time>
                    {new Intl.DateTimeFormat(locale(), { hour: '2-digit', minute: '2-digit' }).format(message.created)}
                  </time>
                </header>
                <div class="message-text markdown-body" innerHTML={markdown(message.text)} />
                <Show when={message.parts.length}>
                  <div class="message-attachments">
                    <For each={message.parts}>
                      {(part) => (
                        <span>
                          <FileCode2 size={13} />
                          {part.name}
                        </span>
                      )}
                    </For>
                  </div>
                </Show>
                <div class="message-actions">
                  <button class="icon-button" title={t('forkTurn')} aria-label={t('forkTurn')} disabled={busy()||Boolean(props.activeTool)}
                    onClick={()=>props.fork(message.id)}><GitFork size={14} aria-hidden="true"/></button>
                  <button class="message-copy icon-button" title={tr('copy', '复制')} aria-label={tr('copy', '复制')}
                    onClick={() => copyMessage(message.text)}><Copy size={14} aria-hidden="true" /></button>
                  <Show when={message.role === 'assistant'}>
                    <details class="message-details">
                      <summary class="icon-button" aria-label={tr('turnUsage', '本轮用量')} title={tr('turnUsage', '本轮用量')}><BarChart3 size={15} aria-hidden="true" /></summary>
                      <div class="message-detail-body" innerHTML={messageMetrics(message)} />
                    </details>
                  </Show>
                </div>
              </div>
            </article>
          )}
        </For>
      </Show>
      <Show when={busy()}>
        <article class="message assistant live-message" aria-busy="true">
          <div class="message-avatar" aria-hidden="true">
            <img src="/icon.png" alt="" />
          </div>
          <div class="message-body">
            <div class="generation-status" role="status" aria-live="polite">
              <span class="thinking-dots" aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
              <span class="status-shimmer">
                {stream().trim() ? tr('answeringNow', '正在回答') : tr('thinkingNow', '正在思考')}
              </span>
            </div>
            <Show when={stream().trim()}>
              <div id="stream" class="message-text markdown-body live-text" innerHTML={markdown(stream())} />
            </Show>
          </div>
        </article>
      </Show>
      <Show when={props.failure}>
        <article class="message assistant message-failure" role="alert">
          <div class="message-avatar" aria-hidden="true">
            <span>!</span>
          </div>
          <div class="message-body">
            <header>
              <strong>Narrow Signal</strong>
              <span class="failure-tag">{tr('generationFailed', '生成失败')}</span>
            </header>
            <p class="failure-text">{props.failure!.message}</p>
            <div class="failure-actions">
              <Show when={props.canRetry}>
                <button class="button primary compact" onClick={() => props.retry()}>
                  {tr('retry', '重试')}
                </button>
              </Show>
              <button class="button quiet compact" onClick={() => props.openModels()}>
                {tr('modelSettings', '模型设置')}
              </button>
              <button class="button quiet compact" onClick={() => props.dismissFailure()}>
                {tr('close', '关闭')}
              </button>
            </div>
          </div>
        </article>
      </Show>
      <div
        class="task-run-reviews"
        innerHTML={
          view()
            ?.taskRuns.map((run) => taskReview(run))
            .join('') || ''
        }
      />
      <Show when={pendingPlans().length}>
        <For each={pendingPlans()}>
          {(plan) => (
            <section class="plan-review">
              <div class="plan-review-heading">
                <ListTodo size={16} />
                <strong>{tr('proposal', '建议计划')}</strong>
                <span>{plan.tasks.length}</span>
              </div>
              <ol>
                <For each={plan.tasks}>{(task) => <li>{task}</li>}</For>
              </ol>
              <div class="plan-review-actions">
                <button class="button quiet compact" onClick={() => void props.decidePlan(plan.id, false)}>
                  {tr('reject', '拒绝')}
                </button>
                <button class="button primary compact" onClick={() => void props.decidePlan(plan.id, true)}>
                  <Check size={14} />
                  {tr('acceptPlan', '加入任务')}
                </button>
              </div>
            </section>
          )}
        </For>
      </Show>
      <Show when={pendingEdits().length}>
        <div class="inline-review">
          <div class="inline-review-mark">
            <ShieldCheck size={16} />
          </div>
          <div>
            <strong>{say('review')}</strong>
            <p>
              {pendingEdits()
                .map((edit) => edit.path)
                .slice(0, 3)
                .join(' · ')}
            </p>
          </div>
          <button class="button quiet compact" onClick={props.openReview}>
            {tr('review', '审核改动')}
            <span>→</span>
          </button>
        </div>
      </Show>
      <Show when={pendingPluginCalls().length}>
        <For each={pendingPluginCalls()}>
          {(call) => (
            <section class="tool-review">
              <div class="tool-review-heading">
                <Show when={call.plugin === workspaceToolSource} fallback={<Puzzle size={15} />}><FileCode2 size={15} /></Show>
                <strong>{call.oneTimeOnly ? tr('restrictedCommandRequest', '受限指令请求')
                  : call.plugin === workspaceToolSource ? t('projectExploration')
                  : call.target === 'web:brave' ? t('webSearchTool') : tr('toolApproval', '插件请求')}</strong>
                <span>
                  {call.plugin} / {call.tool}
                </span>
              </div>
              <Show when={call.plugin !== workspaceToolSource}><p>{call.name}</p></Show>
              <Show when={call.target?.startsWith('workspace:')}><p class="hint">{t('workspaceRead')}</p></Show>
              <Show when={call.runtime === 'mcp' || call.runtime === 'openclaw'}><p class="hint">{call.runtime === 'mcp' ? 'MCP' : 'OpenClaw'} · {t('executionExternal')}. {t('externalToolWarning')}</p></Show>
              <Show when={call.runtime === 'node'}>
                <p class="hint">{tr('nodeRuntime', 'Node 运行时')}{call.permissions?.length ? ' · ' + call.permissions.map(permissionLabel).join(' · ') : ''}</p>
                <small>{tr('nodeRuntimeWarning', '批准后插件将以当前用户权限运行真实代码，可读写文件、联网、执行命令并读取环境变量。')}</small>
              </Show>
              <Show when={call.oneTimeOnly}>
                <small>{call.sandboxBackend === 'plugin' ? t('runtimeSandboxScope') : tr('restrictedCommandScope', '在离线项目副本中运行，文件改动遵循当前审批模式。')}</small>
                <Show when={call.sandboxBackend}>{backend => <small>{sandboxBackendLabel(backend())}</small>}</Show>
              </Show>
              <Show when={call.toolExecutor}><small>{tr('runtimeToolExecutor', '工具执行器')} · {call.toolExecutor} · QuickJS</small></Show>
              <Show when={call.target}><small>{call.target}</small></Show>
              <pre>{JSON.stringify(call.args, null, 2)}</pre>
              <Show when={call.files.length}>
                <small>{call.files.join(' · ')}</small>
              </Show>
              <div class="permission-meta">
                <span>{tr('callSource', '来源：')}{call.source ?? 'builtin'}</span>
                <Show when={call.effectiveScope}><span>{tr('callScope', '范围：')}{call.effectiveScope}</span></Show>
                <span>{tr('callValidity', '时效：')}{call.expiresAt ? new Date(call.expiresAt).toLocaleTimeString() : tr('callOnce', '仅本次调用')}</span>
              </div>
              <Show when={view()?.agent?.resume?.lastApproval===call.id}>
                <small>{t('resumeScope')} {resumeScope()}</small>
              </Show>
              <Show when={props.activeTool !== call.id} fallback={
                <div class="review-actions">
                  <span role="status">{view()?.jobs?.some(j=>j.id===call.id && !j.finished) ? t('jobBusy') : tr('toolExecuting', '正在执行')}</span>
                  <button class="button quiet compact" onClick={() => void props.stopPluginCall(call.id)}>{tr('stop', '停止')}</button>
                </div>
              }>
                <div class="review-actions">
                <button class="button quiet compact" disabled={busy() || Boolean(props.activeTool)} onClick={() => void props.decidePluginCall(call, 'deny')}>
                  {tr('reject', '拒绝')}
                </button>
                <Show when={!call.oneTimeOnly && props.approval === 'auto'}>
                  <button class="button quiet compact" disabled={busy() || Boolean(props.activeTool)} onClick={() => void props.decidePluginCall(call, 'session')}>
                    {tr('allowSession', '本会话允许')}
                  </button>
                  <button class="button quiet compact" disabled={busy() || Boolean(props.activeTool)} onClick={() => void props.decidePluginCall(call, 'always')}>
                    {tr('allowAlways', '始终允许')}
                  </button>
                </Show>
                <Show when={view()?.agent?.resume?.lastApproval===call.id}>
                  <button class="button quiet compact" disabled={busy() || Boolean(props.activeTool)}
                    onClick={()=>void props.decidePluginCall(call,'once',true)}>{t('approveResume')}</button>
                </Show>
                <Show when={call.oneTimeOnly}>
                  <button class="button quiet compact" disabled={busy() || Boolean(props.activeTool)} onClick={()=>void props.decidePluginCall(call,'background')}>{t('jobOnce')}</button>
                </Show>
                <button class="button primary compact" disabled={busy() || Boolean(props.activeTool)} onClick={() => void props.decidePluginCall(call, 'once')}>
                  <Check size={14} />
                  {tr('allowOnce', '仅此一次')}
                </button>
                </div>
              </Show>
            </section>
          )}
        </For>
      </Show>
      <Show
        when={view()?.pluginCalls.some(
          (call) => call.status === 'done' || call.status === 'failed' || call.status === 'rejected',
        )}
      >
        <For
          each={
            view()?.pluginCalls.filter(
              (call) => call.status === 'done' || call.status === 'failed' || call.status === 'rejected',
            ) || []
          }
        >
          {(call) => (
            <section class="tool-result">
              <div>
                <Show when={call.plugin === workspaceToolSource} fallback={<Puzzle size={14} />}><FileCode2 size={14} /></Show>
                <strong>
                  {call.plugin === workspaceToolSource ? t('projectExploration') : call.plugin} / {call.tool}
                </strong>
                <span>
                  {call.status === 'done'
                    ? tr('pluginDone', '已执行')
                    : call.status === 'rejected'
                      ? tr('rejected', '已拒绝')
                      : tr('error', '执行失败')}
                </span>
              </div>
              <Show when={call.toolExecutor}><small>{t('runtimeToolExecutor')} · {call.toolExecutor}</small></Show>
              <Show when={call.error}><p class="hint">{err(call.error!)}</p></Show>
              <Show when={call.oneTimeOnly}><CommandCoverage call={call}/></Show>
              <Show when={call.output}><pre>{formatToolOutput(call.output!)}</pre></Show>
              <Show when={call.oneTimeOnly && call.output?.includes('"log":{')}>
                <CommandLog call={call} session={view()!.session.id} notify={props.notify} />
              </Show>
              <Show when={readVersion(call)}>{version=>
                <div class="read-target">
                  <button class="subtle-link" disabled={busy() || props.readTargets.get(String(call.args.path))===call.id}
                    onClick={()=>props.addReadTarget(call)}>
                    {t(props.readTargets.get(String(call.args.path))===call.id ? 'readAttached' : 'readAttach')}
                  </button>
                  <small title={version()}>{String(call.args.path)} · SHA-256 {version().slice(0,12)}</small>
                  <small>{t('readAttachHelp')}</small>
                </div>
              }</Show>
              <Show when={call.status === 'done' || (call.oneTimeOnly && call.status === 'failed')}>
                <button class="subtle-link" data-act="plugin-continue" data-v={call.id}>
                  {t(call.status === 'failed' ? 'commandFix' : 'pluginContinue')}
                </button>
              </Show>
            </section>
          )}
        </For>
      </Show>
      <Show when={view()?.fork?.parent}>{parent=>
        <button class="subtle-link" disabled={busy()} onClick={()=>props.selectSession(parent())}>{t('forkParent')}</button>}
      </Show>
      <Show when={view()?.control?.run}>{run=>
        <div class="agent-progress"><small role="status">{runSummary(run())}</small></div>
      }</Show>
      <Show when={view()?.agent}>{agent=>
        <Show when={agent().changed || agent().checks.length || agent().resume?.ready}>
          <section class="agent-progress">
            <Show when={agent().changed || agent().checks.length}>
              <strong>{t('verification')}</strong>
              <For each={agent().checks}>{check=>
                <div><span>{t('check.'+check.status)}{check.outdated ? ' · '+t('check.old') : ''}</span> <code>{check.command}</code></div>
              }</For>
              <Show when={!agent().checks.some(check=>!check.outdated && check.status!=='unverified')}>
                <small>{t('check.none')}</small>
              </Show>
            </Show>
            <Show when={agent().resume?.ready}>
              <button class="button quiet compact" disabled={busy()||Boolean(props.activeTool)} onClick={()=>props.resume(agent().message)}>
                {t('resumeTask')}
              </button>
              <small>{t('resumeScope')} {resumeScope()}</small>
            </Show>
          </section>
        </Show>
      }</Show>
    </div>
  );
}
