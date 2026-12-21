import { Problem } from '../shared/contracts.js';
import type { Json } from './provider-response.js';
import { reportsTokens } from './model-usage.js';

// Only an explicit input rejection before generation is eligible for one
// smaller replay. Never put the gateway's error text into UI events or logs.
export class InputOverflow extends Problem {
  readonly limit?: number;
  constructor(limit?:number) {
    super(413,'context_large');
    this.limit=limit;
  }
}

// A provider explicitly ended the stream with an application error. Do not
// treat this like a socket interruption unless the service reported overload.
export class TerminalStreamError extends Problem {
  constructor(){super(502,'provider_stream');}
}

export const retryVeto=(headers:Headers)=>headers.get('x-should-retry')?.trim().toLowerCase()==='false';

export class RejectedRequest extends Problem {
  readonly httpStatus: number;
  readonly parameter: string;
  readonly retryMs?: number;
  readonly responses: boolean;
  readonly retryable: boolean;
  constructor(status: number, problem: Problem, detail:ReturnType<typeof inspectFailure>, headers:Headers) {
    const label=detail.parameter && (status===400 || status===422) ? status+' · '+detail.parameter : problem.message;
    super(problem.status, problem.code, label);
    this.httpStatus=status;
    this.parameter=detail.parameter;
    this.responses=detail.responses;
    this.retryable=!detail.quota && !detail.metered && !retryVeto(headers);
    this.retryMs=retryDelay(headers) ?? (status===429 && detail.rateLimited ? 0 : undefined);
  }
}

function retryDelay(headers:Headers) {
  const after=headers.get('retry-after'), ms=headers.get('retry-after-ms');
  const values:number[]=[];
  if (after) {
    if (/^\d+(?:\.\d+)?$/.test(after)) values.push(Number(after)*1000);
    else if (/^[a-z]{3},/i.test(after) && Number.isFinite(Date.parse(after))) values.push(Date.parse(after)-Date.now());
  }
  if (ms && /^\d+(?:\.\d+)?$/.test(ms)) values.push(Number(ms));
  if (values.length) return Math.max(0,...values);
}

function failureParameter(error:Json, message:string, detail:unknown) {
  let param = error.param;
  if (typeof param==='string' && /unsupported|not supported|does not support/i.test(message)) {
    if (/^messages(?:\.0|\[0\])\.role$/.test(param) && /\bsystem\b/i.test(message)) return 'chat_role';
    if (/^input(?:\.0|\[0\])\.role$/.test(param) && /\bdeveloper\b/i.test(message)) return 'responses_role';
  }
  if (/\breasoning_content\b[^.\n]{0,120}(?:must be passed back|is required|missing)|missing (?:the )?reasoning_content\b/i.test(message)) {
    return 'reasoning_history';
  }
  if (!param && Array.isArray(detail) && detail.length===1) {
    const field=detail[0];
    if (field?.type==='extra_forbidden' && Array.isArray(field.loc) && field.loc[0]==='body') param=field.loc.slice(1).join('.');
  }
  // Names in a quoted request are not capability errors. Only learn from
  // explicit rejections, and never expose arbitrary vendor strings.
  if (!param && /unsupported|not supported|unrecognized|unknown (?:field|parameter|argument)|not permitted|not allowed|unexpected (?:field|keyword)|does not support/i.test(message)) {
    param=/\b(system(?:\.\d+|\[\d+\])\.cache_control|prompt_cache_key|reasoning\.effort|reasoning_effort|stream_options|cache_control|output_config|thinking|stream|tools|tool_choice|instructions)\b/i.exec(message)?.[1]?.toLowerCase();
  }
  if (typeof param!=='string' || !/^[a-zA-Z][\w.\[\]-]{0,79}$/.test(param)) return '';
  return /^(?:tools|tool_choice|stream|stream_options|prompt_cache_key|reasoning|reasoning_effort|output_config|thinking|cache_control|instructions|system)(?:[.\[]|$)/.test(param) ? param : '';
}

export function inspectFailure(body:Json|null) {
  const value=body?.error??body;
  const error:Json=value && typeof value==='object' ? value : {};
  const raw=typeof value==='string'?value:error.message??body?.detail;
  const message=typeof raw==='string'?raw.slice(0,4096):'';
  const codes=[error.code,error.type].filter(v=>typeof v==='string').map(v=>v.toLowerCase());
  const has=(...matches:string[])=>codes.some(code=>matches.includes(code));
  const quota=has('insufficient_quota','billing_hard_limit_reached','billing_error','credit_balance_too_low','quota_exceeded',
    'insufficient_balance','insufficient_credits','usage_limit_reached') ||
    /\b(?:insufficient (?:credits|quota|balance)|exceeded your current quota|credit balance is too low|billing hard limit)\b/i.test(message);
  const rateLimited=has('rate_limit_exceeded','rate_limit_error','too_many_requests');
  const overloaded=has('overloaded_error','server_error','service_unavailable');
  const responses=!quota && /\b(?:only supported (?:on|in|by)|(?:please )?use|requires?|switch to)\s+(?:the\s+)?[^\s/]{0,16}\/(?:v1\/)?responses\b/i.test(message);
  let overflow:InputOverflow|undefined;
  if (!quota && (has('context_length_exceeded','context_window_exceeded','prompt_too_long','input_too_long','context_length_error') ||
      /\b(?:prompt is too long|input (?:is too long for (?:this |the )?model|exceeds the context window)|maximum context length (?:is|of)|exceeds (?:the |this model.s )?(?:available |maximum )?context (?:size|window|length)|context (?:window|length) (?:has been )?exceeded)\b/i.test(message))) {
    const size=/(?:maximum context (?:length|window)(?: is| of)?\s*[:=]?\s*|>\s*)([\d,]+)\s*(?:tokens|maximum)/i.exec(message)?.[1];
    const number=Number(size?.replaceAll(',',''));
    overflow=new InputOverflow(Number.isSafeInteger(number)&&number>=1024&&number<=2_000_000 ? number : undefined);
  }
  const metered=reportsTokens(body?.usage) || reportsTokens(error.usage);
  return {parameter:failureParameter(error,message,body?.detail),quota,rateLimited,overloaded,responses,overflow,metered};
}
