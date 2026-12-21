import { For, Show, createSignal, onMount } from 'solid-js';
import { render } from 'solid-js/web';
import { t } from '../web/i18n.js';
import { getView } from '../web/state.js';
import type {
  PermissionDecision,
  PermissionSnapshot,
  PermissionSource,
} from '../shared/permissions.js';
import { permissionDecisions, permissionTargetLimit } from '../shared/permissions.js';
import { workspaceToolSource } from '../shared/plugins.js';
import { api } from '../web/ui.js';
import {sandboxBackendLabel,sandboxDescription,sandboxModeLabel,sandboxPlatformLabel,sandboxStatusLabel} from '../web/sandbox-labels.js';

interface Props {
  sessionId?: string;
  tr(key: string, fallback: string): string;
}

// Every label pairs an interface text key with its Chinese fallback.
const capabilityKeys: Record<string, string> = {
  'file-read': 'permCapFileRead', 'file-edit': 'permCapFileEdit', 'plugin-tool': 'permCapPluginTool',
  'agent-command': 'sandboxAgentCommand', 'local-terminal': 'permCapTerminal',
  'web-search': 'webSearchTool',
};
const capabilityLabels: Record<string, string> = {
  'file-read': '文件读取',
  'file-edit': '文件改动',
  'plugin-tool': '插件工具',
  'agent-command': 'Agent 指令及其联网',
  'local-terminal': '本机项目终端',
  'web-search': '联网搜索',
};

const statusKeys: Record<string, string> = {
  active: 'pluginEnabled', pending: 'permStatusPending', disabled: 'permStatusDisabled', external: 'permStatusExternal',
};
const statusLabels: Record<string, string> = {
  active: '已启用',
  pending: '待支持',
  disabled: '已关闭',
  external: '用户主动打开',
};

export const sourceKeys: Record<PermissionSource, string> = {
  builtin: 'runtimeDefault', user: 'permSourceUser', project: 'permSourceProject',
  session: 'permSourceSession', migrated: 'permSourceMigrated', plugin: 'runtimeKind.approval',
};
const sourceLabels: Record<PermissionSource, string> = {
  builtin: '内置默认',
  user: '用户设置',
  project: '项目策略',
  session: '本会话临时',
  migrated: '旧授权迁移',
  plugin: '审批策略插件',
};

const decisionKeys: Record<PermissionDecision, string> = {
  allow: 'permDecisionAllow', ask: 'permDecisionAsk', deny: 'reject',
};
const decisionLabels: Record<PermissionDecision, string> = {
  allow: '允许',
  ask: '询问',
  deny: '拒绝',
};

export function PermissionSettings(props: Props) {
  const [snapshot, setSnapshot] = createSignal<PermissionSnapshot | null>(null);
  const [loading, setLoading] = createSignal(true);
  const [error, setError] = createSignal('');
  const [plugin, setPlugin] = createSignal('');
  const [tool, setTool] = createSignal('*');
  const [target, setTarget] = createSignal('*');
  const [decision, setDecision] = createSignal<PermissionDecision>('ask');
  const say = (key: string, fallback: string) => props.tr(key, fallback);
  // Fill the "{name}" placeholders of a translated template.
  const fill = (key: string, fallback: string, values: Record<string, string | number>) =>
    say(key, fallback).replace(/\{(\w+)\}/g, (placeholder, name: string) => name in values ? String(values[name]) : placeholder);
  // Fixed server messages arrive with a text key; an unknown key keeps the stored text.
  const serverText = (key: string | undefined, text: string) => key && t(key) !== key ? t(key) : text;

  async function refresh() {
    setLoading(true);
    setError('');
    try {
      const qs = props.sessionId ? `?session=${encodeURIComponent(props.sessionId)}` : '';
      const data = await api<PermissionSnapshot>(`permissions${qs}`);
      setSnapshot(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : say('permLoadFailed', '无法加载权限信息'));
    } finally {
      setLoading(false);
    }
  }

  onMount(() => {
    void refresh();
  });

  async function saveRule(event: Event) {
    event.preventDefault();
    const p = plugin().trim();
    if (!p) return;
    try {
      await api('permissions/rule', {
        plugin: p,
        tool: tool().trim() || '*',
        target: target().trim() || '*',
        decision: decision(),
      });
      setPlugin('');
      setTool('*');
      setTarget('*');
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : say('permSaveRuleFailed', '保存规则失败'));
    }
  }

  async function removeRule(id: string) {
    try {
      await api('permissions/rule/delete', { id });
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : say('permDeleteRuleFailed', '删除规则失败'));
    }
  }

  async function revokeGrant(id: string) {
    try {
      await api('permissions/grant/revoke', { id });
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : say('permRevokeFailed', '撤销授权失败'));
    }
  }

  async function reviewPolicy(accept: boolean) {
    const hash = snapshot()?.projectPolicy?.hash;
    if (!hash) return;
    try {
      await api('permissions/policy/review', { accept, hash });
      await refresh();
    } catch (e) {
      await refresh();
      setError(e instanceof Error ? e.message : say('permReviewFailed', '审阅项目策略失败'));
    }
  }

  return (
    <div class="permission-settings">
      <div class="preferences-page-heading">
        <h3>{props.tr('permissions', '权限与沙箱')}</h3>
        <p class="hint">
          {snapshot()?.core === 'daily'
            ? say('permIntroDaily', '日常空间只能使用你添加的附件和这里可用的工具，无法修改项目文件。')
            : say('permIntroWork', '查看哪些文件和工具可以使用，设置何时需要你确认，或撤销临时授权。')}
        </p>
      </div>

      <Show when={error()}>
        <p class="inline-error">{error()}</p>
      </Show>

      <Show when={!loading() && snapshot()} fallback={<Show when={loading()}><p class="hint">{say('permLoading', '正在读取权限配置…')}</p></Show>}>
        {(data) => (
          <div class="permission-sections">
            <section class="permission-block">
              <h4>{say('permCapabilities', '生效能力与范围')}</h4>
              <div class="permission-table">
                <For each={data().capabilities}>
                  {(cap) => (
                    <div class="permission-row">
                      <div>
                        <strong>{capabilityKeys[cap.id] ? say(capabilityKeys[cap.id], capabilityLabels[cap.id]) : cap.id}</strong>
                        <span class="badge">{statusKeys[cap.status] ? say(statusKeys[cap.status], statusLabels[cap.status]) : cap.status}</span>
                        <span class="badge subtle">{say(sourceKeys[cap.source], sourceLabels[cap.source])}</span>
                      </div>
                      <div class="hint">
                        {cap.id === 'agent-command' && data().isolation ? sandboxDescription(data().isolation!.backend) : serverText(cap.scopeKey, cap.scope)}
                        {cap.approvalMode ? ' · ' + t('approvalMode-' + cap.approvalMode) : ''}
                      </div>
                    </div>
                  )}
                </For>
              </div>
            </section>

            <Show when={data().core === 'work' && data().isolation}>
              {(iso) => (
                <section class="permission-block">
                  <h4>{t('sandboxMethod')} · {sandboxPlatformLabel(iso().backend.platform)}</h4>
                  <div class="permission-row">
                    <div>
                      <strong>{sandboxBackendLabel(iso().backend.backend)}</strong>
                      <span class="badge">{sandboxModeLabel(iso().backend.mode)}</span>
                      <Show when={iso().backend.supported}><span class="badge">{sandboxStatusLabel(iso().backend)}</span></Show>
                    </div>
                    <div class="hint">{sandboxDescription(iso().backend)}</div>
                  </div>
                </section>
              )}
            </Show>

            <Show when={data().projectPolicy}>
              {(policy) => (
                <section class="permission-block">
                  <h4>{fill('permPolicyReviewOf', '项目策略审阅（{path}）', { path: policy().path })}</h4>
                  <p class="hint">
                    {fill('permPolicyStatus', '状态：{status}', { status: policy().status === 'pending' ? say('permPolicyPending', '待审阅')
                      : policy().status === 'accepted' ? say('permPolicyAccepted', '已采纳') : say('permPolicyRejected', '已拒绝') })}
                    {policy().rules.length ? fill('permPolicyRuleCount', ' · 包含 {count} 条规则', { count: policy().rules.length }) : ''}
                  </p>
                  <Show when={policy().rules.length > 0}>
                    <ul class="permission-list">
                      <For each={policy().rules}>
                        {(r) => (
                          <li>
                            <code>{r.plugin}/{r.tool}</code> → <strong>{say(decisionKeys[r.decision], decisionLabels[r.decision])}</strong>{fill('permPolicyTarget', '（目标：{target}）', { target: r.target })}
                          </li>
                        )}
                      </For>
                    </ul>
                  </Show>
                  <div class="review-actions">
                    <button class="button quiet compact" type="button" onClick={() => void reviewPolicy(false)}>
                      {say('permPolicyReject', '拒绝项目策略')}
                    </button>
                    <button class="button primary compact" type="button" onClick={() => void reviewPolicy(true)}>
                      {say('permPolicyAccept', '采纳项目策略')}
                    </button>
                  </div>
                </section>
              )}
            </Show>

            <Show when={data().project}>
              <section class="permission-block">
                <h4>{say('permRulesTitle', '工具权限规则')}</h4>
                <Show when={data().core === 'work'}>
                  <p class="hint">{t('projectExploration')} · <code>{workspaceToolSource}</code> · {t('workspaceRead')}</p>
                </Show>
                <form class="permission-rule-form" onSubmit={(e) => void saveRule(e)}>
                  <input
                    type="text"
                    placeholder={say('permPluginPlaceholder', '工具来源 ID（如 text-stats）')}
                    value={plugin()}
                    onInput={(e) => setPlugin(e.currentTarget.value)}
                  />
                  <input
                    type="text"
                    placeholder={say('permToolPlaceholder', '工具 ID（默认 *）')}
                    value={tool()}
                    onInput={(e) => setTool(e.currentTarget.value)}
                  />
                  <input
                    type="text"
                    placeholder={say('permTargetPlaceholder', '目标资源（默认 *）')}
                    maxLength={permissionTargetLimit}
                    value={target()}
                    onInput={(e) => setTarget(e.currentTarget.value)}
                  />
                  <select value={decision()} onChange={(e) => setDecision(e.currentTarget.value as PermissionDecision)}>
                    <For each={permissionDecisions}>
                      {(d) => <option value={d}>{say(decisionKeys[d], decisionLabels[d])}</option>}
                    </For>
                  </select>
                  <button class="button primary compact" type="submit">{say('permSaveRule', '保存规则')}</button>
                </form>
                <Show when={data().rules.length > 0} fallback={<p class="hint">{say('permNoRules', '暂无自定义规则，默认按「询问」处理。')}</p>}>
                  <div class="permission-table">
                    <For each={data().rules}>
                      {(rule) => (
                        <div class="permission-row">
                          <div>
                            <code>{rule.plugin} / {rule.tool}</code>
                            <span>{fill('permTarget', '目标：{target}', { target: rule.target })}</span>
                            <span class="badge">{say(decisionKeys[rule.decision], decisionLabels[rule.decision])}</span>
                            <span class="badge subtle">{say(sourceKeys[rule.source], sourceLabels[rule.source])}</span>
                          </div>
                          <Show when={rule.source !== 'project'}>
                            <button class="button quiet compact" type="button" onClick={() => void removeRule(rule.id)}>
                              {say('permDelete', '删除')}
                            </button>
                          </Show>
                        </div>
                      )}
                    </For>
                  </div>
                </Show>
              </section>

              <section class="permission-block">
                <h4>{say('permGrantsTitle', '本会话临时授权')}</h4>
                <Show when={data().grants.length > 0} fallback={<p class="hint">{say('permNoGrants', '当前没有活跃的会话临时授权。')}</p>}>
                  <div class="permission-table">
                    <For each={data().grants}>
                      {(grant) => (
                        <div class="permission-row">
                          <div>
                            <code>{grant.plugin} / {grant.tool}</code>
                            <span>{fill('permTarget', '目标：{target}', { target: grant.target })}</span>
                            <span class="hint">
                              {grant.expiresAt ? fill('permExpiresAt', '有效期至 {time}', { time: new Date(grant.expiresAt).toLocaleTimeString() })
                                : say('permSessionOnly', '当前会话有效')}
                            </span>
                          </div>
                          <button class="button quiet compact" type="button" onClick={() => void revokeGrant(grant.id)}>
                            {say('permRevoke', '撤销')}
                          </button>
                        </div>
                      )}
                    </For>
                  </div>
                </Show>
              </section>

              <Show when={data().isolation}>
                {(iso) => (
                  <>
                    <section class="permission-block">
                      <h4>{say('permExecutorsTitle', '执行方式与隔离状态')}</h4>
                      <div class="permission-table">
                        <For each={iso().executors}>
                          {(ex) => (
                            <div class="permission-row">
                              <div>
                                <strong>{ex.kind === 'restricted-command' ? t('sandboxAgentCommand') : serverText(ex.labelKey, ex.label)}</strong>
                                <span class="badge">{ex.kind === 'restricted-command' ? t(ex.isolated ? 'sandboxAvailable' : 'sandboxDisabled') : t(ex.isolated ? 'executionIsolated' : 'executionExternal')}</span>
                              </div>
                              <div class="hint">{ex.kind === 'mcp' || ex.kind === 'openclaw' ? t('externalToolWarning') : ex.kind === 'restricted-command' ? sandboxDescription(iso().backend) :
                                fill('permExecutorMechanism', '{mechanism} · 网络：{network}', {
                                  mechanism: serverText(ex.mechanismKey, ex.mechanism), network: serverText(ex.networkKey, ex.networkScope) })}</div>
                            </div>
                          )}
                        </For>
                      </div>
                    </section>

                    <section class="permission-block">
                      <h4>{say('permNetworkTitle', '模型连接与工具联网')}</h4>
                      <div class="permission-table">
                        <div class="permission-row">
                          <div>
                            <strong>{say('permModelConnection', '模型连接')}</strong>
                            <span class="badge">{iso().network.modelConnection.active ? say('permConfigured', '已配置') : say('permNotConfigured', '未配置')}</span>
                          </div>
                          <div class="hint">{iso().network.modelConnection.active
                            ? fill('permModelConnected', '已配置 {name}', { name: iso().network.modelConnection.provider })
                            : say('permModelMissing', '未配置模型连接')}</div>
                        </div>
                        <div class="permission-row">
                          <div>
                            <strong>{t('sandboxToolNetwork')}</strong>
                            <span class="badge">{t(iso().backend.supported ? 'sandboxOffline' : 'sandboxDisabled')}</span>
                          </div>
                          <div class="hint">{sandboxDescription(iso().backend)}</div>
                        </div>
                      </div>
                    </section>
                  </>
                )}
              </Show>

              <section class="permission-block">
                <h4>{say('permAuditTitle', '最近的授权与操作（已隐藏敏感信息）')}</h4>
                <Show when={data().audit.length > 0} fallback={<p class="hint">{say('permNoAudit', '暂无授权和操作记录。')}</p>}>
                  <div class="permission-table">
                    <For each={data().audit.slice(0, 20)}>
                      {(entry) => (
                        <div class="permission-row">
                          <div>
                            <strong>{entry.action}</strong>
                            <span class="badge">{entry.decision}</span>
                            <span class="badge subtle">{say(sourceKeys[entry.source], sourceLabels[entry.source])}</span>
                          </div>
                          <div class="hint">
                            {fill('permAuditDetail', '目标：{target} · 生效范围：{scope} · {time}', {
                              target: entry.target, scope: entry.effectiveScope, time: new Date(entry.createdAt).toLocaleString() })}
                          </div>
                        </div>
                      )}
                    </For>
                  </div>
                </Show>
              </section>
            </Show>
          </div>
        )}
      </Show>
    </div>
  );
}

export function mountPermissionSettings(root: HTMLElement) {
  return render(
    () => (
      <PermissionSettings
        sessionId={getView()?.session.id}
        tr={(key, fallback) => {
          const val = t(key);
          return val && val !== key ? val : fallback;
        }}
      />
    ),
    root.querySelector<HTMLElement>('[data-permission-settings]')!
  );
}
