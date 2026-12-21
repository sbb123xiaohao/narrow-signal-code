import { batch, createSignal, onCleanup } from 'solid-js';
import type { Mode, ReviewIssue, TokenUsage } from '../shared/contracts.js';
import { modelPhases, previewReply, toolPhases, type ReplyPhase } from '../shared/reply-progress.js';
import { err } from '../web/i18n.js';
import type { DraftAttachment } from '../web/attachments.js';

export interface Submission {
  id: string;
  text: string;
  parts: string[];
  model: string;
  mode: Mode;
  thinking: boolean;
  started: number;
}

export interface ReplyFailure {
  message: string;
  attachments?: DraftAttachment[];
  skills?: {id:string;name:string}[];
  model?: boolean;
  stopped?: boolean;
  partial?: string;
  original?: string;
  committed?: boolean;
  refresh?: string;
}

export type ReplyStream = ReturnType<typeof createReplyStream>;
type Step = {index: number; text: string};
type Activity = {index: number; phase: ReplyPhase; at: number};
type Completion = {id: string; reason?: string; blocked?: string[]; protocolErrors?: number; pluginBlocked?: number; truncated?: boolean; reviewIssue?:ReviewIssue};

export function createReplyStream() {
  const [submission, setSubmission] = createSignal<Submission>();
  const [previous, setPrevious] = createSignal<Step[]>([]);
  const [activity, setActivity] = createSignal<Activity[]>([]);
  const [phase, setPhase] = createSignal<ReplyPhase>('thinking');
  const [index, setIndex] = createSignal(0);
  const [text, setText] = createSignal('');
  const [usage, setUsage] = createSignal<TokenUsage>();
  let frame = 0, raw = '', protocol = false, recorded = false;

  function change(next: ReplyPhase) {
    if (phase() === 'stopping' || (phase() === next && activity().at(-1)?.index === index())) return;
    batch(() => {
      setPhase(next);
      setActivity(items => [...items.slice(-31), {index:index(), phase:next, at:performance.now()}]);
    });
  }

  // Several tokens can arrive in one paint. Parse Markdown at most once per
  // animation frame. Flush synchronously on a step boundary or interruption.
  function flush() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    const visible = protocol && !recorded ? previewReply(raw) : raw;
    batch(() => {
      setText(visible);
      if (!recorded && protocol && visible !== raw) change('preparingTool');
      else if (!recorded && visible.trim() && (phase() === 'thinking' || phase() === 'retrying')) change('answering');
    });
  }

  function reset(info?: Submission) {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    raw = '';
    recorded = protocol = false;
    batch(() => {
      setSubmission(info);
      setText('');
      setUsage(undefined);
      setPrevious([]);
      setIndex(0);
      setPhase('thinking');
      setActivity(info ? [{phase:'thinking', index:0, at:info.started}] : []);
    });
  }
  onCleanup(reset);

  async function consume(body: ReadableStream<Uint8Array>, id: string): Promise<Completion> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let firstFrame = true;
    const invalid = () => new Error(err('provider_stream'));
    function receive(line: string): Completion | undefined {
      if (!line.trim()) return;
      let value;
      try { value = JSON.parse(line); } catch { throw invalid(); }
      if (!value || typeof value.event !== 'string' || !value.data || typeof value.data !== 'object') throw invalid();
      const {event, data} = value;
      const first = firstFrame;
      firstFrame = false;
      switch (event) {
        case 'step':
          if (!Number.isSafeInteger(data.index) || data.index <= index()) throw invalid();
          batch(() => {
            flush();
            if (text().trim()) setPrevious(items => [...items, {index:index(), text:text()}]);
            setText('');
            setUsage(undefined);
            setIndex(data.index);
            // Resuming starts with a step frame and skips the initial start
            // frame. There was no step 1 during this request.
            if (first) setActivity([]);
            change('thinking');
          });
          raw = '';
          recorded = false;
          protocol = data.protocol === true;
          break;
        case 'start':
          protocol = data.protocol === true;
          break;
        case 'activity':
          if (modelPhases.includes(data.phase) || toolPhases.includes(data.phase)) change(data.phase);
          break;
        case 'delta':
          if (typeof data.text !== 'string') throw invalid();
          raw += data.text;
          if (!frame) frame = requestAnimationFrame(flush);
          break;
        case 'checkpoint':
          if (typeof data.text === 'string') raw = data.text;
          recorded = true;
          flush();
          break;
        case 'usage':
          setUsage(data);
          break;
        case 'done':
          if (data.id !== id) throw invalid();
          flush();
          return data;
        case 'error':
          throw new Error(err(data.code || 'provider_stream',data.detail));
      }
    }
    try {
      for (;;) {
        const chunk = await reader.read();
        buffer += decoder.decode(chunk.value, {stream:!chunk.done});
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        if (chunk.done) lines.push(buffer);
        for (const line of lines) {
          const done = receive(line);
          if (done) return done;
        }
        if (chunk.done) throw invalid();
      }
    } finally {
      if (frame) flush();
      void reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }

  return {submission, previous, activity, phase, index, text, usage, reset, consume,
    stopping: () => change('stopping'), recorded: () => recorded};
}
