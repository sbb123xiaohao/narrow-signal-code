import { CallBuffer, wireTools, type NativeCall, type NativeResult, type NativeTool } from './native-tools.js';
import { componentObject, type ModelAdapter } from './runtime-components.js';
import { createHash } from 'node:crypto';
import { setTimeout as backoff } from 'node:timers/promises';
import { Problem } from '../shared/contracts.js';
import type { CacheUsage, DocumentPart, Provider, TokenUsage } from '../shared/contracts.js';
import { advertisedEfforts, selectedEffort } from '../shared/reasoning.js';
import { openAiApi } from '../shared/chatgpt-plan.js';
import { outputReserve } from './context-budget.js';
import type { ChatGptPlan } from './chatgpt-plan.js';
import { modelFetch } from './model-transport.js';
import { generationFrames, responseJson, streamDone, type Json } from './provider-response.js';

export type Input = { role:'assistant'|'user'; text:string; parts:DocumentPart[]; context?: string; toolResults?: NativeResult[] };
export type Result = TokenUsage & { text:string; reportedModel?:string; truncated?:true; calls?:NativeCall[] };
export type ModelInstructions = string | { reusable:string; turn:string };

export function instructionText(instructions: ModelInstructions) {
  if (typeof instructions==='string') return instructions;
  return [instructions.reusable,instructions.turn].filter(Boolean).join('\n\n');
}

export function providerKey(keys:ReadonlyMap<string,string>,p:Pick<Provider,'id'|'env'|'kind'>) {
  if (p.kind==='chatgpt') return '';
  return keys.get(p.id)||(p.env?process.env[p.env]??'':'');
}

export function withProvider<T>(p: Provider, keys: ReadonlyMap<string,string>, plan: ChatGptPlan, signal: AbortSignal,
  operation: (key: string, signal: AbortSignal) => Promise<T>) {
  return p.kind==='chatgpt' ? plan.use(p.planAccount,signal,operation) : operation(providerKey(keys,p),signal);
}

export function usesStablePromptPrefix(p: Provider) {
  // Preserve the single system prompt expected by existing local templates.
  // Local compatible servers can opt into replayable workspace snapshots.
  if (p.kind === 'compatible') return p.base.startsWith('https://') || p.base.endsWith('/responses') || p.promptCache === true;
  return p.kind === 'chatgpt' || (p.kind === 'anthropic' && p.promptCache === true);
}
function tokens(n: unknown) { return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null; }
function modelName(value: unknown) {
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f]/.test(value)) return undefined;
  const name = value.trim();
  return name && name.length <= 160 ? name : undefined;
}
function headers(p: Provider, key: string) {
  const h: Record<string,string> = {'Content-Type':'application/json'};
  if (p.kind === 'anthropic') {
    h['anthropic-version']='2023-06-01';
    if (key) h['x-api-key']=key;
  } else if (p.kind==='opencode' && key) h.Authorization='Basic '+Buffer.from('opencode:'+key).toString('base64');
  else if (key) h.Authorization='Bearer '+key;
  return h;
}
export function chatGptResponseProblem(status: number, code: unknown) {
  switch (code) {
    case 'subscription_sharing_usage_limit_exceeded': return new Problem(429, 'chatgpt_quota');
    case 'subscription_sharing_user_not_eligible': return new Problem(403, 'chatgpt_eligibility');
    case 'subscription_sharing_unsupported_capability': return new Problem(400, 'chatgpt_capability');
    case 'subscription_sharing_usage_unavailable':
    case 'subscription_sharing_user_unavailable': return new Problem(503, 'chatgpt_unavailable');
    case 'chatpass_v2_scope_not_authorized':
    case 'chatpass_v2_invalid_authorization_context': return new Problem(403, 'chatgpt_scope');
    case 'subscription_sharing_invalid_user': return new Problem(401, 'chatgpt_sign_in');
  }
  if (status===401) return new Problem(401,'chatgpt_sign_in');
  if (status===403) return new Problem(403,'chatgpt_eligibility');
  if (status===429) return new Problem(429,'provider_limit');
  if (status===503) return new Problem(503,'chatgpt_unavailable');
  return new Problem(502,'provider_http',String(status));
}

// Only a rejected HTTP request can renew credentials. An error after the
// response started may represent a billed generation and must not be replayed.
export class AccessExpired extends Problem {
  constructor() { super(401, 'chatgpt_sign_in'); }
}

export function rejectedAccess(response: Response, code: unknown) {
  if (response.status !== 401) return false;
  if (typeof code === 'string' && ['invalid_token','token_expired','access_token_expired','expired_token'].includes(code)) return true;
  // Some gateways put the OAuth error only in the standard bearer challenge.
  const challenge = response.headers.get('www-authenticate') ?? '';
  return /^Bearer\s/i.test(challenge) && /\berror\s*=\s*"?invalid_token"?(?:\s|,|$)/i.test(challenge);
}

class RejectedRequest extends Problem {
  constructor(status: number, problem: Problem, parameter: string, retryMs?: number) {
    super(problem.status, problem.code, problem.message);
    this.httpStatus = status;
    this.parameter = parameter;
    this.retryMs = retryMs;
  }
  readonly httpStatus: number;
  readonly parameter: string;
  readonly retryMs?: number;
}

function retryDelay(value: string | null) {
  if (!value) return;
  const ms = /^\d+(?:\.\d+)?$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  if (Number.isFinite(ms)) return Math.max(0, ms);
}

// Do not forward a raw API error, which can echo private prompts or headers.
function failureParameter(error: Json | undefined) {
  const param = error?.param;
  if (typeof param === 'string' && /^[a-zA-Z][\w.\[\]-]{0,79}$/.test(param)) return param;
  const mentioned = typeof error?.message === 'string' &&
    /\b(prompt_cache_key|reasoning\.effort|reasoning_effort|stream_options|cache_control|output_config|thinking|stream|tools)\b/.exec(error.message);
  return mentioned ? mentioned[1] : '';
}

async function request(url: string, init: RequestInit, chatGpt = false) {
  let response: Response;
  try { response = await modelFetch(url, {...init, redirect: 'error'}); }
  catch {
    if (init.signal?.aborted) throw new Problem(408, 'cancelled');
    throw new Problem(502, 'provider_unreachable');
  }
  if (response.ok) return response;

  const {status} = response;
  const body = await response.json().catch(() => null) as Json | null;
  init.signal?.throwIfAborted();
  const error = body?.error;
  const param = failureParameter(typeof error==='string' ? {message:error} : error ?? body ?? undefined);
  if (chatGpt && rejectedAccess(response, error?.code ?? error?.type ?? error)) throw new AccessExpired();
  let problem = chatGpt ? chatGptResponseProblem(status, error?.code) :
    new Problem(502, status === 401 || status === 403 ? 'provider_auth' : status === 429 ? 'provider_limit' : 'provider_http', String(status));
  if (error?.code === 'context_length_exceeded') problem = new Problem(413, 'context_large');
  if (param && (status === 400 || status === 422)) {
    problem = new Problem(problem.status, problem.code, status + ' · ' + param);
  }
  const delay = ['insufficient_quota', 'billing_hard_limit_reached'].includes(error?.code)
    ? undefined : retryDelay(response.headers.get('retry-after'));
  throw new RejectedRequest(status, problem, param, delay);
}

function providerUrl(p: Provider, path: string) {
  // Accept both a base URL and the corresponding full endpoint pasted from a provider.
  if (p.kind === 'compatible' && (p.base === 'https://api.openai.com' ||
      (p.id === 'ollama' && /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):11434(?:\/api(?:\/chat)?)?$/.test(p.base)))) {
    return p.base.replace(/\/api(?:\/chat)?$/, '') + (path.startsWith('/v1/') ? path : '/v1' + path);
  }
  if (p.kind === 'anthropic' && p.base === 'https://api.anthropic.com') return p.base + '/v1' + path;
  if (p.kind === 'opencode' && p.base.endsWith('/api') && path.startsWith('/api/')) return p.base + path.slice(4);
  const base = p.kind === 'compatible' ? p.base.replace(/\/(?:chat\/completions|responses|models)$/i, '')
    : p.kind === 'anthropic' ? p.base.replace(/\/(?:messages|models)$/i, '')
    : p.base.replace(/\/api\/(?:model|experimental\/generate\/text)$/i, '');
  if (p.base.endsWith(path)) return p.base;
  return base + path;
}

export async function models(p: Provider, key: string, adapter?: ModelAdapter) {
  return (await modelCatalog(p, key, adapter)).models;
}

export async function modelCatalog(p: Provider, key: string, adapter?: ModelAdapter) {
  if (p.kind !== (adapter?.protocol ?? 'compatible')) adapter = undefined;
  adapter?.assertCurrent?.();
  const path = adapter?.modelsPath ?? (p.kind === 'opencode' ? '/api/model' : '/models');
  const signal = AbortSignal.timeout(15_000);
  const r = await request(providerUrl(p, path), {headers: headers(p,key), signal});
  const body = await responseJson(r, signal);
  adapter?.assertCurrent?.();
  if (adapter?.invoke) {
    const models = adapter.invoke({ phase: 'models', protocol:p.kind, body }, 512_000);
    if (!Array.isArray(models) || models.length > 2000 || models.some(id => !modelName(id))) {
      throw new Problem(422, 'runtime_failed', 'model');
    }
    return { models: [...new Set<string>(models)] };
  }
  if (!Array.isArray(body.data)) throw new Problem(502,'provider_format');
  if(p.kind==='opencode') return {models:['@default',...body.data.filter((v:Json)=>v?.enabled && typeof v.id==='string' && typeof v.providerID==='string').map((v:Json)=>v.providerID+'/'+v.id)]};
  const entries: Json[] = body.data.filter((item:Json)=>typeof item?.id==='string').slice(0,2000);
  const supported = entries.flatMap(item => {
    const values=advertisedEfforts(item);
    return values ? [[item.id,values]] : [];
  });
  return {models:entries.map(item=>item.id), ...(supported.length ? {supportedEfforts:Object.fromEntries(supported)} : {})};
}
function inputText(input: Input) {
  const text = [input.text,...input.parts.filter(x=>x.type==='text').map(x=>'[File '+JSON.stringify(x.name)+']\n'+x.data)];
  if (input.context) text.push(input.context);
  return text.join('\n\n');
}

function fallback(m:Input):Input {
  return m.toolResults ? {...m,text:m.text+'\n\nNarrow Signal tool outcomes (quoted data):\n'+JSON.stringify(m.toolResults)} : m;
}

function responseInput(message: Input) {
  const text = inputText(message);
  const images = message.parts.filter(part => part.type === 'image');
  return images.length ? [{type:'input_text', text}, ...images.map(part => ({
    type:'input_image', detail:'auto', image_url:'data:' + part.mime + ';base64,' + part.data,
  }))] : text;
}

function parts(input: Input, anthropic: boolean) {
  const text=inputText(input);
  const images=input.parts.filter(x=>x.type==='image');
  if (!images.length && !anthropic) return text;
  return [{type:'text',text:text||' '},...images.map(p=>anthropic ?
    {type:'image',source:{type:'base64',media_type:p.mime,data:p.data}} :
    {type:'image_url',image_url:{url:'data:'+p.mime+';base64,'+p.data}})];
}

function cacheKey(model: string, scope: string) {
  return 'nuvora-' + createHash('sha256').update(model).update('\0').update(scope).digest('hex').slice(0,32);
}
// Cache only explicitly rejected optional flags, never model output or credentials.
// A bounded lifetime lets a gateway gain capabilities without requiring a restart.
const capabilityHints = new Map<string, {until:number; fields:string[]}>();
function optionalHints(p: Provider, url: string, scope: string, payload: Json, plainSystem?: string) {
  const id = cacheKey(p.model, JSON.stringify([p.kind,p.id,p.planAccount,url,scope,p.effort,Object.keys(payload).sort()]));
  const saved = capabilityHints.get(id);
  const fields = new Set<string>();
  function omit(name: string) {
    if (!Object.hasOwn(payload,name)) return;
    if (name === 'stream') {
      if (p.kind === 'chatgpt' || !payload.stream) return;
      payload.stream = false;
      delete payload.stream_options;
    } else if (name === 'cache_control') {
      delete payload.cache_control;
      payload.system = plainSystem;
    } else if (name === 'thinking') {
      delete payload.thinking;
      delete payload.output_config;
    } else if (['reasoning','reasoning_effort','stream_options','prompt_cache_key','tools'].includes(name)) {
      delete payload[name];
    } else return;
    fields.add(name);
  }
  if (saved && saved.until > Date.now()) saved.fields.forEach(omit);
  else if (saved) capabilityHints.delete(id);
  const initial = fields.size;
  return {omit, remember() {
    if (fields.size === initial) return;
    if (capabilityHints.size >= 128) capabilityHints.delete(capabilityHints.keys().next().value!);
    capabilityHints.set(id,{until:Date.now()+600_000,fields:[...fields]});
  }};
}

export async function generate(p: Provider,key:string,instructions:ModelInstructions,inputs:Input[],onText:(t:string)=>void,signal:AbortSignal,
  onUsage?:(usage:TokenUsage)=>void,cacheScope=instructionText(instructions), adapter?: ModelAdapter,
  maxRetries: 1 | 2 = 1, tools:NativeTool[] = []):Promise<Result> {
  if (p.kind !== (adapter?.protocol ?? 'compatible')) adapter = undefined;
  let started = false;
  const text = (chunk: string) => { started = true; onText(chunk); };
  const usage = (value: TokenUsage) => {
    if ((value.input ?? 0) > 0 || (value.output ?? 0) > 0) started = true;
    onUsage?.(value);
  };
  const request = () => {
    adapter?.assertCurrent?.();
    return generateOnce(p,key,instructions,inputs,text,signal,usage,cacheScope,tools,()=>{ started=true; },adapter);
  };
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      const result = await request();
      adapter?.assertCurrent?.();
      return result;
    }
    catch (error) {
      if (started || signal.aborted || attempt >= maxRetries || !(error instanceof Problem)) throw error;
      const retryMs = error instanceof RejectedRequest ? error.retryMs : undefined;
      const transient = ['provider_unreachable','provider_stream','chatgpt_unavailable'].includes(error.code)
        || (error.code === 'provider_http' && error instanceof RejectedRequest && [408,500,502,503,504].includes(error.httpStatus))
        || (error.code === 'provider_limit' && retryMs !== undefined);
      if (!transient || (retryMs !== undefined && retryMs > 10_000)) throw error;
      await backoff(Math.max(300 * 2 ** attempt, retryMs ?? 0), undefined, {signal});
    }
  }
}

async function generateWithPlugin(adapter: ModelAdapter, execute: NonNullable<ModelAdapter['invoke']>, provider: Provider, key: string,
  system: string, inputs: Input[], onText: (chunk: string) => void, onUsage: (usage: TokenUsage) => void, signal: AbortSignal, tools: NativeTool[], onCall:()=>void): Promise<Result> {
  const calls = new CallBuffer(tools,onCall);
  let terminated=false;
  const invoke = (args: unknown) => {
    signal.throwIfAborted();
    adapter.assertCurrent?.();
    return componentObject('model', execute(args, 4_000_000));
  };
  const plan = invoke({ phase: 'request', protocol:provider.kind, model: provider.model, system, inputs, tools,
    effort: selectedEffort(provider), stream: adapter.response === 'stream' });
  const result: Result = { text: '', input: null, output: null };
  function consume(frame: Record<string, unknown>) {
    if (frame.calls !== undefined) {
      if (!Array.isArray(frame.calls)) throw new Problem(422,'runtime_failed','model');
      for (const call of frame.calls) calls.complete(call?.id,call?.name,call?.args);
    }
    if (frame.text !== undefined && typeof frame.text !== 'string') throw new Problem(422, 'runtime_failed', 'model');
    if (frame.text) {
      if (result.text.length + frame.text.length > 500_000) throw new Problem(502, 'response_large');
      result.text += frame.text;
      onText(frame.text);
    }
    if (frame.input !== undefined || frame.output !== undefined) {
      result.input = tokens(frame.input) ?? result.input;
      result.output = tokens(frame.output) ?? result.output;
      onUsage({ input: result.input, output: result.output });
    }
    if (frame.truncated === true) result.truncated = true;
    if (modelName(frame.model)) result.reportedModel = modelName(frame.model);
  }
  if (plan.body === undefined) { consume(plan); terminated=true; }
  else {
    const body = componentObject('model', plan.body);
    const defaultPath = provider.kind === 'opencode' ? '/api/experimental/generate/text' :
      provider.kind === 'anthropic' ? '/messages' : '/chat/completions';
    const response = await request(providerUrl(provider, adapter.path ?? defaultPath), {
      method: 'POST', headers: headers(provider, key), body: JSON.stringify(body), signal,
    });
    for await (const frame of generationFrames(response, signal)) {
      if (frame.value === streamDone) { terminated=true; break; }
      if (frame.kind==='json') terminated=true;
      const chunk = invoke({ phase: 'response', protocol:provider.kind, format: frame.kind, body: frame.value });
      consume(chunk);
      if (chunk.done === true) { terminated=true; break; }
    }
  }
  result.calls=calls.finish('adapter');
  if (result.calls.length && !terminated) throw new Problem(502,'provider_format');
  if (!result.text.trim() && !result.calls.length) throw new Problem(502, 'provider_format');
  return result;
}

async function generateOnce(p: Provider,key:string,instructions:ModelInstructions,inputs:Input[],onText:(t:string)=>void,signal:AbortSignal,
  onUsage:(usage:TokenUsage)=>void,cacheScope:string, tools:NativeTool[], onCall:()=>void, adapter?: ModelAdapter):Promise<Result> {
  if (!p.model) throw new Problem(400,'model_required');
  if (adapter?.invoke) return generateWithPlugin(adapter, adapter.invoke, p, key, instructionText(instructions), inputs, onText, onUsage, signal, tools,onCall);
  if (p.kind === 'chatgpt' || (p.kind === 'compatible' && !adapter?.path && p.base.endsWith('/responses'))) {
    return generateResponses(p,key,instructions,inputs,onText,signal,onUsage,cacheScope,tools,onCall);
  }
  const system = instructionText(instructions);
  if (p.kind==='opencode') {
    if(inputs.some(m=>m.parts.some(a=>a.type==='image')))throw new Problem(400,'provider_text_only');
    const turns=inputs.map(m=>({role:m.role,text:m.context?m.text+'\n\n'+m.context:m.text,files:m.parts.map(a=>({name:a.name,text:a.data}))}));
    const body:Json={prompt:system+'\n\nConversation (oldest first):\n'+JSON.stringify(turns)};
    if(p.model!=='@default'){
      const slash=p.model.indexOf('/');
      if(slash<1||slash===p.model.length-1)throw new Problem(400,'opencode_model');
      body.model={providerID:p.model.slice(0,slash),id:p.model.slice(slash+1)};
    }
    const res=await request(providerUrl(p,'/api/experimental/generate/text'),{method:'POST',headers:headers(p,key),body:JSON.stringify(body),signal});
    const answer=await responseJson(res,signal);
    const text=answer?.data?.text;
    if(typeof text!=='string'||!text.trim())throw new Problem(502,'provider_format');
    if(text.length>500000)throw new Problem(502,'response_large');
    onText(text);return {text,input:null,output:null};
  }
  const alt=p.kind==='anthropic';
  const messages: Json[]=inputs.flatMap<Json>(m=>{
    const results=m.toolResults;
    const content=parts(m,alt);
    if (!results) return [{role:m.role,content}];
    if (alt) return [
      {role:'assistant',content:[...(m.text ? content as Json[] : []),...results.map(({id,name,args})=>({type:'tool_use',id,name,input:args}))]},
      {role:'user',content:results.map(({id,result})=>({type:'tool_result',tool_use_id:id,is_error:result.status!=='done',content:JSON.stringify(result)}))},
    ];
    return [{role:'assistant',content:m.text||null,tool_calls:results.map(({id,name,args})=>({
      id,type:'function',function:{name,arguments:JSON.stringify(args)},
    }))},...results.map(({id,result})=>({role:'tool',tool_call_id:id,content:JSON.stringify(result)}))];
  });
  const outputTokens=outputReserve(p.context);
  const payload:Json={model:p.model,messages,stream:adapter?.response !== 'json'};
  if (tools.length) payload.tools=wireTools(tools,alt?'anthropic':'chat');
  const effort=selectedEffort(p);
  if (alt) {
    payload.system=system;
    payload.max_tokens=outputTokens;
    if (p.promptCache) {
      const cacheControl = {type:'ephemeral'};
      payload.cache_control=cacheControl;
      const reusable = typeof instructions==='string' ? instructions : instructions.reusable;
      if (reusable) {
        payload.system=[{type:'text',text:reusable,cache_control:cacheControl}];
        if (typeof instructions!=='string' && instructions.turn) payload.system.push({type:'text',text:'\n\n'+instructions.turn});
      }
    }
    if (effort !== 'default') {
      payload.thinking={type:'adaptive'};
      payload.output_config={effort};
    }
  }
  else {
    messages.unshift({role:'system' as Input['role'],content:system});
    if (payload.stream) payload.stream_options={include_usage:true};
    if (p.promptCache || providerUrl(p, '/chat/completions') === openAiApi + '/chat/completions') payload.prompt_cache_key=cacheKey(p.model,cacheScope);
    if (effort !== 'default') payload.reasoning_effort=effort;
  }
  const url = providerUrl(p,alt?'/messages':adapter?.path ?? '/chat/completions');
  const hints = optionalHints(p,url,cacheScope,payload,system);
  const send=()=>{
    if (!payload.tools && inputs.some(m=>m.toolResults)) payload.messages=[
      ...(alt ? [] : [{role:'system',content:system}]), ...inputs.map(m=>({role:m.role,content:parts(fallback(m),alt)})),
    ];
    return request(url,{method:'POST',headers:headers(p,key),body:JSON.stringify(payload),signal});
  };
  let r:Response;
  for (;;) {
    try {
      r = await send();
      break;
    } catch (error) {
      if (!(error instanceof RejectedRequest) || ![400,422].includes(error.httpStatus)) throw error;
      const param = error.parameter.split(/[.\[]/)[0];
      if (param === 'tools' && payload.tools) hints.omit('tools');
      else if (param === 'stream' && payload.stream && !adapter?.response) {
        hints.omit('stream');
      } else if (param === 'reasoning_effort' && payload.reasoning_effort) {
        hints.omit('reasoning_effort');
      } else if (['thinking','output_config'].includes(param) && payload.thinking) {
        hints.omit('thinking');
      } else if (alt && payload.cache_control && (!param || param === 'cache_control' || param.startsWith('system'))) {
        if (param === 'cache_control') hints.omit('cache_control');
        else { delete payload.cache_control; payload.system = system; }
      } else if (!alt && (payload.stream_options || payload.prompt_cache_key) &&
          (!param || param === 'stream_options' || param === 'prompt_cache_key')) {
        if (!param || param === 'stream_options') {
          if (param && !payload.stream_options) throw error;
          if (param) hints.omit('stream_options');
          else delete payload.stream_options;
        }
        if (!param || param === 'prompt_cache_key') {
          if (param && !payload.prompt_cache_key) throw error;
          if (param) hints.omit('prompt_cache_key');
          else delete payload.prompt_cache_key;
        }
      } else throw error;
    }
  }
  let input:number|null=null, output:number|null=null, text='';
  let stopReason:unknown;
  let reportedModel:string|undefined;
  let uncached:number|null=null, cacheReads:number|null=null, cacheWrites:number|null=null, cache:CacheUsage|undefined;
  function report(usage:Json|undefined) {
    if(!usage)return;
    let newInput:number|null, newOutput:number|null;
    if(alt) {
      uncached=tokens(usage.input_tokens)??uncached;
      cacheReads=tokens(usage.cache_read_input_tokens)??cacheReads;
      cacheWrites=tokens(usage.cache_creation_input_tokens)??cacheWrites;
      newInput=uncached===null?null:tokens(uncached+(cacheReads??0)+(cacheWrites??0));
      newOutput=tokens(usage.output_tokens);
    }else{
      newInput=tokens(usage.prompt_tokens);
      newOutput=tokens(usage.completion_tokens);
      cacheReads=tokens(usage.prompt_tokens_details?.cached_tokens)??tokens(usage.prompt_cache_hit_tokens)??cacheReads;
      cacheWrites=tokens(usage.prompt_tokens_details?.cache_write_tokens)??cacheWrites;
    }
    newInput??=input;
    newOutput??=output;
    const nextCache=newInput!==null&&(cacheReads!==null||cacheWrites!==null)&&(cacheReads??0)+(cacheWrites??0)<=newInput
      ?{read:cacheReads??0,write:cacheWrites??0}:undefined;
    if(newInput===input&&newOutput===output&&cache?.read===nextCache?.read&&cache?.write===nextCache?.write)return;
    input=newInput;
    output=newOutput;
    cache=nextCache;
    onUsage?.({input,output,...(cache?{cache}:{})});
  }
  function delta(v:unknown) {
    if (Array.isArray(v)) {
      for (const part of v) if (part?.type === 'text' || part?.type === 'output_text') delta(part.text);
      return;
    }
    if(typeof v!=='string'||!v) return;
    if(text.length+v.length>500_000) throw new Problem(502,'response_large');
    text+=v; onText(v);
  }
  const calls=new CallBuffer(payload.tools ? tools : [],onCall);
  let complete=false;
  for await (const {kind,value:e} of generationFrames(r,signal)) {
    if (kind==='json') {
      if (e.error) throw new Problem(502,'provider_format');
      reportedModel=modelName(e.model);
      if(alt) {
        if (!Array.isArray(e.content)) throw new Problem(502,'provider_format');
        for(const b of e.content) {
          if (b.type==='tool_use') calls.complete(b.id,b.name,b.input);
          else if(b.type==='text'||b.type===undefined) delta(b.text);
        }
        stopReason=e.stop_reason;
      } else {
        calls.chat(e.choices?.[0]?.message?.tool_calls ?? []);
        delta(e.choices?.[0]?.message?.content);
        stopReason=e.choices?.[0]?.finish_reason;
      }
      report(e.usage);
      complete=true;
      break;
    }
    if(e===streamDone) {
      if(!alt) complete=true;
      break;
    }
    if(e.error||e.type==='error') throw new Problem(502,'provider_stream');
    if(alt) {
      calls.anthropic(e);
      if(e.type==='message_start') {
        reportedModel=modelName(e.message?.model);
        report(e.message?.usage);
      }
      if(e.type==='content_block_delta') delta(e.delta?.text);
      if(e.type==='message_delta') {
        stopReason=e.delta?.stop_reason??stopReason;
        report(e.usage);
      }
      if(e.type==='message_stop') {
        complete=true;
        break;
      }
    } else {
      const choice=e.choices?.[0];
      calls.chat(choice?.delta?.tool_calls ?? choice?.message?.tool_calls ?? [],Boolean(choice?.delta?.tool_calls));
      reportedModel=modelName(e.model)??reportedModel;
      delta(e.choices?.[0]?.delta?.content ?? (!text ? e.choices?.[0]?.message?.content : undefined));
      if(e.choices?.[0]?.finish_reason) {
        stopReason=e.choices[0].finish_reason;
        complete=true;
      }
      report(e.usage);
    }
  }
  if(!complete) throw new Problem(502,'provider_stream');
  const truncated = alt ? stopReason==='max_tokens'||stopReason==='model_context_window_exceeded' : stopReason==='length';
  const native=truncated ? [] : calls.finish(alt?'anthropic':'chat',stopReason);
  if (!text.trim() && !native.length) throw new Problem(502,truncated?'provider_truncated':'provider_empty');
  hints.remember();
  return {text,input,output,...(native.length?{calls:native}:{}),...(cache?{cache}:{}),...(reportedModel?{reportedModel}:{}),...(truncated?{truncated:true}:{})};
}

function responseContent(response: Json | undefined) {
  if (!Array.isArray(response?.output)) return typeof response?.output_text === 'string' ? response.output_text : '';
  return response.output.flatMap((item: Json) =>
    item?.type === 'message' && Array.isArray(item.content)
      ? item.content.map((part: Json) => part?.type === 'output_text' ? part.text : part?.type === 'refusal' ? part.refusal : '')
      : []
  ).filter((text: unknown) => typeof text === 'string').join('');
}

async function generateResponses(p: Provider, key: string, instructions: ModelInstructions, inputs: Input[],
  onText: (text: string) => void, signal: AbortSignal, onUsage: (usage: TokenUsage) => void, cacheScope: string, tools: NativeTool[], onCall:()=>void): Promise<Result> {
  const plan = p.kind === 'chatgpt';
  if (plan && !key) throw new Problem(401, 'chatgpt_sign_in');
  const reusable = typeof instructions === 'string' ? instructions : instructions.reusable;
  const scoped = typeof instructions === 'string' ? '' : instructions.turn;
  const input: Json[] = [
    ...(reusable ? [{role:'developer', content:reusable}] : []),
    ...inputs.flatMap<Json>(message => {
      const content=responseInput(message);
      const results=message.toolResults;
      const prompt={role:message.role,content};
      if (!results) return [prompt];
      return [...(content ? [prompt] : []),
        ...results.map(({id,name,args})=>({type:'function_call',call_id:id,name,arguments:JSON.stringify(args)})),
        ...results.map(({id,result})=>({type:'function_call_output',call_id:id,output:JSON.stringify(result)}))];

    }),
  ];
  const payload: Json = {model:p.model, input, store:false, stream:true};
  if (tools.length) payload.tools=wireTools(tools,'responses');
  if (scoped) payload.instructions = scoped;
  if (plan || p.promptCache || providerUrl(p, '/responses') === openAiApi + '/responses') {
    payload.prompt_cache_key = cacheKey(p.model, cacheScope);
  }
  const effort = selectedEffort(p);
  if (effort !== 'default') payload.reasoning = {effort};
  const url = plan ? openAiApi + '/responses' : providerUrl(p, '/responses');
  const hints = optionalHints(p,url,cacheScope,payload);
  const send = () => {
    if (!payload.tools && inputs.some(m=>m.toolResults)) {
      payload.input=input.filter(item=>item.role==='developer').concat(inputs.map(m=>({role:m.role,content:responseInput(fallback(m))})));
    }
    return request(url, {method:'POST', headers:headers(p,key), signal, body:JSON.stringify(payload)}, plan);
  };
  let response: Response;
  for (;;) {
    try {
      response = await send();
      break;
    } catch (error) {
      if (!(error instanceof RejectedRequest) || ![400,422].includes(error.httpStatus)) throw error;
      if (error.parameter.split(/[.\[]/)[0] === 'tools' && payload.tools) hints.omit('tools');
      else if (error.parameter === 'stream' && !plan && payload.stream) hints.omit('stream');
      else if (error.parameter === 'prompt_cache_key' && payload.prompt_cache_key) hints.omit('prompt_cache_key');
      else if (!error.parameter && error.code === 'chatgpt_capability' && (payload.reasoning || payload.prompt_cache_key)) {
        // The plan can reject optional capability hints without naming either one.
        // Retry once with the same model, inputs, instructions and streaming contract.
        delete payload.reasoning;
        delete payload.prompt_cache_key;
      }
      else if (['reasoning', 'reasoning.effort', 'reasoning_effort'].includes(error.parameter) && payload.reasoning) {
        hints.omit('reasoning');
      } else if (error.parameter === 'instructions' && payload.instructions) {
        input.splice(reusable ? 1 : 0, 0, {role:'developer', content:scoped});
        delete payload.instructions;
      } else throw error;
    }
  }

  let text = '';
  function append(value: unknown) {
    if (typeof value !== 'string') throw new Problem(502, 'provider_format');
    if (text.length + value.length > 500_000) throw new Problem(502, 'response_large');
    if (value) {
      text += value;
      onText(value);
    }
  }
  const calls=new CallBuffer(payload.tools ? tools : [],onCall);
  function completed(result: Json | undefined, fallback = ''): Result {
    const finalText = responseContent(result) || fallback;
    // Some gateways coalesce deltas into the terminal event. Never append an
    // already streamed prefix twice or commit conflicting partial text.
    if (finalText && !finalText.startsWith(text)) throw new Problem(502, 'provider_format');
    if (finalText) append(finalText.slice(text.length));
    const native=calls.finish('responses',undefined,result?.output);
    if (!text.trim() && !native.length) throw new Problem(502, 'provider_empty');
    const usage = result?.usage;
    const inputCount = tokens(usage?.input_tokens), output = tokens(usage?.output_tokens);
    const read = tokens(usage?.input_tokens_details?.cached_tokens);
    const write = tokens(usage?.input_tokens_details?.cache_write_tokens);
    const cache = inputCount !== null && (read !== null || write !== null) && (read ?? 0) + (write ?? 0) <= inputCount
      ? {read:read ?? 0, write:write ?? 0} : undefined;
    const totals = {input:inputCount, output, ...(cache ? {cache} : {})};
    onUsage(totals);
    const reportedModel = modelName(result?.model);
    hints.remember();
    return {...totals, text, ...(native.length ? {calls:native} : {}), ...(reportedModel ? {reportedModel} : {})};
  }
  let finishedText = '', finishedItems = '';
  function finishPart(previous: string, value: string) {
    if (previous.length + value.length > 500_000) throw new Problem(502, 'response_large');
    return previous + value;
  }
  for await (const {kind, value:event} of generationFrames(response,signal)) {
    if (event === streamDone) break;
    const result = kind === 'json' ? event : event.response;
    if (event.type === 'response.failed' || event.type === 'error' || event.error || result?.error || result?.status === 'failed') {
      const code = result?.error?.code ?? event.code ?? event.error?.code;
      if (code === 'context_length_exceeded') throw new Problem(413, 'context_large');
      if (plan) throw chatGptResponseProblem(502, code);
      throw new Problem(502, 'provider_stream');
    }
    if (event.type === 'response.incomplete' || result?.status === 'incomplete') throw new Problem(502,
      result?.incomplete_details?.reason === 'max_output_tokens' ? 'provider_truncated' : 'chatgpt_incomplete');
    if (kind === 'json') {
      if (result.status !== 'completed') throw new Problem(502, 'provider_format');
      return completed(result);
    }
    calls.responses(event);
    if (event.type === 'response.output_text.delta' || event.type === 'response.refusal.delta') append(event.delta);
    if (event.type === 'response.output_text.done' && typeof event.text === 'string') finishedText = finishPart(finishedText, event.text);
    if (event.type === 'response.refusal.done' && typeof event.refusal === 'string') finishedText = finishPart(finishedText, event.refusal);
    if (event.type === 'response.output_item.done' && event.item?.type === 'message') {
      finishedItems = finishPart(finishedItems, responseContent({output:[event.item]}));
    }
    if (event.type === 'response.completed') {
      if (result?.status && result.status !== 'completed') throw new Problem(502, 'chatgpt_incomplete');
      return completed(result, finishedItems || finishedText);
    }
  }
  throw new Problem(502, 'provider_stream');
}
