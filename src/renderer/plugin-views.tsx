import { createEffect, createMemo, createSignal, onCleanup, Show } from 'solid-js';
import { ArrowLeft, TextCursorInput } from 'lucide-solid';
import type { Core, Overview, SessionView } from '../shared/contracts.js';
import { promptTextLimit } from '../shared/contracts.js';
import type { PluginView } from '../shared/runtime-components.js';
import { t } from '../web/i18n.js';

interface Screen {
  key: string;
  plugin: string;
  view: PluginView;
  main: boolean;
}

export function pluginViews(overview?: Overview) {
  const pages: Screen[] = [];
  let main: Screen | undefined;
  if (window.nuvoraWindow?.safeMode) return { main, pages };
  for (const { enabled, manifest, revision } of overview?.plugins ?? []) {
    if (!enabled) continue;
    const owner = { plugin: manifest.name, key: manifest.id + ':' + revision };
    if (manifest.runtime?.ui && overview?.runtimePlugins?.ui === manifest.id) {
      main = { ...owner, view: manifest.runtime.ui, main: true };
    }
    for (const view of manifest.pages ?? []) {
      pages.push({ ...owner, view, key: owner.key + ':' + view.id, main: false });
    }
  }
  return { main, pages };
}

export function PluginScreen(props: {
  screen: Screen; core: Core; locale: string; dark: boolean; session?: SessionView;
  stream: string; busy: boolean; close(): void; stop(): void; insert(text: string): boolean;
}) {
  const [connection, setConnection] = createSignal<MessagePort>();
  const [draft, setDraft] = createSignal('');
  const messages = createMemo(() => props.screen.main ?
    props.session?.messages.map(({ role, text, created }) => ({ role, text, created })) : undefined);
  function initialize(frame: HTMLIFrameElement) {
    if (connection() || !frame.contentWindow) return;
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = ({ data }) => {
      if (typeof data?.draft === 'string') setDraft(data.draft.length <= promptTextLimit ? data.draft : '');
    };
    frame.contentWindow.postMessage(props.screen.view, '*', [port2]);
    setConnection(port1);
  }
  createEffect(() => connection()?.postMessage({
    core: props.core, locale: props.locale, dark: props.dark,
    ...(props.screen.main ? { messages: messages() } : {}),
  }));
  createEffect(() => {
    if (!props.screen.main) return;
    const channel = connection(), stream = props.stream, busy = props.busy;
    const frame = requestAnimationFrame(() => channel?.postMessage({ stream, busy }));
    onCleanup(() => cancelAnimationFrame(frame));
  });
  onCleanup(() => connection()?.close());
  return <section class="plugin-screen" aria-label={props.screen.view.title}>
    <header>
      <button class="button quiet compact" onClick={props.close}>
        <ArrowLeft size={14} />{t(props.screen.main ? 'pluginViewDefault' : 'pluginViewBack')}
      </button>
      <span>{props.screen.plugin} · {props.screen.view.title}</span>
      <Show when={props.busy && props.screen.view.surface === 'workspace'}>
        <button class="button compact" onClick={props.stop}>{t('stop')}</button>
      </Show>
      <Show when={draft()}>
        <button class="button compact" disabled={props.busy} title={draft()} onClick={() => {
          if (props.insert(draft())) setDraft('');
        }}><TextCursorInput size={14} />{t('pluginDraft')}</button>
      </Show>
    </header>
    <iframe sandbox="allow-scripts" title={props.screen.view.title} src="/plugin-view.html"
      onLoad={event => initialize(event.currentTarget)} />
  </section>;
}
