import { createHash } from 'node:crypto';
import { callsPerReplyLimit, Problem } from '../shared/contracts.js';
import { isFileProposal } from './patches.js';
import { workspaceToolSource } from '../shared/plugins.js';
import type { describeTools } from './plugins.js';
import { decodeObject, type Json } from './provider-response.js';

export interface NativeTool {
  plugin: string; tool: string; name: string; description: string; parameters: object; workspace?:string;
}
export interface NativeCall {
  id: string; name: string; plugin: string; tool: string; args: Json;
}
export interface NativeResult extends NativeCall { result: {id:string; status: string} }

// The provider already pairs a native result by call ID. Local UUIDs for
// project reads and edit review vary even when every file is identical.
// Commands need theirs for log pagination. Keep third-party contracts and
// the original in-memory receipts intact, including IDs inside result data.
export function wireResult(call:NativeResult) {
  const {result}=call;
  if (!isFileProposal(call) && (call.plugin!==workspaceToolSource || 'toolExecutor' in result)) return result;
  const {id,...data}=result;
  return data;
}

export function nativeTools(tools: ReturnType<typeof describeTools>): NativeTool[] {
  return tools.map(item => {
    const {plugin,tool,description}=item;
    const parameters='parameters' in item ? item.parameters : {};
    const inputSchema='inputSchema' in item ? item.inputSchema : undefined;
    const suffix = createHash('sha256').update(JSON.stringify([plugin,tool])).digest('hex').slice(0,12);
    const name = tool.replace(/[^a-zA-Z0-9_-]/g,'_').slice(0,51) + '_' + suffix;
    const entries = Object.entries(parameters);
    return {plugin,tool,name,description,workspace:item.workspace,parameters:inputSchema ?? {
      type:'object', additionalProperties:false,
      properties:Object.fromEntries(entries.map(([key,{type,description}])=>[key,{type,description}])),
      required:entries.filter(([,param])=>param.required).map(([key])=>key),
    }};
  });
}

export function wireTools(tools:NativeTool[],protocol:'chat'|'anthropic'|'responses') {
  return tools.map(({name,description,parameters})=>{
    if (protocol==='anthropic') return {name,description,input_schema:parameters};
    if (protocol==='responses') return {type:'function',name,description,parameters,strict:false};
    return {type:'function',function:{name,description,parameters}};
  });
}

// Measure the wire representation, excluding internal routing metadata.
// Keep every tool and validation rule together. Only the host's workspace
// argument descriptions duplicate the project exploration instructions.
export function fitNativeTools(tools:NativeTool[],protocol:Parameters<typeof wireTools>[1],limit:number) {
  if (tools.length && tools.length<=128) {
    const full=JSON.stringify(wireTools(tools,protocol));
    if (Buffer.byteLength(full)<=limit) return {native:tools,wireSchemas:full};
    if (tools.some(tool=>tool.plugin===workspaceToolSource)) {
      const compact=tools.map(tool=>{
        if (tool.plugin!==workspaceToolSource || !tool.workspace) return tool;
        const params=tool.parameters as {properties:Record<string,{type:string;description?:string}>};
        const properties=Object.fromEntries(Object.entries(params.properties).map(([key,{description,...rules}])=>[key,rules]));
        return {...tool,parameters:{...params,properties}};
      });
      const wireSchemas=JSON.stringify(wireTools(compact,protocol));
      if (Buffer.byteLength(wireSchemas)<=limit) return {native:compact,wireSchemas};
      const brief=compact.map(tool=>tool.plugin===workspaceToolSource && tool.workspace
        ? {...tool,description:'Project '+tool.workspace.replaceAll('-',' ')} : tool);
      const minimal=JSON.stringify(wireTools(brief,protocol));
      if (Buffer.byteLength(minimal)<=limit) return {native:brief,wireSchemas:minimal};
    }
  }
  return {native:[],wireSchemas:''};
}

function invalid(): never { throw new Problem(502,'provider_format'); }

// Only a terminal provider event can release the assembled calls to the host.
// Keep transport fragments out of the session log and the approval queue.
export class CallBuffer {
  private slots = new Map<number, {id:string; name:string; json:string; closed:boolean}>();
  private definitions: NativeTool[];
  private onStart:()=>void;
  constructor(definitions: NativeTool[],onStart:()=>void) {
    this.definitions=definitions;
    this.onStart=onStart;
  }
  private slot(index: number) {
    if (!Number.isSafeInteger(index) || index < 0) invalid();
    let item = this.slots.get(index);
    if (!item) {
      this.onStart();
      if (this.slots.size >= callsPerReplyLimit) invalid();
      item = {id:'', name:'', json:'', closed:false};
      this.slots.set(index,item);
    }
    return item;
  }
  private append(index:number, id = '', name = '', json = '') {
    const item = this.slot(index);
    if (item.closed || [id,name,json].some(field=>typeof field!=='string')) invalid();
    item.id += id;
    item.name += name;
    item.json += json;
    if (item.id.length>256 || item.name.length>64 || item.json.length>49152) invalid();
  }
  chat(calls: Json[], stream = false) {
    if (!Array.isArray(calls)) invalid();
    if (!stream && calls.length && calls.length<this.slots.size) invalid();
    const seen=new Set<number>();
    calls.forEach((call,i)=>{
      if (!call || (call.type && call.type!=='function')) invalid();
      const raw=call.function?.arguments;
      if (!stream) {
        const json=raw && typeof raw==='object' && !Array.isArray(raw) ? JSON.stringify(raw) : raw;
        this.confirm(i,json,{name:call.function?.name,call_id:call.id});
        return;
      }
      // A missing index can identify a single call, never a parallel batch.
      const index=call.index ?? (calls.length===1 && this.slots.size<=1 ? this.slots.keys().next().value??0 : invalid());
      if (seen.has(index)) invalid();
      seen.add(index);
      const item=this.slot(index);
      const id=call.id??'', name=call.function?.name??'';
      if (id && item.id && id!==item.id) invalid();
      if (typeof name!=='string') invalid();
      // Several local servers stream one parsed argument object. It must
      // agree with earlier fragments and cannot be extended afterwards.
      if (raw!==null && typeof raw==='object') {
        if (Array.isArray(raw)) invalid();
        this.confirm(index,JSON.stringify(raw),{name:name||item.name,call_id:id||item.id});
        return;
      }
      // Several compatible servers repeat the full function identity on
      // every delta. Still accept a function name split across frames.
      const suffix=name.startsWith(item.name) ? name.slice(item.name.length) : name;
      this.append(index,item.id?'':id,suffix,raw??'');
    });
  }
  complete(id:string, name:string, args:unknown, index=this.slots.size) {
    this.append(index,id,name,JSON.stringify(args));
    this.slot(index).closed = true;
  }
  anthropic(event:Json) {
    const i = event.index;
    if (event.type==='content_block_start' && event.content_block?.type==='tool_use') {
      const {id,name,input} = event.content_block;
      if (this.slots.has(i)) invalid();
      this.append(i,id,name,input && Object.keys(input).length ? JSON.stringify(input) : '');
    } else if (event.type==='content_block_delta' && event.delta?.type==='input_json_delta') {
      if (!this.slots.has(i)) invalid();
      this.append(i,'','',event.delta.partial_json);
    } else if (event.type==='content_block_stop' && this.slots.has(i)) {
      const item=this.slot(i);
      item.json ||= '{}';
      item.closed=true;
    }
  }
  responses(event:Json) {
    const i=event.output_index;
    if (event.type==='response.output_item.added' && event.item?.type==='function_call') {
      this.append(i,event.item.call_id,event.item.name,event.item.arguments);
    } else if (event.type==='response.function_call_arguments.delta') this.append(i,'','',event.delta);
    else if (event.type==='response.function_call_arguments.done') this.confirm(i,event.arguments);
    else if (event.type==='response.output_item.done' && event.item?.type==='function_call') this.confirm(i,event.item.arguments,event.item);
  }
  private confirm(index:number, json:string, call?:Json) {
    const item=this.slot(index);
    if (typeof json!=='string' || !json.startsWith(item.json) || json.length>49152 || (item.closed && json!==item.json)) invalid();
    item.json=json;
    if (call) {
      if ((call.status && call.status!=='completed') || (item.id && call.call_id!==item.id) || (item.name && call.name!==item.name)) invalid();
      item.id=call.call_id;
      item.name=call.name;
    }
    item.closed=true;
  }
  finish(protocol:'chat'|'anthropic'|'responses'|'adapter', end?:unknown, output?:Json[]): NativeCall[] {
    if (protocol==='responses' && this.slots.size && output!==undefined && !Array.isArray(output)) invalid();
    if (protocol==='responses' && Array.isArray(output)) {
      // Gateways may omit the final output list entirely. If supplied, it
      // must still contain every streamed call at its original position.
      for (const index of this.slots.keys()) if (output[index]?.type!=='function_call') invalid();
      output.forEach((call,i)=>{ if (call?.type==='function_call') this.confirm(i,call.arguments,call); });
    }
    if (this.slots.size && protocol==='chat' && end!=='tool_calls') invalid();
    if (this.slots.size && protocol==='anthropic' && end!=='tool_use') invalid();
    if (!this.slots.size && (end==='tool_use' || end==='tool_calls')) invalid();
    const ids = new Set<string>();
    return [...this.slots].sort(([a],[b])=>a-b).map(([,item])=>{
      const {id,name,json,closed} = item;
      const tool = this.definitions.find(def=>def.name===name);
      if (!tool || (protocol!=='chat' && !closed) || typeof id!=='string' || !/^[!-~]{1,256}$/.test(id) || ids.has(id)) invalid();
      ids.add(id);
      const args=decodeObject(json);
      if (Buffer.byteLength(JSON.stringify(args))>12288) invalid();
      return {id,name,plugin:tool.plugin,tool:tool.tool,args};
    });
  }
}
