import type { Json } from './provider-response.js';
import type { Input, Result } from './providers.js';
import { Problem } from '../shared/contracts.js';

type State = { chat?:string; anthropic?:Json[]; responses?:[number,Json][] };
const values=new WeakMap<Input|Result,{data:State; cost:number}>();
const limit=500_000;

// Transport-only state is bound to the exact result and then to the matching
// in-memory assistant turn. It cannot be spread or serialized into a session,
// an adapter, a context summary, an event or a future user request.
export function carryResult(result:Result, assistant:Input) {
  const state=values.get(result);
  const calls=assistant.toolResults;
  if (state && calls && result.calls?.length===calls.length &&
      calls.every((call,i)=>call.id===result.calls![i].id && call.name===result.calls![i].name)) values.set(assistant,state);
}
export function continuation(input:Input) { return values.get(input)?.data; }
export function continuationCost(input:Input) { return values.get(input)?.cost??0; }

function bind(result:Result,data:State,extra:unknown) {
  const bytes=Buffer.byteLength(JSON.stringify(extra));
  if (bytes>limit) throw new Problem(502,'response_large');
  values.set(result,{data,cost:Math.ceil(bytes/3)});
}

// Reconstruct only recognized protocol fields. In particular, a block from
// the wire can never add a tool request or replace its validated arguments.
function claudeBlock(block:Json):Json|undefined {
  switch(block?.type) {
    case 'thinking': return {type:block.type,thinking:block.thinking??'',signature:block.signature??''};
    case 'redacted_thinking': return {type:block.type,data:block.data};
    case 'text': return {type:block.type,text:block.text??''};
    case 'tool_use': return {type:block.type,id:block.id};
  }
}

export class ToolContinuation {
  private chat='';
  private blocks=new Map<number,Json>();
  private finished=new Set<number>();
  private reasoning=new Map<number,Json>();
  private bytes=0;

  private count(value:unknown) {
    this.bytes+=typeof value==='string'?Buffer.byteLength(value):Buffer.byteLength(JSON.stringify(value));
    if (this.bytes>limit) throw new Problem(502,'response_large');
  }
  chatDelta(value:unknown, snapshot=false) {
    if (typeof value!=='string' || !value) return;
    if (snapshot) {
      if (!value.startsWith(this.chat)) throw new Problem(502,'provider_format');
      this.chat=value;
      this.bytes=Buffer.byteLength(value);
      if (this.bytes>limit) throw new Problem(502,'response_large');
    } else {
      this.count(value);
      this.chat+=value;
    }
  }
  anthropic(event:Json) {
    const i=event.index;
    if (!Number.isSafeInteger(i) || i<0) return;
    if (event.type==='content_block_start') {
      const block=claudeBlock(event.content_block);
      if (!block) return;
      if (this.blocks.size>=256) throw new Problem(502,'response_large');
      this.count(block);
      this.blocks.set(i,block);
    } else if (event.type==='content_block_stop' && this.blocks.has(i)) this.finished.add(i);
    else if (event.type==='content_block_delta') {
      const block=this.blocks.get(i), delta=event.delta;
      const field=block?.type==='text' && delta?.type==='text_delta' ? 'text'
        : block?.type==='thinking' && delta?.type==='thinking_delta' ? 'thinking'
        : block?.type==='thinking' && delta?.type==='signature_delta' ? 'signature' : undefined;
      if (field && block && typeof delta[field]==='string') {
        this.count(delta[field]);
        block[field]+=delta[field];
      }
    }
  }
  responseItem(index:number,item:Json) {
    if (!Number.isSafeInteger(index) || index<0 || item?.type!=='reasoning' ||
        typeof item.encrypted_content!=='string' || !item.encrypted_content) return;
    const summary=Array.isArray(item.summary)?item.summary.flatMap((s:Json)=>
      s?.type==='summary_text' && typeof s.text==='string' ? [{type:s.type,text:s.text}]:[]):[];
    const part={type:'reasoning',...(typeof item.id==='string'?{id:item.id}:{}),encrypted_content:item.encrypted_content,summary};
    if (this.reasoning.size>=128) throw new Problem(502,'response_large');
    if (this.reasoning.get(index)?.encrypted_content!==part.encrypted_content) this.count(part);
    this.reasoning.set(index,part);
  }
  finish(result:Result, content?:Json[]) {
    if (!result.calls?.length) return result;
    if (this.chat) bind(result,{chat:this.chat},this.chat);
    else if (this.reasoning.size) {
      const responses=[...this.reasoning].sort(([a],[b])=>a-b);
      bind(result,{responses},responses);
    } else {
      const blocks=content?.map(claudeBlock).filter((b):b is Json=>Boolean(b)) ??
        [...this.blocks].filter(([i])=>this.finished.has(i)).sort(([a],[b])=>a-b).map(([,item])=>item);
      const signed=blocks.filter(b=>b.type==='thinking'||b.type==='redacted_thinking');
      const ids=blocks.filter(b=>b.type==='tool_use').map(b=>b.id);
      if (signed.length && signed.every(b=>b.type==='thinking' ? typeof b.thinking==='string' && typeof b.signature==='string' && b.signature :
          typeof b.data==='string' && b.data) && ids.length===result.calls.length && result.calls.every((c,i)=>c.id===ids[i])) {
        bind(result,{anthropic:blocks},signed);
      }
    }
    return result;
  }
}
