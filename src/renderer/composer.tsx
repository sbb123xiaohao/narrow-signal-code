import { ComposerModel } from './composer-model.js';
import type { SaveModel } from '../web/composer-models.js';
import { createComposerCommands } from './composer-commands.js';
import type { CommandItem } from './command-palette.js';
import { formatShortcut } from './shortcut-labels.js';
import { shortcutPreferences } from './shortcut-preferences.js';
import { createSignal, For, Show } from 'solid-js';
import { ArrowUp, BarChart3, BookOpen, Command, FileCode2, FolderOpen, ListTodo, Paperclip, Plus, Puzzle, ShieldCheck, Square, X } from 'lucide-solid';
import { Investigations } from './investigations.js';
import { AgentPanel } from './agent-panel.js';
import { promptTextLimit, type AgentControl,type Core } from '../shared/contracts.js';
import { approvalModes, type ApprovalMode } from '../shared/permissions.js';
import { attachmentTypes, attachmentSelection, previewAttachment } from '../web/attachments.js';
import { companionButton } from '../web/companion.js';
import type { UIProvider, WorkspaceBoot } from '../web/state.js';
import type { Conversation } from './conversation.js';
import { ComponentWidget, useComponentStyle } from './component-widgets.js';
import { ComposerEffort } from './composer-effort.js';

interface ComposerProps {
  commands(): CommandItem[];
  openPalette(): void;
  conversation: Conversation;
  selectSession(id:string):void;
  updateControl(session:string,value:AgentControl):void;
  core: Core;
  boot?: WorkspaceBoot;
  needProject: boolean;
  openProject: () => void;
  openPlugins(): void;
  active?: UIProvider;
  updatingModel: boolean;
  updatingApproval: boolean;
  appearanceRevision: number;
  addModel(): void;
  inspectFiles(): void;
  saveModel:SaveModel;
  saveApproval(mode: ApprovalMode): Promise<boolean>;
  sendPrompt(): Promise<void>;
  notify(message: string): void;
  say(key: string): string;
  tr(key: string, fallback: string): string;
}

export function Composer(props: ComposerProps) {
  const { say, tr } = props;
  const component = useComponentStyle();
  const translate = (key: string) => tr(key, key);
  const {
    draft,
    mode,
    busy,
    task: draftTask,
    toolResult,
    files: contextFiles,
    restrictedCommands,
    setRestrictedCommands,
    editFromReads,setReadScope,
    attachments,
    importing,
    skillIds: selectedSkills,
    toggleContext,
    editDraft,
    changeMode,
    attachFiles,
  } = props.conversation;
  const core = () => props.core,
    boot = () => props.boot;
  const activeProvider = () => props.active,
    sendPrompt = props.sendPrompt;
  const companion = () => {
    props.appearanceRevision;
    return boot() ? companionButton() : '';
  };

  function toggleSelectedSkill(id: string) {
    try {
      props.conversation.toggleSkill(id);
    } catch (reason) {
      props.notify(reason instanceof Error ? reason.message : tr('error', '无法选择 Skills'));
    }
  }
  const sendBinding = () => shortcutPreferences.binding('sendMessage');
  const commands = createComposerCommands({commands:props.commands, draft, edit:editDraft, tr});
  const sendHint = () => formatShortcut(sendBinding(), shortcutPreferences.platform());
  let options: HTMLDivElement | undefined;
  let filePicker: HTMLInputElement | undefined;
  const closeOptions = () => options?.hidePopover();
  const [picker, setPicker] = createSignal(false);
  const pickedCount = () => contextFiles().length + selectedSkills().length;
  const openPicker = () => {
    setPicker(true);
    queueMicrotask(() => options?.querySelector<HTMLButtonElement>('[data-picker-back]')?.focus());
  };
  let approvalMenu: HTMLDivElement | undefined;
  const approvalLabels: Record<ApprovalMode, string> = { manual: '手动审批', auto: '自动审批', full: '完全访问' };
  const approvalHints: Record<ApprovalMode, string> = {
    manual: '手动逐项确认', auto: '自动放行低风险和已有明确授权的工具', full: '完全访问直接执行可用操作',
  };
  const approval = () => props.boot?.settings.approval ?? 'manual';
  function addFiles(files: FileList) {
    if (importing()) return props.notify(tr('processing','正在处理'));
    void attachFiles(files);
  }
  return (
    <div
      class="composer-area"
      onDragOver={(event) => {
        if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
      }}
      onDrop={(event) => {
        if (!event.dataTransfer?.files.length) return;
        event.preventDefault();
        addFiles(event.dataTransfer.files);
      }}
    >
      <div class="composer-context">
        <Show when={core()==='work' && props.conversation.session()?.session.id} keyed>{session=>
          <div class="agent-tools">
            <AgentPanel session={session} state={props.conversation.session()?.control} busy={busy()} draft={draft()}
              change={value=>props.updateControl(session,value)} reload={()=>props.conversation.reload(session)} use={props.conversation.useQueued}/>
            <Investigations session={session} paths={contextFiles()} busy={busy()} draft={draft()} use={editDraft}
              model={activeProvider()?.model} open={props.selectSession}/>
          </div>
        }</Show>
        <Show when={attachments().length}>
          <div class="attachment-chips">
            <For each={attachments()}>
              {(item, index) => (
                <div class="attachment-chip">
                  <button type="button" title={item.name} aria-describedby={attachmentSelection(attachments()[index()]) ? 'attachment-info-'+index() : undefined}
                    onClick={() => previewAttachment(item, props.conversation.refreshAttachments)}>
                    <FileCode2 size={13} />
                    <span>{item.name}</span>
                  </button>
                  <Show when={attachmentSelection(attachments()[index()])}>{selection =>
                    <small class="attachment-selection" id={'attachment-info-'+index()} title={selection()}>{selection()}</small>
                  }</Show>
                  <button
                    type="button"
                    aria-label={tr('remove', '移除') + ' ' + item.name}
                    onClick={() => props.conversation.removeAttachment(index())}
                  >
                    <X size={12} />
                  </button>
                </div>
              )}
            </For>
          </div>
        </Show>
        <Show when={importing()}>
          <p class="panel-help" role="status">
            {tr('readingAttachment', '正在读取附件…')}
          </p>
        </Show>
        <Show when={toolResult()}>
          <div class="selection-chips">
            <Show when={toolResult()}>
              {(call) => (
                <button type="button" onClick={props.conversation.clearToolResult}
                  aria-label={tr('remove', '移除') + ' · ' + call().name + ' / ' + call().tool}>
                  <span>{tr('pluginContinue', '使用结果继续')} · {call().name} / {call().tool}</span>
                  <X size={11} />
                </button>
              )}
            </Show>
          </div>
        </Show>
        <Show when={contextFiles().length}>
          <div class="context-chips">
            <For each={contextFiles()}>
              {(file) => (
                <button onClick={() => toggleContext(file)} title={file}>
                  <FileCode2 size={13} />
                  <span>{file.split('/').pop()}</span>
                  <X size={12} />
                </button>
              )}
            </For>
          </div>
        </Show>
        <Show when={draftTask()}>
          {(task) => (
            <div class="selection-chips">
              <button type="button" data-act="un-task" title={tr('remove', '移除')}>
                <ListTodo size={13} />
                <span title={task().text}>{tr('taskCurrent', '当前任务')} · {task().text}</span>
                <X size={12} />
              </button>
            </div>
          )}
        </Show>
      </div>
      <form
        id="composer"
        class="composer"
        style={component('composer')}
        onSubmit={(event) => {
          event.preventDefault();
          void sendPrompt();
        }}
      >
        <ComponentWidget name="composer" label={tr('composerOptions', '消息选项')} />
        <commands.Menu/>
        <textarea
          id="prompt"
          rows="2"
          maxLength={promptTextLimit}
          value={draft()}
          onInput={(event) => commands.edit(event.currentTarget.value)}
          onPaste={event=>{
            const data=event.clipboardData;
            if (!data?.files.length || data.getData('text/plain')) return;
            event.preventDefault();
            addFiles(data.files);
          }}
          onKeyDown={commands.keyboard}
          onBlur={() => {commands.hide();commands.setComposing(false);}}
          onCompositionStart={() => commands.setComposing(true)}
          onCompositionEnd={() => commands.setComposing(false)}
          aria-autocomplete="list"
          aria-controls={commands.visible() ? 'composer-commands' : undefined}
          aria-activedescendant={commands.selected()}
          aria-description={tr('commandSlashHint','键入 / 打开快捷操作')}
          placeholder={core() === 'daily' ? tr('messageDraft', '输入消息…')
            : mode() === 'plan' ? tr('planDraft', '想先梳理什么？描述目标和限制…') : say('ask')}
          aria-label={core() === 'daily' ? tr('messageDraft', '输入消息…') : say('ask')}
          aria-keyshortcuts={shortcutPreferences.binding('focusComposer') ?? undefined}
        />
        <div class="composer-bottom">
          <div class="composer-tools">
            <Show when={!props.needProject}>
            <button class="composer-tool composer-options-trigger" type="button" popovertarget="composer-options"
              title={tr('composerOptions', '消息选项')} aria-label={tr('composerOptions', '消息选项')}>
              <Plus size={19} aria-hidden="true" />
              <Show when={pickedCount()}><span class="composer-context-count">{pickedCount()}</span></Show>
            </button>
            <div ref={options} id="composer-options" class="compose-options" popover="auto" role="group"
              aria-label={tr('composerOptions', '消息选项')} on:toggle={event => {
                if ((event as ToggleEvent).newState === 'closed') setPicker(false);
              }}>
              <input ref={filePicker} id="composer-attachments" type="file" accept={attachmentTypes} multiple hidden
                disabled={importing()}
                onChange={event => {
                  if (event.currentTarget.files?.length) addFiles(event.currentTarget.files);
                  event.currentTarget.value = '';
                }}
                aria-label={tr('attach', '添加附件')} />
              <Show when={!picker()} fallback={
                <div class="composer-extension-picker">
                  <button type="button" class="footer-link" data-picker-back onClick={() => {
                    setPicker(false);
                    queueMicrotask(() => options?.querySelector<HTMLButtonElement>('[data-compose-picker="skills"]')?.focus());
                  }}>← {tr('back', '返回')}</button>
                    <div class="compose-extension-list" role="group" aria-label={tr('skills', '技能')}>
                      <For each={props.conversation.availableSkills()} fallback={<p class="panel-help">{tr('composerNoSkills', '当前模式没有可用技能')}</p>}>{skill =>
                        <label class="compose-extension-row">
                          <input type="checkbox" checked={selectedSkills().includes(skill.id)}
                            onChange={event => {
                              toggleSelectedSkill(skill.id);
                              event.currentTarget.checked = selectedSkills().includes(skill.id);
                            }} />
                          <span><strong>{skill.name}</strong><Show when={skill.description}><small>{skill.description}</small></Show></span>
                        </label>
                      }</For>
                    </div>
                </div>
              }>
              <button type="button" class="footer-link" data-compose-picker="skills" onClick={openPicker}>
                <BookOpen size={16} aria-hidden="true" /><span>{tr('skills', '技能')}</span>
                <Show when={selectedSkills().length}><small>{selectedSkills().length}</small></Show>
              </button>
              <button type="button" class="footer-link" onClick={() => { closeOptions(); props.openPlugins(); }}>
                <Puzzle size={16} aria-hidden="true" /><span>{tr('plugins', '插件')}</span>
              </button>
              <button type="button" class="footer-link" disabled={importing()}
                onClick={() => { closeOptions(); filePicker?.click(); }}>
                <Paperclip size={16} aria-hidden="true" /><span>{tr('attach', '添加附件')}</span>
              </button>
              <Show when={core() === 'work'}>
                <button type="button" class="footer-link" onClick={() => { closeOptions(); props.inspectFiles(); }}>
                  <FolderOpen size={16} aria-hidden="true" /><span>{say('source')}</span>
                </button>
              </Show>
              <button type="button" class="footer-link" data-act="context-budget" onClick={closeOptions}>
                <BarChart3 size={16} aria-hidden="true" /><span>{tr('contextBudget', '上下文预算')}</span>
              </button>
              <button type="button" class="footer-link" onClick={() => { closeOptions(); props.openPalette(); }}>
                <Command size={16} aria-hidden="true" /><span>{tr('commandActions','快捷操作')}</span>
                <kbd aria-hidden="true">/</kbd>
              </button>
              <Show when={core() === 'work' && mode() === 'build'}>
                <div class="compose-permissions">
                  <label class="settings-check work-check-toggle" title={translate('editFromReadsHelp')}>
                    <input type="checkbox" data-testid="edit-from-reads" disabled={props.conversation.session()?.control?.readOnly}
                      checked={editFromReads() && !props.conversation.session()?.control?.readOnly} onChange={event=>setReadScope(event.currentTarget.checked)}/>
                    <span>{translate('editFromReads')}</span>
                  </label>
                  <Show when={boot()?.restrictedCommands?.supported}><label class="settings-check work-check-toggle">
                    <input type="checkbox" checked={restrictedCommands()} onChange={event => setRestrictedCommands(event.currentTarget.checked)} />
                    <span>{tr('restrictedCommandsOptIn', '允许建议受限指令')}</span>
                  </label></Show>
                </div>
              </Show>
              </Show>
            </div>
            <div class="composer-approval">
              <button type="button" class="composer-tool composer-approval-trigger" popovertarget="composer-approval-options"
                disabled={props.updatingApproval} title={tr('operationApproval', '操作审批')}
                aria-label={tr('operationApproval', '操作审批') + ' · ' + tr('approvalMode-' + approval(), approvalLabels[approval()])}>
                <ShieldCheck size={16} aria-hidden="true" /><span>{tr('approvalMode-' + approval(), approvalLabels[approval()])}</span>
              </button>
              <div ref={approvalMenu} id="composer-approval-options" class="compose-options composer-approval-menu" popover="auto"
                role="group" aria-label={tr('operationApproval', '操作审批')}>
                <For each={approvalModes}>{value =>
                  <button type="button" class="footer-link composer-approval-option" aria-pressed={value === approval()}
                    disabled={props.updatingApproval} onClick={() => { approvalMenu?.hidePopover(); void props.saveApproval(value); }}>
                    <span><strong>{tr('approvalMode-' + value, approvalLabels[value])}</strong>
                      <small>{tr('approvalHint-' + value, approvalHints[value])}</small></span>
                  </button>
                }</For>
              </div>
            </div>
            <button class="composer-tool attach-trigger" type="button" disabled={importing()}
              aria-label={tr('attach', '添加附件')} title={tr('attach', '添加附件')} onClick={() => filePicker?.click()}>
              <Paperclip size={17} aria-hidden="true" />
            </button>
            </Show>
            <div class="companion-slot" innerHTML={companion()} />
            <Show when={core() === 'work' && !props.needProject}>
              <div class="mode-switch" data-active={mode()} role="group" aria-label={tr('mode', '模式')}>
                <button type="button" classList={{ active: mode() === 'plan' }} aria-pressed={mode() === 'plan'} title={tr('planHint', '先分析需求，制定方案')}
                  onClick={() => changeMode('plan')}>{tr('plan', '规划')}</button>
                <button type="button" classList={{ active: mode() === 'build' }} aria-pressed={mode() === 'build'} title={tr('buildHint', '根据需求编写代码，提出修改')}
                  onClick={() => changeMode('build')}>{tr('build', '执行')}</button>
              </div>
            </Show>
          </div>
          <div class="composer-routing">
            <Show when={!props.needProject}>
            <ComposerModel boot={props.boot!} active={activeProvider()} disabled={props.updatingModel || busy()}
              save={props.saveModel} add={props.addModel} say={translate} />
            <Show when={activeProvider()?.model && activeProvider()?.kind !== 'opencode'}>
              <ComposerEffort provider={activeProvider()!} disabled={props.updatingModel || busy()} save={props.saveModel} say={translate} />
            </Show>
            </Show>
            <div class="send-group">
            <Show when={!props.needProject} fallback={
              <button class="send-button open-project-button" type="button" onClick={props.openProject}
                aria-label={say('pickProject')} title={say('pickProject')}>
                <FolderOpen size={16} aria-hidden="true" /><span>{say('pickProject')}</span>
              </button>
            }>
            <Show
              when={busy()}
              fallback={
                <button
                  class="send-button"
                  type="submit"
                  disabled={(!draft().trim() && !draftTask()) || props.conversation.sendBlocked()}
                  aria-label={say('send')}
                  aria-keyshortcuts={sendBinding() ?? undefined}
                  title={sendHint() ? say('send') + ' (' + sendHint() + ')' : say('send')}
                >
                  <ArrowUp size={20} stroke-width={2.4} aria-hidden="true" />
                </button>
              }
            >
              <button
                class="send-button stop-button"
                type="button"
                aria-label={say('stop')}
                title={say('stop')}
                onClick={props.conversation.stop}
              >
                <Square size={13} fill="currentColor" />
              </button>
            </Show>
            </Show>
            </div>
          </div>
        </div>
      </form>
    </div>
  );
}
