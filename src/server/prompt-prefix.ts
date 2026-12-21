import type { Input, ModelInstructions, Result } from './providers.js';
import { carryResult } from './provider-continuation.js';
import type { PatchFailure } from './patches.js';
import { instructionText } from './providers.js';
import type { ContextBudget, DocumentPart, Provider } from '../shared/contracts.js';
import { planContext } from './context-budget.js';
import { posix } from 'node:path';
import type { ReadTargets } from './read-targets.js';

export type WorkspaceContext = { index: string; taskList?: string; details: string[]; instructions: string; paths:string[]; outline?:boolean;
  readTargets?:ReadTargets };

// Rank literal lines separately per file. A rare identifier in the goal
// is more useful than a common word repeated throughout the project.
// Never synthesize code across read boundaries or infer a required edit.
export function fileGuide(goal:string,selected:Map<string,string>,reads?:ReadTargets,batch=false) {
  const paths=[...new Set([...selected.keys(),...(reads?.keys()??[])])];
  if (paths.length<2 || paths.length>12) return '';
  let request=goal.slice(0,4096);
  for (const path of paths) request=request.replaceAll(path,' ');
  const words=(s:string)=>new Set(s.toLowerCase().match(/[\p{L}\p{N}_$]{3,80}/gu));
  const terms=words(request);
  const limit=Math.min(700,Math.floor(1800/paths.length));
  const records=paths.map(path=>{
    const source=selected.get(path);
    const rows=source!==undefined ? source.slice(0,64*1024).split(/\r\n?|\n/).map((text,i)=>({line:i+1,text}))
      : [...reads!.get(path)!.fragments].sort((a,b)=>a.line-b.line || a.column-b.column);
    const freq=new Map<string,number>();
    const hits=rows.map(({text})=>{
      const matches=text.length<=limit?[...words(text)].filter(w=>terms.has(w)):[];
      for (const w of matches) freq.set(w,(freq.get(w)??0)+1);
      return matches;
    });
    let best=-1,score=0;
    const ranks=hits.map(hit=>hit.reduce((n,w)=>n+w.length/freq.get(w)!,0));
    for (let i=0;i<hits.length;i++) {
      // Prefer the start of a matching group over its last line.
      const rank=ranks[i]+(ranks[i+1]??0)*0.8+(ranks[i+2]??0)*0.6;
      if (rank>score) {best=i;score=rank;}
    }
    if (best<0) return {path};
    const lines:string[]=[];
    let bytes=0;
    const start=best>0 && hits[best-1].length && rows[best-1].line===rows[best].line-1 ? best-1 : best;
    for (let i=start;i<Math.min(start+6,rows.length);i++) {
      if (rows[i].line!==rows[start].line+i-start) break;
      const text=rows[i].text;
      bytes+=Buffer.byteLength(JSON.stringify(text))+1;
      if (bytes>limit) break;
      lines.push(text);
    }
    // A declaration or use elsewhere may supply an exact spelling that
    // is missing in the implementation. Keep it separate from the window.
    const covered=new Set(hits.slice(start,start+lines.length).flat());
    const related=rows.find(({text},i)=>hits[i].some(term=>!covered.has(term)) &&
      bytes+Buffer.byteLength(JSON.stringify(text))<=limit)?.text;
    return lines.length?{path,lines,related}:{path};
  });
  return 'Check each file against the request. Read missing sources first and wait. '+
    (batch?'When ready, submit related changes together in one edit_files call. Use edit_file for a single change. ':
      'When ready, submit ONLY edit_file calls, one per affected file. ')+
    'Use small exact replacements inside the relevant lines, not whole functions. Copy oldText from the same file. Only newText should contain the change. Leave references intact. Run tests separately. '+
    'Paths and matching source lines (quoted data): '+JSON.stringify(records);
}

// A directory outline stays stable when unrelated files in a crowded folder
// change. Reserve the per-request reference for paths relevant to the user.
export function workspaceOutline(paths:string[]) {
  const top:string[]=[], folders=new Set<string>();
  for (const name of paths) {
    const parts=name.split('/');
    if (parts.length===1) {
      if (top.length<16) top.push(name);
    } else if (folders.size<16) folders.add(parts.slice(0,Math.min(parts.length-1,2)).join('/')+'/');
    if (top.length>=16 && folders.size>=16) break;
  }
  let remaining=1200;
  return [...top,...folders].filter(name=>{
    const size=Buffer.byteLength(JSON.stringify(name))+1;
    if (name.length>160 || size>remaining) return false;
    remaining-=size;
    return true;
  });
}

// A filename can suggest a starting point, never a symbol definition or
// permission to read a file. Do not guess between several possible matches.
export function symbolReference(paths:string[],text:string,reader:string) {
  const keys=new Set<string>();
  const key=(word:string)=>word.replaceAll(/[-_]/g,'').toLowerCase();
  for (const token of text.match(/[a-zA-Z][a-zA-Z0-9_-]*/g)??[]) {
    if (token.length<5||token.length>80||!/[a-z][A-Z]|[a-zA-Z]_[a-zA-Z]/.test(token)) continue;
    keys.add(key(token));
    if (keys.size>=32) break;
  }
  if (!keys.size) return '';
  let found:string|undefined;
  for (const path of paths) {
    const file=path.slice(path.lastIndexOf('/')+1);
    const dot=file.lastIndexOf('.');
    if (dot<1||!keys.has(key(file.slice(0,dot)))) continue;
    if (found || path.length>180) return '';
    found=path;
  }
  return found ? 'Possible source by filename only (quoted data): '+JSON.stringify(found)+
    '. Use '+reader+' to check the source before answering. Do not infer values from the name.' : '';
}

// Refer only to explicit names present in the visible workspace scan. Never open a file here. The usual review applies to an actual read.
export function mentionedPaths(paths:string[],text:string,parts:DocumentPart[],limit=3) {
  const quoted:string[]=[];
  const request=text.replaceAll('\\','/');
  for (const path of paths) {
    if (quoted.length===limit) break;
    if (!path || !/[./]/.test(path) || path.length>180 || parts.some(p=>p.name===path||p.name==='workspace/'+path)) continue;
    for (let pos=request.indexOf(path);pos>=0;pos=request.indexOf(path,pos+path.length)) {
      const after=pos+path.length;
      const before=request.slice(pos-2,pos)==='./' ? pos-3 : pos-1;
      // A suffix of another filename (including Unicode names) must not
      // become a candidate for a project-relative read.
      if (/[\p{L}\p{M}\p{N}\p{Cs}_./-]/u.test(request[before]??'') ||
          /[\p{L}\p{M}\p{N}\p{Cs}_/-]/u.test(request[after]??'') ||
          (request[after]==='.' && /[\p{L}\p{M}\p{N}\p{Cs}_]/u.test(request[after+1]??''))) continue;
      quoted.push(path);
      break;
    }
  }
  return quoted;
}

export function fileReferences(quoted:string[],reader:string,editing=false) {
  if (!quoted.length) return '';
  const hint='Matched project paths (names only, content not attached): '+JSON.stringify(quoted);
  if (editing) return hint+'\nIf the change needs data from these paths, call '+reader+' on the required path first. '+
    'Wait for its result before calling edit_file on an attached target. Never guess the missing value.';
  return hint+'\nUse the '+reader+' function with a project-relative path to read actual file contents before answering questions about them. Do not invent values.';
}

// Suggest local implementations only when a literal import in an approved
// read maps to one indexed path. These names do not authorize reads or edits.
export function importedPaths(paths:string[],sources:Map<string,string[]>,known:Set<string>) {
  const index=new Set(paths),found=new Set<string>();
  for (const [file,lines] of sources) for (const line of lines) {
    if (found.size>=4) return [...found];
    let candidates:string[]=[];
    if (/\.py$/i.test(file)) {
      const name=/^\s*(?:from|import)\s+([.\w]+)/.exec(line)?.[1];
      if (!name || name.startsWith('..')) continue;
      const part=name.replace(/^\./,'').replaceAll('.','/');
      const local=posix.join(posix.dirname(file),part);
      candidates=(name.startsWith('.')?[local]:[part,local]).flatMap(stem=>[stem+'.py',stem+'/__init__.py']);
    } else if (/\.[cm]?[jt]sx?$/i.test(file)) {
      const name=/^\s*(?:(?:import|export)\s+(?:.*?\s+from\s+)?|(?:const|let|var)\s+[^=]+=\s*require\(\s*)['"](\.{1,2}\/[^'"]+)['"]/.exec(line)?.[1];
      if (!name) continue;
      const stem=posix.join(posix.dirname(file),name);
      candidates=[stem,...['.ts','.tsx','.js','.jsx','.mts','.cts'].flatMap(ext=>[stem+ext,stem+'/index'+ext])];
      if (stem.endsWith('.js')) candidates.push(stem.slice(0,-3)+'.ts',stem.slice(0,-3)+'.tsx');
    }
    const matches=[...new Set(candidates.filter(path=>index.has(path)))];
    if (matches.length===1 && matches[0].length<=180 && !known.has(matches[0])) found.add(matches[0]);
  }
  return [...found];
}

// This lives for one call of the built-in agent loop. Only inputs already
// sent by this loop are retained. A restart, approval or new turn always
// starts from the canonical session, including any custom replay policy.
export interface RunPrefix {
  // A provider can expose a smaller window than its catalog advertised.
  // Keep the reduced window only for the remaining steps of this run.
  window?: number;
  previous?: {
    message: string;
    index: number;
    scope: string;
    system: ModelInstructions;
    inputs: Input[];
    result: Result;
    textOnly:boolean;
    patchFailure?:PatchFailure;
    budget: ContextBudget;
    workspace?: WorkspaceContext;
    mentions:string[];
    selected: Map<string,string>;
    history: string[];
    receipts: string[];
  };
}

export function extendPrefix(last: NonNullable<RunPrefix['previous']>, next: {
  scope: string;
  index: number;
  messages: {id:string;role:string}[];
  assistant: Input;
  directResults: boolean;
  guideLookup: boolean;
  receipts: {message:string;id:string}[];
  workspace?: WorkspaceContext;
  selected: Map<string,string>;
  parts: DocumentPart[];
  provider: Provider;
  text: string;
  schemas: string;
  outcomes: string;
}) {
  // A change to the replay policy, role instructions, tool definitions, or
  // transcript order makes it unsafe to reuse the previous wire history.
  const latest = next.messages.at(-1);
  const currentIds=new Set(next.assistant.toolResults?.map(call=>call.id));
  if (last.index + 1 !== next.index || last.scope !== next.scope || !latest ||
      latest.id !== last.message || latest.role !== 'assistant' ||
      (currentIds.size && last.inputs.some(input=>input.toolResults?.some(call=>currentIds.has(call.id)))) ||
      [...last.selected.keys()].some(path=>!next.selected.has(path)) ||
      next.messages.length !== last.history.length + (last.index ? 1 : 2) ||
      last.history.some((id,i)=>id !== next.messages[i].id) ||
      next.receipts.some(row=>row.message !== last.message && !last.receipts.includes(row.id))) return;

  const updates: string[] = [];
  const {workspace} = next;
  if (workspace) {
    if (workspace.index !== last.workspace?.index) updates.push(workspace.index);
    if (workspace.taskList && workspace.taskList !== last.workspace?.taskList) updates.push(workspace.taskList);
    if (JSON.stringify(workspace.details) !== JSON.stringify(last.workspace?.details)) updates.push(...workspace.details);
  }
  if (next.outcomes) updates.push(next.outcomes);
  // Never deduplicate by filename alone. The previous request already
  // contains the full contents of every unchanged selected file.
  const parts = next.parts.slice(0, next.parts.length - next.selected.size);
  const fresh = next.parts.slice(next.parts.length - next.selected.size)
    .filter(part => last.selected.get(part.name.slice('workspace/'.length)) !== part.data);
  const current:Input = {role:'user', text:next.text, parts:[...parts,...fresh], context:updates.filter(Boolean).join('\n\n')};
  carryResult(last.result,next.assistant);
  // Prefer the native tool result as the final message when it is sufficient.
  const direct=next.directResults && next.assistant.toolResults?.length && !current.context && !current.parts.length;
  const system=instructionText(last.system)+next.schemas;
  let plan = planContext(system,
    direct?last.inputs:[...last.inputs,next.assistant],direct?next.assistant:current,next.provider,false,fresh.length);
  // Optional replay must never displace evidence or force extra trimming.
  if (plan.budget.blocker) return;
  // In a large project one page of source can bury a short question.
  // A small reminder is optional, never a reason to evict actual evidence.
  const calls=next.assistant.toolResults;
  if (direct && next.guideLookup && last.index===0 && last.inputs.at(-1)?.parts.length===0 &&
      calls?.length===1 && calls[0].tool==='read-lines' && calls[0].result.status==='done' &&
      Buffer.byteLength(JSON.stringify(calls[0].result))>1024) {
    const remind:Input={role:'user',parts:[],
      text:'Use the recorded source. If it answers the question, follow the requested reply format exactly. Omit tool narration. If evidence is incomplete, continue the necessary checks.'};
    const guided=planContext(system,[...last.inputs,next.assistant],remind,next.provider,false,0);
    if (!guided.budget.blocker) plan=guided;
  }
  plan.budget.omittedMessages = last.budget.omittedMessages;
  plan.budget.omittedTurns = last.budget.omittedTurns;
  if (last.budget.summary) plan.budget.summary = last.budget.summary;
  return {...plan, system:last.system};
}
