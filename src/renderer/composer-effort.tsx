import { selectContent } from '../web/select-content.js';
import { createMemo, For, Show } from 'solid-js';
import { SlidersHorizontal } from 'lucide-solid';
import { effortOptions, selectedEffort } from '../shared/reasoning.js';
import type { Provider, ReasoningEffort } from '../shared/contracts.js';
import { useComponent, useComponentStyle } from './component-widgets.js';

export function ComposerEffort(props: {
  provider: Provider;
  disabled: boolean;
  save(id: string, provider: Provider): Promise<boolean>;
  say(key: string): string;
}) {
  const entry = useComponent('reasoning');
  const style = useComponentStyle();
  const control = () => entry()?.reasoning?.control ?? 'select';
  const label = () => entry()?.reasoning?.label ?? props.say('composerThinking');
  const levels = createMemo(() => effortOptions(props.provider));
  const level = () => selectedEffort(props.provider);
  const disabled = () => props.disabled || levels().length < 2;
  const levelText = (value: ReasoningEffort) => props.say(value === 'default' ? 'wslDistroDefault' : 'effort_' + value);
  const select = async (effort: ReasoningEffort) => {
    if (disabled() || effort === level() || !levels().includes(effort)) return;
    const provider = props.provider;
    await props.save(provider.id, {...provider, effort});
  };
  let menu: HTMLDivElement | undefined;
  return (
    <div class="composer-effort" style={style('reasoning')} data-control={control()}>
      <SlidersHorizontal size={14} aria-hidden="true" />
      <Show when={control() !== 'select'} fallback={
        <label class="composer-effort-selector">
          <span class="composer-effort-label" title={label()}>{label()}</span>
          <select aria-label={props.say('reasoningEffort')} title={props.say('reasoningEffort') + ' · ' + levelText(level())} disabled={disabled()} value={level()}
            onChange={async event => {
              const element = event.currentTarget;
              await select(element.value as ReasoningEffort);
              if (element.isConnected) element.value = level();
            }}>
            {selectContent()}
            <For each={levels()}>{value =>
              <option value={value}>{levelText(value)}</option>
            }</For>
          </select>
        </label>
      }>
        <Show when={control() === 'menu'} fallback={
          <button type="button" class="composer-tool composer-effort-trigger" disabled={disabled()}
            aria-label={props.say('reasoningEffort') + ' · ' + levelText(level())}
            title={props.say('composerThinkingCycle')}
            onClick={() => void select(levels()[(levels().indexOf(level()) + 1) % levels().length])}>
            <span class="composer-effort-label">{label()}</span><span>{levelText(level())}</span>
          </button>
        }>
          <button type="button" class="composer-tool composer-effort-trigger" popovertarget="composer-effort-options"
            aria-label={props.say('reasoningEffort') + ' · ' + levelText(level())} disabled={disabled()}>
            <span class="composer-effort-label">{label()}</span><span>{levelText(level())}</span>
          </button>
          <div ref={menu} id="composer-effort-options" class="compose-options composer-effort-menu" popover="auto"
            role="group" aria-label={props.say('reasoningEffort')}>
            <For each={levels()}>{value =>
              <button type="button" class="footer-link" aria-pressed={value === level()} disabled={disabled()}
                onClick={() => { menu?.hidePopover(); void select(value); }}>{levelText(value)}</button>
            }</For>
          </div>
        </Show>
      </Show>
    </div>
  );
}
