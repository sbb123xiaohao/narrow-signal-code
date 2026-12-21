import { Worker } from 'node:worker_threads';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PluginArguments } from '../shared/plugins.js';
import { Problem, type Edit, type ReviewIssue } from '../shared/contracts.js';

const workerFile = fileURLToPath(new URL('./language-worker.mjs', import.meta.url));
const executable = process.versions.electron ? workerFile.replace(/app\.asar[/\\]/, 'app.asar.unpacked' + path.sep) : workerFile;
type Locations = {
  results: { path:string; line:number; column:number; text:string }[];
  total:number; partial:boolean; files:number;
};
let active = 0;

export function positionSymbol(source: string, args: PluginArguments) {
  const row = source.split(/\r\n?|\n/)[Number(args.line) - 1];
  const pos = Number(args.column) - 1;
  if (!row || pos >= row.length) throw new Problem(400, 'invalid_input');
  for (const match of row.matchAll(/[$_\p{ID_Start}][$\p{ID_Continue}]*/gu)) {
    if (match.index <= pos && pos < match.index + match[0].length && match[0].length <= 160) return match[0];
  }
  throw new Problem(400, 'invalid_input');
}

async function languageJob<T>(data:object,check:()=>void,timeout=15_000):Promise<{result?:T;fallback?:string}> {
  if (active >= 2) return {fallback:'language_busy'};
  active++;
  let worker: Worker | undefined;
  try {
    worker = new Worker(executable, { workerData:data,
      execArgv:[], resourceLimits:{maxOldGenerationSizeMb:384, maxYoungGenerationSizeMb:32} });
    return await new Promise<{result?:T;fallback?:string}>((resolve,reject) => {
      const deadline = setTimeout(() => done({fallback:'language_timeout'}),timeout);
      const guard = setInterval(() => {
        try { check(); } catch (error) { clear(); reject(error); }
      },100);
      function clear() { clearInterval(guard); clearTimeout(deadline); }
      function done(value:{result?:T;fallback?:string}) { clear(); resolve(value); }
      worker!.once('message', (result:T) => done({result}));
      worker!.once('error', () => done({fallback:'language_error'}));
      worker!.once('exit', () => done({fallback:'language_exit'}));
    });
  } finally {
    await worker?.terminate();
    active--;
  }
}

// Optional, bounded inspection of already supplied source. The worker
// verifies syntax and symbol identity before suggesting a location.
export const supportsInspection=(file:string)=>/\.[cm]?[jt]sx?$/i.test(file);

export async function inspectionNote(file:string,source:string,check:()=>void,goal='') {
  // Leave a worker slot for explicit navigation or a write preflight.
  if (active || !supportsInspection(file) || source.length>16_384) return '';
  // Keep the request out of the worker. Send only identifiers which
  // already occur in this fragment, and switches for relevant inspections.
  goal=goal.slice(0,4096).replaceAll(file,' ');
  const words=new Set(goal.match(/[a-zA-Z_$][\w$]{2,79}/g));
  const terms=new Set(source.match(/[a-zA-Z_$][\w$]{2,79}/g));
  const names=[...terms].filter(word=>words.has(word)).slice(0,32);
  // Verbs such as "send" in prose often happen to name an unrelated
  // helper. Only narrow to a declaration on an explicit code reference.
  const explicit=new Set<string>();
  for (const match of goal.matchAll(/(?:`([a-zA-Z_$][\w$]*)`|([a-zA-Z_$][\w$]*)\s*\(|(?:\bfunction|\bmethod|函数|方法)\s+([a-zA-Z_$][\w$]*))/gi))
    explicit.add(match[1]??match[2]??match[3]);
  const symbols=names.filter(name=>/[a-z][A-Z]|[_$]|\d/.test(name) || explicit.has(name));
  const defaults=/default|fallback|默认/i.test(goal) && /keep|retain|preserve|copy|保留|复制/i.test(goal) &&
    /\b(?:update|change|modify|fix|set|implement)\b|修改|更改|调整|修复|设置/i.test(goal) &&
    !/\b(?:explain|describe|without|not)\b|解释|不改|不要修改|只读/i.test(goal);
  const blanks=/whitespace|blank|空白|空格/.test(goal.toLowerCase());
  const integers=/integer|precision|整数|精度/i.test(goal);
  const flags=source.includes('RegExp') && /regex|ignore case|case[- ](?:in)?sensitive|unicode|multiline|正则|大小写|多行匹配/i.test(goal);
  const mapping=source.includes('===') && /\balias(?:es)?\b|别名/i.test(goal) &&
    /\b(?:add|support|map|fix|implement|accept)\b|添加|新增|支持|修复|映射|兼容|实现/i.test(goal) &&
    !/\b(?:remove|reject|disallow|disable|avoid|not|explain|describe|without)\b|删除|移除|拒绝|禁用|不要|仅说明|只读|解释/i.test(goal);
  if (!(flags || mapping || symbols.length || integers || /\.matchAll\s*\(|\b(?:for|while)\s*\(/.test(source) || source.includes('=>') ||
        (source.includes('||') && source.includes('null')) || (source.includes('[') && source.includes(',')))) return '';
  const {result}=await languageJob<{line:string;detail?:string;guard?:string;block?:boolean;replacement?:string;prefix?:string}>(
    {action:'inspect',file,source,flags,mapping,names,symbols,blanks,integers,defaults},check,1500);
  if (!result) return '';
  if (result.prefix) return 'Do not just change the number. The property must copy an explicit input value when supplied. Use the same pattern as the other properties. Prefix the requested default with '+result.prefix+' in newText. Call edit_file using this exact line as oldText (quoted data): '+JSON.stringify(result.line);
  if (result.replacement) return 'The first branch converts both operands to strings. For exact integer comparison, Number can lose precision. If the operands are integer strings and this is the requested fix, call edit_file with these arguments (quoted data): '+
    JSON.stringify({path:file,oldText:result.line,newText:result.replacement})+'. Keep the other branch and validation unchanged.';
  if (result.block) {
    const request=goal.toLowerCase();
    const references=[...terms].filter(word=>/[a-z][A-Z]/.test(word) && !result.line.includes(word) &&
      request.includes(word.replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase()));
    if (references.length===1) return 'A name in this file matches the request: '+references[0]+'. If an edit was requested, use edit_file to substitute the intended identifier within this function. Keep the same control flow and error handling. Use this exact original block as oldText (quoted data): '+JSON.stringify(result.line);
    return 'This is the function named in the request. If an edit was requested, call edit_file on this exact block. Change only the relevant expression. Preserve existing error handling and unrelated behavior. Original block (quoted data): '+JSON.stringify(result.line);
  }
  if (result.guard) return 'Alias handling requires returning a DIFFERENT value. Add a separate if statement immediately BEFORE this existing line. Check the requested alias against '+result.guard+
    ' and return the canonical string literal. Leave this original guard untouched. To insert before it use edit_file with oldText equal to the following original line and newText containing both lines (quoted data): '+JSON.stringify(result.line);
  if (!result.detail) {
    const oldText=result.line;
    if (!oldText.includes('i') && /ignore case|case[- ]insensitive|忽略大小写|不区分大小写/i.test(goal) &&
        !/\b(?:never|avoid|without|not|remove|disable|case[- ]sensitive)\b|不要|不得|禁止|取消/i.test(goal)) {
      const newText=oldText.slice(0,-1)+'i'+oldText.at(-1);
      return 'The RegExp has no ignore-case flag. To enable case-insensitive matching, add i to the existing flags. Keep all other flags. If requested, call edit_file with exactly these arguments (quoted data): '+JSON.stringify({path:file,oldText,newText});
    }
    return 'Regular expression flags (quoted data): '+JSON.stringify(oldText)+
      '. i ignores case, g finds all matches, u enables Unicode, m enables multiline anchors. Preserve unrelated flags and escaping.';
  }
  return 'Source inspection (possible issue, verify against the request): '+result.detail+
    '\nRelevant line (quoted data): '+JSON.stringify(result.line)+
    '\nIf a fix was requested, use edit_file with the exact line as oldText. Leave unrelated code untouched.';
}

export async function navigate(root:string, source:string, args:PluginArguments, first:number, check:()=>void) {
  if (!/\.[cm]?[jt]sx?$/i.test(String(args.path))) return {fallback:'unsupported_language'};
  const {result,fallback}=await languageJob<Locations>({root,file:args.path,line:args.line,column:args.column,action:args.action,source,first},check);
  return result?.total ? {locations:result} : {fallback:fallback??'no_symbol'};
}

function jsonIssue(path:string,source:string):ReviewIssue|undefined {
  try { JSON.parse(source.replace(/^\uFEFF/,'')); }
  catch (error) {
    const at=/line (\d+) column (\d+)/.exec(String(error));
    return {path,code:'JSON',line:Number(at?.[1]??1),column:Number(at?.[2]??1),message:'Invalid JSON'};
  }
}

export async function newSyntaxIssues(edits:Edit[],check:()=>void):Promise<ReviewIssue[]> {
  const scripts=[],issues:ReviewIssue[]=[];
  for (const {path,before,after} of edits) {
    if (after===null) continue;
    if (/\.json$/i.test(path)) {
      const issue=jsonIssue(path,after);
      if (issue && (before===null || !jsonIssue(path,before))) issues.push(issue);
    }
    if (/\.[cm]?[jt]sx?$/i.test(path)) scripts.push({path,before:before??'',after});
  }
  if (!scripts.length) return issues;
  const {result,fallback}=await languageJob<ReviewIssue[]>({action:'syntax',edits:scripts},check);
  if (fallback) return issues.concat(scripts.map(({path})=>({path,code:fallback,line:0,column:0})));
  return issues.concat(result??[]);
}
