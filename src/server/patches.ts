import { Problem, isPlainText, modelEditLimit, type ReviewIssue } from '../shared/contracts.js';
import { commandToolSource, workspaceToolSource } from '../shared/plugins.js';
import { checkedPath, FILE_LIMIT, isWorkspacePath } from './files.js';
import { lstatSync } from 'node:fs';
import { chosenRuntime, componentObject } from './runtime-components.js';
import type { Store } from './store.js';
import type { NativeCall, NativeResult, NativeTool } from './native-tools.js';

export interface Patch {path:string; oldText:string; newText:string}

// This is a structured form of the existing patch proposal. It grants no
// tool permissions. Both formats go through patchFile and normal edit review.
export const editProposal:NativeTool={
  plugin:'builtin:edit',tool:'patch',name:'edit_file',
  description:'Edit an attached file with a minimal exact replacement. Wait for required reads first. Never combine with other tools. Do not repeat applied changes.',
  parameters:{type:'object',additionalProperties:false,required:['path','oldText','newText'],properties:{
    path:{type:'string',description:'Project-relative path without the workspace/ label.'},
    oldText:{type:'string',description:'Copy a short unique fragment verbatim, including quotes and punctuation. Include the key if a value repeats.'},
    newText:{type:'string',description:'The changed fragment only. Keep unrelated text intact. Empty deletes the match.'},
  }},
};
type Operation=Omit<NativeCall,'id'>;
export const isEditProposal=(call:Operation)=>call.name===editProposal.name && call.plugin===editProposal.plugin;
export const readEditProposal:NativeTool={...editProposal,
  description:'Change one unique exact fragment of an attached file or lines already returned by read-lines in this run. Read first. No line numbers in oldText. Keep tests and reads in separate steps.'};
export const createProposal:NativeTool={
  plugin:editProposal.plugin,tool:'create',name:'create_file',
  description:'Create a new project text file with its full content. Never overwrite an existing file. Run checks in a separate step.',
  parameters:{type:'object',additionalProperties:false,required:['path','content'],properties:{
    path:{type:'string',description:'New project-relative file path.'},content:{type:'string',description:'Complete file text.'},
  }},
};
export const batchProposal:NativeTool={
  plugin:editProposal.plugin,tool:'patches',name:'edit_files',
  description:'Prefer this single call for related edits across files or several changes in one file. Use unique non-overlapping fragments of the same original versions. Only attached or authorized read-lines text is editable. Submit alone, then verify separately.',
  parameters:{type:'object',additionalProperties:false,required:['patches'],properties:{
    patches:{type:'array',minItems:2,maxItems:modelEditLimit,items:editProposal.parameters},
  }},
};
export const isBatchProposal=(call:Operation)=>call.name===batchProposal.name && call.plugin===batchProposal.plugin;
export const isCreateProposal=(call:Operation)=>call.name===createProposal.name && call.plugin===createProposal.plugin;
export const isFileProposal=(call:Operation)=>isEditProposal(call)||isCreateProposal(call)||isBatchProposal(call);

// Keep a single native call ID on the wire. Only the host's validation and
// review see individual operations. No synthetic calls are recorded or run.
export function fileOperations(calls:NativeCall[]):Operation[] {
  const batch=calls.find(isBatchProposal);
  if (!batch) return calls;
  // A combined edit/check request may only enter the rejection path.
  // Keep checks in the list so normal patch validation cannot apply it.
  const others=calls.filter(call=>call!==batch);
  const {args}=batch;
  if (!others.every(isCheck) || Object.keys(args).length!==1 || !Array.isArray(args.patches) ||
      args.patches.length<2 || args.patches.length>modelEditLimit ||
      !args.patches.every(item=>validPatch(item) && Object.keys(item).length===3)) throw new Problem(502,'provider_format');
  const {plugin,tool,name}=editProposal;
  return [...args.patches.map(args=>({plugin,tool,name,args})),...others];
}

const isCheck=(call:Operation)=>call.plugin===commandToolSource && call.tool==='run' && call.args.verify===true;

export function proposedFile({args}:Operation) {
  if (Object.keys(args).length!==2 || !isWorkspacePath(args.path) || typeof args.content!=='string' ||
      !isPlainText(args.content) || Buffer.byteLength(args.content)>FILE_LIMIT) throw new Problem(502,'provider_format');
  return {path:args.path as string,content:args.content};
}

const unlabel=(path:string)=>path.startsWith('workspace/') ? path.slice('workspace/'.length) : undefined;

function resolveProposal(call:Operation,selected:ReadonlySet<string>,root:string):Patch {
  const {args}=call;
  if (!isEditProposal(call) || !validPatch(args) || Object.keys(args).length!==3) throw new Problem(502,'provider_format');
  // Some models echo the exact [File "workspace/..."] attachment label.
  // A literal sibling (including an unselected one) makes that ambiguous.
  const relative=unlabel(args.path);
  if (relative && selected.has(relative)) {
    try {
      if (!selected.has(args.path) && !lstatSync(checkedPath(root,args.path),{throwIfNoEntry:false}))
        return {...args,path:relative};
    } catch { /* never guess on an inaccessible or invalid path */ }
    throw new Problem(502,'provider_format');
  }
  if (!selected.has(args.path)) throw new Problem(502,'provider_format');
  return args;
}

export function proposalPatches(calls:Operation[],selected:ReadonlySet<string>,root:string):Patch[] {
  return calls.map(call=>{
    const patch=resolveProposal(call,selected,root);
    if (patch.oldText===patch.newText) throw new Problem(502,'provider_format');
    return patch;
  });
}

// A no-op or an out-of-order batch must not enqueue a command, read, or
// change. A fresh call must pass all normal validation and authorization.
export function rejectedProposal(calls:Operation[],selected:ReadonlySet<string>,root:string,canRead=false,grouped=false):PatchFailure|undefined {
  const edit=calls.find(isEditProposal);
  // A model can try to edit a search hit as if it were a file attachment.
  // Require a *new* read call, without probing the unobserved path here.
  if (canRead && edit && (calls.length<=2 || calls.every(isEditProposal))) {
    const missing=calls.find(call=>isEditProposal(call) && validPatch(call.args) && Object.keys(call.args).length===3 &&
      isWorkspacePath(call.args.path) && !selected.has(call.args.path) && !unlabel(call.args.path));
    if (missing) {
      const path=String(missing.args.path);
      return {path,error:'read_required',readPath:path};
    }
  }
  const files=calls.filter(isFileProposal);
  const checks=calls.filter(isCheck);
  if (files.length && checks.length && files.length+checks.length===calls.length) {
    const batch=files.map(call=>{
      // Compare retries by the validated target, never the attachment's
      // display label. Creation still requires its exact literal path.
      const {path}=isCreateProposal(call)?proposedFile(call):resolveProposal(call,selected,root);
      return {name:grouped?batchProposal.name:call.name,path};
    });
    return {path:batch[0].path,error:'edit_before_verify',batch};
  }
  if(calls.some(isCreateProposal)) return;
  if (calls.every(isEditProposal) && calls.some(call=>call.args.oldText===call.args.newText)) {
    const patches=calls.map(call=>resolveProposal(call,selected,root));
    if (calls.length===1) return {path:patches[0].path,error:'unchanged'};
    const conflicts=new Map<number,EditIssue>();
    patches.forEach(({path,oldText,newText},i)=>{
      if (oldText===newText) conflicts.set(i,{path,error:'unchanged'});
    });
    return batchFailure(patches,conflicts,grouped);
  }
  if (calls.length!==2) return;
  const other=calls.find(call=>!isEditProposal(call));
  if (!edit || !other) return;
  const {path}=resolveProposal(edit,selected,root);
  if (other.plugin===workspaceToolSource && other.tool==='read-lines' && typeof other.args.path==='string' &&
      other.args.path.length>0 && other.args.path.length<=512 && !/[\x00-\x1f]/.test(other.args.path))
    return {path,error:'read_before_edit',readPath:other.args.path};
}

// Select a small verbatim excerpt for feedback only. This never changes the
// matching rules in exactPatch, and never opens a file outside the selection.
function originalLines(source:string,anchor:string,exactLine?:string) {
  const limit=1200;
  if (Buffer.byteLength(source)<=limit) return {start:1,text:source};
  const words=[...new Set(anchor.match(/[\p{L}\p{N}_$]{2,}/gu))].slice(0,12);
  if (!words.length && !exactLine) return;
  const lines=source.match(/[^\r\n]*(?:\r\n?|\n|$)/g)??[];
  let best=-1,score=0;
  for (const [i,line] of lines.entries()) {
    if (exactLine && line.replace(/[\r\n]+$/,'')===exactLine) {best=i;break;}
    const rank=words.reduce((n,w)=>n+(line.includes(w)?w.length:0),0);
    if (rank>score) {score=rank;best=i;}
  }
  if (best<0 || Buffer.byteLength(lines[best])>limit) return;
  const start=Math.max(0,best-1), text=lines.slice(start,best+2).join('');
  return Buffer.byteLength(text)<=limit ? {start:start+1,text} : {start:best+1,text:lines[best]};
}

type Replacement=Pick<Patch,'oldText'|'newText'>;

// Feedback only. The model has to issue a new call. Never use this to
// resolve a patch, infer a value or choose between duplicate properties.
export function valueHint(target:string,before:string,after:string,observed?:string[]):Replacement|undefined {
  if (target.length>16_384 || before.length>320 || after.length>320) return;
  // Only a standalone, same-key change of a boolean or decimal literal.
  const parse=(line:string)=>{
    if (line.length>320) return;
    const match=/^([ \t]*(?:export[ \t]+)?(?:(?:const|let|var)[ \t]+)?(["']?)([$_\p{L}][$_\p{L}\p{N}]*)\2[ \t]*([:=])[ \t]*)(true|false|-?(?:0|[1-9]\d*)(?:\.\d+)?)([,;]?[ \t]*)$/u.exec(line);
    if (!match) return;
    const [,left,,key,operator,value,right]=match;
    return {left,key,operator,value,right};
  };
  const old=parse(before),next=parse(after);
  if (!old || !next || old.left!==next.left || old.right!==next.right || old.value===next.value ||
      /^-?\d/.test(old.value)!==/^-?\d/.test(next.value)) return;
  // Even another occurrence in a comment or a non-scalar property makes
  // a suggested replacement ambiguous. Only use already returned lines.
  const unique=(text:string)=>text.includes(old.key) && text.indexOf(old.key)===text.lastIndexOf(old.key);
  if (!unique(target) || (observed && (!observed.includes(after) || !unique(observed.join('\n'))))) return;
  for (const line of target.split(/\r\n?|\n/)) {
    const row=parse(line);
    if (!row || row.key!==old.key) continue;
    if (row.operator!==old.operator || row.value!==old.value) return;
    const hint={oldText:line,newText:row.left+next.value+row.right};
    if (Buffer.byteLength(JSON.stringify(hint))<=1200) return hint;
  }
}

// A model may join several consecutive source lines with spaces. Require
// a single complete run of lines and preserve whitespace inside each line.
function joinedFragment(lines:string[],anchor:string) {
  const trimmed=lines.map(line=>line.trim());
  const flat=trimmed.join(' ');
  const text=anchor.trim();
  const start=flat.indexOf(text);
  if (start<0 || start!==flat.lastIndexOf(text)) return false;
  let first=-1,offset=0;
  for (const [i,line] of trimmed.entries()) {
    if (offset===start) first=i;
    offset+=line.length;
    if (offset===start+text.length) return first>=0 && i>first;
    offset++;
  }
  return false;
}

// Supply examples for a fresh proposal only. Never pass these fragments to
// the patcher or select an occurrence on the user's behalf.
function replacementOptions(source:string,{oldText,newText}:Patch, repeated:boolean):Replacement[]|undefined {
  if (!oldText.trim() || /[\r\n]/.test(oldText+newText) || oldText.length+newText.length>8192) return;
  const unique=(s:string)=>source.indexOf(s)>=0 && source.indexOf(s)===source.lastIndexOf(s);
  const options:Replacement[]=[];
  if (repeated) {
    // Identical whole lines, for example the same statement in two
    // functions. Include the preceding line only when it disambiguates.
    const lines=source.split('\n');
    for (const [i,line] of lines.entries()) {
      if (!line.includes(oldText)) continue;
      if (!i || line.trim()!==oldText.trim() || !lines[i-1].trim() || options.length>=3) return;
      const prefix=lines[i-1]+'\n';
      if (!unique(prefix+line)) return;
      options.push({oldText:prefix+line,newText:prefix+line.replace(oldText,()=>newText)});
    }
    if (options.length<2) return;
  } else {
    // A model may flatten the file or a block when only one line differs.
    // Offer only an exact unique line which also occurs verbatim in its
    // proposal, with everything outside that line unchanged.
    if (source.length>16_384) return;
    const lines=source.split('\n');
    if (source.replace(/\s/g,'')!==oldText.replace(/\s/g,'') && !joinedFragment(lines,oldText)) return;
    for (const raw of lines) {
      const line=raw.trim();
      if (line.length<3) continue;
      const index=oldText.indexOf(line);
      if (index<0 || index!==oldText.lastIndexOf(line)) continue;
      const left=oldText.slice(0,index),right=oldText.slice(index+line.length);
      if (newText.length<left.length+right.length || !newText.startsWith(left) || !newText.endsWith(right)) continue;
      const next=newText.slice(left.length,newText.length-right.length);
      if (next===line || !unique(line) || options.length) return;
      options.push({oldText:raw,newText:raw.replace(line,()=>next)});
    }
  }
  if (options.length && Buffer.byteLength(JSON.stringify(options))<=1200) return options;
}

type FailureDetails={path:string;options?:Replacement[];currentLines?:ReturnType<typeof originalLines>};
export type EditIssue=FailureDetails & (
  | {error:'syntax_error';diagnostic:ReviewIssue}
  | {error:'old_text_not_found';sourcePath?:string;sourceLine?:string;hint?:Replacement}
  | {error:'old_text_not_unique'|'unchanged'}
);

export type PatchFailure=EditIssue | FailureDetails & (
  | {error:'edit_before_verify';batch:{name:string;path:string}[]}
  | {error:'batch_conflict';batch:{name:string;path:string}[];conflicts:Map<number,EditIssue>}
  | {error:'read_before_edit'|'read_required';readPath:string}
);

export function batchFailure(patches:Patch[],conflicts:Map<number,EditIssue>,grouped:boolean):PatchFailure {
  const name=grouped ? batchProposal.name : editProposal.name;
  return {path:conflicts.values().next().value!.path,error:'batch_conflict',
    batch:patches.map(({path})=>({path,name})),conflicts};
}

export function proposalResults(store:Store,message:string,calls:NativeCall[],files:Map<string,string>,failure?:PatchFailure):NativeResult[]|undefined {
  if (failure) {
    if (failure.error==='batch_conflict') {
      const issues=failure.batch.map(({path},index)=>{
        const issue=failure.conflicts.get(index);
        return {path,error:issue?.error??'batch_not_applied',
          currentLines:issue?.currentLines,options:issue?.options,
          diagnostic:issue?.error==='syntax_error'?issue.diagnostic:undefined};
      });
      if (calls.length===1 && isBatchProposal(calls[0])) {
        const result={id:message,status:'failed',error:failure.error,issues};
        return [{...calls[0],result}];
      }
      return calls.map((call,i)=>({...call,result:{id:message,status:'failed',...issues[i]}}));
    }
    if (failure.error==='read_before_edit'||failure.error==='read_required'||failure.error==='edit_before_verify')
      return calls.map(call=>({...call,result:{id:message,status:'failed',error:failure.error}}));
    const source=files.get(failure.path);
    if (calls.length!==1) return;
    const result={id:message,status:'failed',path:failure.path,error:failure.error,
      sourcePath:failure.error==='old_text_not_found'?failure.sourcePath:undefined,
      diagnostic:failure.error==='syntax_error'?failure.diagnostic:undefined,options:failure.options,
      currentLines:source===undefined || failure.options?failure.currentLines:originalLines(source,calls[0].args.oldText,
        failure.error==='old_text_not_found'?failure.hint?.oldText:undefined)};
    return [{...calls[0],result}];
  }
  const rows=store.db.prepare("SELECT id,path FROM edits WHERE message=? AND status='applied'").all(message);
  if (calls.length===1 && isBatchProposal(calls[0])) {
    if (!rows.length) return;
    const applied=new Set(rows.map(row=>row.path));
    const paths=new Set(fileOperations(calls).map(({args})=>{
      const label=String(args.path);
      const relative=unlabel(label);
      return relative && applied.has(relative) ? relative : label;
    }));
    const result={id:message,status:'done',files:[...paths].map(path=>({path,review:applied.has(path)?'applied':'unchanged'}))};
    return [{...calls[0],result}];
  }
  const results:NativeResult[]=[];
  for (const call of calls) {
    const edit=rows.find(row=>row.path===call.args.path)??rows.find(row=>row.path===unlabel(call.args.path));
    if (!edit) return;
    const result={id:String(edit.id),status:'done',review:'applied',path:String(edit.path)};
    results.push({...call,result});
  }
  return results;
}

export function validPatch(value: unknown): value is Patch {
  if (!value || typeof value !== 'object') return false;
  const {path,oldText,newText}=value as Patch;
  return typeof path==='string' && path.length>0 && path.length<=500 && isPlainText(path) &&
    typeof oldText==='string' && oldText.length>0 && typeof newText==='string' &&
    [oldText,newText].every(text=>isPlainText(text) && Buffer.byteLength(text)<=FILE_LIMIT);
}

type PatchInput = {path:string; source:string; patches:Omit<Patch,'path'>[]};

// Match every hunk against one snapshot. Inserted text never becomes an
// anchor for a later hunk, and touching ranges are allowed.
export function exactPatch({source,patches}:PatchInput) {
  // Model output often uses LF even for Windows files. Check uniqueness
  // across all line endings, then splice only at original file boundaries.
  const normalize=(text:string)=>text.replace(/\r\n?/g,'\n');
  const canonical=normalize(source);
  const positions=canonical.length===source.length ? undefined : new Uint32Array(canonical.length+1);
  if (positions) {
    for (let i=0,j=0;i<source.length;i++) {
      if (source[i]==='\r' && source[i+1]==='\n') i++;
      positions[++j]=i+1;
    }
  }
  const defaultEnding=source.match(/\r\n?|\n/)?.[0] ?? '\n';
  const ranges=patches.map(({oldText,newText})=>{
    const old=normalize(oldText);
    const at=canonical.indexOf(old);
    if (!old || at<0 || canonical.indexOf(old,at+1)>=0) throw new Problem(409,'changed');
    const start=positions?.[at] ?? at, end=positions?.[at+old.length] ?? at+old.length;
    const endings=source.slice(start,end).match(/\r\n?|\n/g) ?? [];
    const eol=endings.at(-1) ?? source.slice(end).match(/\r\n?|\n/)?.[0] ?? defaultEnding;
    let line=0;
    const text=newText.replace(/\r\n?|\n/g,()=>endings[line++] ?? eol);
    return {start,end,text};
  }).sort((a,b)=>a.start-b.start);
  let content='', offset=0;
  for (const {start,end,text} of ranges) {
    if (start<offset) throw new Problem(409,'changed');
    content+=source.slice(offset,start)+text;
    offset=end;
  }
  return {content:content+source.slice(offset)};
}

export function anchorFailure(source:string,patch:Patch,includeExcerpt=false):EditIssue|undefined {
  const text=source.replace(/\r\n?/g,'\n'),old=patch.oldText.replace(/\r\n?/g,'\n');
  const at=text.indexOf(old);
  if (at<0) {
    const options=replacementOptions(text,patch,false);
    const hint=options ? undefined : valueHint(text,patch.oldText,patch.newText);
    return {path:patch.path,error:'old_text_not_found',options,hint,
      currentLines:includeExcerpt && !options ? originalLines(source,patch.oldText,hint?.oldText) : undefined};
  }
  if (text.indexOf(old,at+1)>=0) {
    const options=replacementOptions(text,patch,true);
    return {path:patch.path,error:'old_text_not_unique',options,
      currentLines:includeExcerpt && !options ? originalLines(source,patch.oldText) : undefined};
  }
}

export function patchFile(store:Store, project:string, input:PatchInput) {
  const provider=chosenRuntime(store,project,'patch');
  const result=provider ? componentObject('patch',provider.invoke(input,FILE_LIMIT*6+64)) : exactPatch(input);
  if (Object.keys(result).length!==1) throw new Problem(422,'runtime_failed','patch');
  if ('conflict' in result && result.conflict===true) throw new Problem(409,'changed');
  const {content}=result;
  if (typeof content!=='string' || !isPlainText(content) || Buffer.byteLength(content)>FILE_LIMIT) {
    throw new Problem(422,provider?'runtime_failed':'file_large','patch');
  }
  return content;
}
