import { Problem } from '../shared/contracts.js';
import { FILE_LIMIT } from './files.js';
import { chosenRuntime, componentObject } from './runtime-components.js';
import type { Store } from './store.js';

export interface Patch {path:string; oldText:string; newText:string}
export function validPatch(value: unknown): value is Patch {
  if (!value || typeof value !== 'object') return false;
  const {path,oldText,newText}=value as Patch;
  return typeof path==='string' && path.length>0 && path.length<=500 &&
    typeof oldText==='string' && oldText.length>0 && typeof newText==='string' &&
    [oldText,newText].every(text=>!text.includes('\0') && Buffer.byteLength(text)<=FILE_LIMIT);
}

type PatchInput = {path:string; source:string; patches:Omit<Patch,'path'>[]};

// Match every hunk against one snapshot. Inserted text never becomes an
// anchor for a later hunk, and touching ranges are allowed.
export function exactPatch({source,patches}:PatchInput) {
  const eol=source.match(/\r\n|\n|\r/)?.[0] ?? '\n';
  const normalize=(text:string)=>text.replace(/\r\n?|\n/g,eol);
  const ranges=patches.map(({oldText,newText})=>{
    const original=normalize(oldText);
    const old=source.includes(original) ? original : oldText;
    const start=source.indexOf(old);
    if (start<0 || source.indexOf(old,start+1)>=0) throw new Problem(409,'changed');
    return {start,end:start+old.length,text:normalize(newText)};
  }).sort((a,b)=>a.start-b.start);
  let content='', offset=0;
  for (const {start,end,text} of ranges) {
    if (start<offset) throw new Problem(409,'changed');
    content+=source.slice(offset,start)+text;
    offset=end;
  }
  return {content:content+source.slice(offset)};
}

export function patchFile(store:Store, project:string, input:PatchInput) {
  const provider=chosenRuntime(store,project,'patch');
  const result=provider ? componentObject('patch',provider.invoke(input,FILE_LIMIT*6+64)) : exactPatch(input);
  if (Object.keys(result).length!==1) throw new Problem(422,'runtime_failed','patch');
  if ('conflict' in result && result.conflict===true) throw new Problem(409,'changed');
  const {content}=result;
  if (typeof content!=='string' || content.includes('\0') || Buffer.byteLength(content)>FILE_LIMIT) {
    throw new Problem(422,provider?'runtime_failed':'file_large','patch');
  }
  return content;
}
