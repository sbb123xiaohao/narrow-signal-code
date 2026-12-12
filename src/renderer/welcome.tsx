import { For, Show, createSignal, onCleanup, onMount, untrack } from 'solid-js';
import { ArrowLeft, ArrowRight, Bot, FileCode2, Settings2, X } from 'lucide-solid';
import type { Core } from '../shared/contracts.js';
import { languages, t } from '../web/i18n.js';
import { themePicker } from '../web/theme-picker.js';
import { showDialog } from '../web/modal-focus.js';

interface WelcomeProps {
  locale: string;
  theme: string;
  core: Core;
  changeLocale(value: string): void;
  changeTheme(value: string): void;
  finish(core?: Core, configureModel?: boolean): void;
}

export function Welcome(props: WelcomeProps) {
  const [step, setStep] = createSignal(0);
  const [space, setSpace] = createSignal<Core>(props.core);
  const label = (key: string) => { props.locale; return t(key); };
  const choices = () => { props.locale; return themePicker(untrack(() => props.theme)); };
  const titles = ['welcomeTitle', 'welcomeSpace', 'welcomeReady'];
  let dialog!: HTMLDialogElement;
  let heading!: HTMLHeadingElement;
  onMount(() => showDialog(dialog));
  onCleanup(() => dialog.close());
  function move(delta: number) {
    setStep(step() + delta);
    heading.focus();
  }
  function advance(event: SubmitEvent) {
    event.preventDefault();
    if (step() < 2) move(1);
    else props.finish(space());
  }
  return <dialog ref={dialog} id="welcome-dialog" class="feature-dialog welcome-dialog" aria-labelledby="welcome-title"
    onCancel={event => { event.preventDefault(); props.finish(); }}>
    <form class="welcome-form" onSubmit={advance}>
      <aside class="welcome-sidebar">
        <div class="welcome-brand"><img class="brand-mark" src="/icon.png" alt="" />Narrow Signal</div>
        <ol class="welcome-steps" aria-label={label('start')}>
          <For each={['appearance', 'workspace', 'welcomeReady']}>{(name, i) =>
            <li aria-current={step() === i() ? 'step' : undefined}><span aria-hidden="true">{i() + 1}</span>{label(name)}</li>
          }</For>
        </ol>
      </aside>
      <div class="welcome-main">
        <button class="icon-button welcome-close" type="button" title={label('close')} aria-label={label('close')} onClick={() => props.finish()}><X size={17} /></button>
        <section class="welcome-content">
          <h1 ref={heading} id="welcome-title" tabindex={-1}>{label(titles[step()])}</h1>
          <Show when={step() === 0}>
            <label class="welcome-language">
              <span>{label('language')}</span>
              <select id="welcome-language" value={props.locale} onChange={event => props.changeLocale(event.currentTarget.value)}>
                <For each={languages}>{([id, name]) => <option value={id}>{name}</option>}</For>
              </select>
            </label>
            <div class="welcome-themes" innerHTML={choices()}
              onChange={event => { if (event.target instanceof HTMLInputElement) props.changeTheme(event.target.value); }} />
          </Show>
          <Show when={step() === 1}>
            <fieldset class="welcome-spaces">
              <legend class="welcome-visually-hidden">{label('workspace')}</legend>
              <label class="welcome-space">
                <input type="radio" name="welcome-core" value="daily" checked={space() === 'daily'} onChange={() => setSpace('daily')} />
                <span><Bot size={18} /><strong>{label('dailyCore')}</strong><small>{label('welcomeDaily')}</small></span>
              </label>
              <label class="welcome-space">
                <input type="radio" name="welcome-core" value="work" checked={space() === 'work'} onChange={() => setSpace('work')} />
                <span><FileCode2 size={18} /><strong>{label('workCore')}</strong><small>{label('welcomeWork')}</small></span>
              </label>
            </fieldset>
          </Show>
          <Show when={step() === 2}>
            <p class="welcome-help">{label(space() === 'daily' ? 'welcomeNextDaily' : 'welcomeNextWork')}</p>
            <button class="button quiet" type="button" onClick={() => props.finish(space(), true)}><Settings2 size={16} />{label('models')}</button>
          </Show>
        </section>
        <footer class="welcome-actions">
          <button type="button" class="button quiet" onClick={() => props.finish()}>{label('welcomeLater')}</button>
          <div>
            <Show when={step() > 0}><button type="button" class="button quiet" onClick={() => move(-1)}><ArrowLeft size={15} />{label('welcomeBack')}</button></Show>
            <button class="button primary" type="submit">{label(step() === 2 ? 'launch' : 'continue')}<ArrowRight size={16} /></button>
          </div>
        </footer>
      </div>
    </form>
  </dialog>;
}
