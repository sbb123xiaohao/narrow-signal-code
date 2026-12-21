import { For, Show, createMemo, createSignal, onCleanup, onMount } from 'solid-js';
import { ChevronDown } from 'lucide-solid';
import { motionAllowed, pref } from '../web/appearance.js';
import type { ReplyPhase } from '../shared/reply-progress.js';
import type { ReplyStream, Submission } from './reply-stream.js';
import { useComponent, useComponentStyle } from './component-widgets.js';

const phrases = ['thinkingNow', 'replyThinking1', 'replyThinking2', 'replyThinking3', 'replyThinking4'];
const labels: Record<ReplyPhase, string> = {
  thinking:'thinkingNow', answering:'answeringNow', retrying:'replyRetrying', preparingTool:'replyPrepareTool',
  readingProject:'replyRead', searchingProject:'replySearch', searchingWeb:'replyWeb', runningChecks:'replyCheck',
  runningCommand:'replyCommand', usingTool:'replyTool', stopping:'replyStopping',
};
function elapsed(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2,'0');
}

export function ReplyIndicator(props: {
  live: ReplyStream;
  submission: Submission;
  tr(key: string, fallback: string): string;
}) {
  const {live, tr} = props;
  const entry = useComponent('generation');
  const style = useComponentStyle();
  const [now, setNow] = createSignal(performance.now());
  const [open, setOpen] = createSignal(false);
  const step = (index: number) => tr('replyStep','Step {n}').replace('{n}', String(index + 1));
  const status = (phase: ReplyPhase) => phase === 'thinking' && !props.submission.thinking
    ? tr('replyPreparing','Preparing a reply') : tr(labels[phase], phase);
  const canonical = createMemo(() => status(live.phase()));
  const time = () => elapsed(now() - props.submission.started);
  const caption = createMemo(() => {
    const current = canonical();
    if (live.phase() !== 'thinking' || !props.submission.thinking) return current;
    const since = live.activity().at(-1)?.at ?? now();
    const i = Math.max(0, Math.floor((now() - since) / 5500));
    if (pref('replyPhrases') !== 'on') return current;
    const custom = entry()?.phrases;
    const position = motionAllowed() ? i : 0;
    if (custom?.length) return custom[position % custom.length].trim();
    return tr(phrases[position % phrases.length], current);
  });
  onMount(() => {
    let timer: number | undefined;
    const sync = () => {
      window.clearInterval(timer);
      if (document.hidden) return;
      setNow(performance.now());
      timer = window.setInterval(() => setNow(performance.now()), 1000);
    };
    sync();
    document.addEventListener('visibilitychange', sync);
    onCleanup(() => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', sync);
    });
  });
  return <div class="reply-progress" data-phase={live.phase()}>
    <span class="screen-reader-text" role="status" aria-atomic="true">{canonical()}</span>
    <button class="generation-status" type="button" aria-expanded={open()} aria-controls="reply-activity"
      style={style('generation')} aria-label={tr('component.generation','Reply progress') + ' · ' + canonical()}
      onClick={() => setOpen(!open())}>
      <span class="reply-wave" aria-hidden="true"><i/><i/><i/><i/><i/></span>
      <Show when={caption()} keyed>{label =>
        <span class="reply-phrase" title={label}>{label}{/[.…。!?！？]$/.test(label) ? '' : '…'}</span>
      }</Show>
      <Show when={live.index() > 0}><span class="reply-step">{step(live.index())}</span></Show>
      <span class="reply-time" aria-hidden="true">{time()}</span>
      <ChevronDown size={13} aria-hidden="true"/>
    </button>
    <div id="reply-activity" hidden={!open()}>
      <Show when={open()}>
        <div class="reply-activity-heading"><strong>{props.submission.model || 'Narrow Signal'}</strong>
          <span>{step(live.index())}</span><span>{time()}</span>
        </div>
        <ol>
          <For each={live.activity().slice(-6)}>{item =>
            <li><time>{elapsed(item.at - props.submission.started)}</time>
              <span>{status(item.phase)}</span><Show when={live.index() > 0}><small>{step(item.index)}</small></Show>
            </li>
          }</For>
        </ol>
      </Show>
    </div>
  </div>;
}
