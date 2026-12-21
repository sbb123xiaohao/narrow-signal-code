import { Problem } from '../shared/contracts.js';

export type Json = Record<string, any>;
export const streamDone = Symbol('stream done');
const maxFrame = 4_000_000;

export function decodeObject(raw: string): Json {
  let value: unknown;
  try { value = JSON.parse(raw); }
  catch { throw new Problem(502, 'provider_format'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Problem(502, 'provider_format');
  return value as Json;
}

export async function responseJson(response: Response, signal: AbortSignal) {
  const body = await response.text().catch(() => {
    signal.throwIfAborted();
    throw new Problem(502, 'provider_stream');
  });
  signal.throwIfAborted();
  return decodeObject(body);
}

type GenerationFrame = {kind:'json'; value:Json} | {kind:'sse'; value:Json | typeof streamDone};

// Electron and some gateways omit or mislabel Content-Type. Inspect the body
// on the same reader so even a split first event can stream without replay.
export async function* generationFrames(response: Response, signal: AbortSignal): AsyncGenerator<GenerationFrame> {
  if (!response.body) throw new Problem(502, 'provider_format');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const lines = /^application\/(?:x-)?(?:ndjson|jsonl)\b/i.test(response.headers.get('content-type')??'');
  let format: 'json' | 'sse' | 'lines' | undefined;
  let probed=false;
  let pending = '', event = '', data = '', afterCR = false;
  function consume(line: string) {
    if (format==='lines') {
      const raw=line.trim();
      if (raw.length>maxFrame) throw new Problem(502,'provider_format');
      if (raw) return raw==='[DONE]' ? streamDone : decodeObject(raw);
      return;
    }
    if (line) {
      if (!format) {
        if (!/^(?:event|data|id|retry)?(:|$)/.test(line)) throw new Problem(502, 'provider_format');
        format = 'sse';
      }
      if (line.startsWith('event:')) event = line.slice(6).trim();
      if (line.startsWith('data:')) {
        const next=line.slice(5).trimStart();
        // Some gateways send successive complete data lines without the
        // empty line. Preserve genuine multi-line JSON until it is complete.
        if (data.endsWith('}') && (next.startsWith('{') || next==='[DONE]')) {
          let previous:Json|undefined;
          try { previous=decodeObject(data); } catch { /* nested JSON */ }
          if (previous) {
            if (event && !previous.type) previous.type=event;
            event='';
            data=next;
            if (data.length>maxFrame) throw new Problem(502,'provider_format');
            return previous;
          }
        }
        data += (data ? '\n' : '') + next;
        if (data.length > maxFrame) throw new Problem(502, 'provider_format');
      }
      return;
    }
    const raw = data.trim(), name = event;
    data = event = '';
    if (!raw || name === 'ping' || raw === '[PING]') return;
    if (raw === '[DONE]') return streamDone;
    const item = decodeObject(raw);
    if (name && !item.type) item.type = name;
    return item;
  }
  try {
    while (true) {
      signal.throwIfAborted();
      const frame = await reader.read().catch(() => {
        signal.throwIfAborted();
        throw new Problem(502, 'provider_stream');
      });
      signal.throwIfAborted();
      let chunk = decoder.decode(frame.value, {stream: !frame.done});
      if (!format && !pending) {
        chunk = chunk.trimStart();
        if (chunk.startsWith('{')) format = lines ? 'lines' : 'json';
      }
      if (format === 'json') {
        pending += chunk;
        // Recognize a complete stream event on the first non-empty line.
        // Ordinary single responses and pretty-printed JSON stay buffered.
        if (!probed && /[\r\n]/.test(chunk)) {
          probed=true;
          const line=pending.slice(0,pending.search(/[\r\n]/)).trimEnd();
          if (line.endsWith('}') && line.length<=maxFrame) {
            let first:Json|undefined;
            try { first=decodeObject(line); } catch { /* still part of a JSON document */ }
            if (first?.choices?.[0]?.delta || (typeof first?.type==='string' && /^(?:response\.|(?:message_start|content_block_start|ping)$)/.test(first.type))) {
              format='lines';
              chunk=pending;
              pending='';
            }
          }
        }
        if (format==='json') {
          if (pending.length > maxFrame) throw new Problem(502, 'provider_format');
          if (!frame.done) continue;
          yield {kind:'json', value:decodeObject(pending)};
          return;
        }
      }
      // Each SSE dispatch ends at a blank line. A CRLF pair may span two reads.
      let start = 0;
      for (let index = 0; index < chunk.length; index++) {
        const char = chunk[index];
        const pair = afterCR && char === '\n';
        afterCR = char === '\r';
        if (char !== '\r' && char !== '\n') continue;
        if (!pair) {
          const item = consume(pending + chunk.slice(start, index));
          if (item) yield {kind:'sse', value:item};
          pending = '';
        }
        start = index + 1;
      }
      pending += chunk.slice(start);
      if (pending.length > maxFrame) throw new Problem(502, 'provider_format');
      if (frame.done) {
        if (pending) {
          const last=consume(pending);
          if (last) yield {kind:'sse',value:last};
        }
        if (!format) throw new Problem(502, 'provider_format');
        const item = consume('');
        if (item) yield {kind:'sse', value:item};
        return;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
