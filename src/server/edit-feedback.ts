import type { ReadTargets } from './read-targets.js';
import type { Patch } from './patches.js';

// A code sample is not a tool call. After a failed test, help the model
// distinguish the one line it described from the line actually on disk.
// Only consider a single fenced example, surrounded by exact, visible
// context. Never infer a file from a language name or from the user's text.
type ExampleHint=Patch|Pick<Patch,'path'|'oldText'>;
export function exampleChange(reply:string,selected:ReadonlyMap<string,string>,observed?:ReadTargets):ExampleHint|undefined {
  if (reply.length>16_384) return;
  const lines=reply.replace(/\r\n?/g,'\n').split('\n');
  const fences=lines.flatMap((line,i)=>/^\s*```/.test(line)?[i]:[]);
  const [start,end]=fences;
  if (fences.length!==2 || !/^```[\w.+-]*\s*$/.test(lines[start]) || lines[end].trim()!=='```') return;
  const example=lines.slice(start+1,end);
  if (example.length<3 || example.length>64 || !example[0].trim() || !example.at(-1)!.trim()) return;

  // Use only what the host already returned. Missing pages, split long
  // lines, hidden context, repeated matches and multi-line guesses fail closed.
  const sources=new Map<string,Map<number,string>>();
  for (const [path,source] of selected) {
    if (source.length>32_768) continue;
    sources.set(path,new Map(source.split(/\r\n?|\n/).map((line,i)=>[i+1,line])));
  }
  for (const [path,target] of observed??[]) {
    if (selected.has(path)) continue;
    const page=new Map<number,string>();
    for (const {line,column,text} of target.fragments) {
      if (column===1 && text.length<1024) page.set(line,text);
    }
    sources.set(path,page);
  }
  let match:ExampleHint|undefined;
  for (const [path,page] of sources) {
    for (const [line,first] of page) {
      if (first!==example[0] || page.get(line+example.length-1)!==example.at(-1)) continue;
      let change:ExampleHint|undefined;
      let unchanged=true;
      for (let i=1;i<example.length-1;i++) {
        const oldText=page.get(line+i);
        if (oldText===example[i]) continue;
        unchanged=false;
        if (change || !oldText?.trim() || !example[i].trim()) {change=undefined;break;}
        change={path,oldText,newText:example[i]};
      }
      // A repeated example occasionally contains an off-by-one error.
      // Point to the original line only. Never invent a replacement.
      if (unchanged) {
        const offsets=example.slice(1,-1).filter(s=>/[\w)\]]\s*[+-]\s*1\b/.test(s));
        if (offsets.length===1) change={path,oldText:offsets[0]};
      }
      if (!change) continue;
      if (match || Buffer.byteLength(JSON.stringify(change))>1200) return;
      let occurrences=0;
      for (const text of page.values()) {
        if (text.includes(change.oldText) && (++occurrences>1 || text.indexOf(change.oldText)!==text.lastIndexOf(change.oldText))) return;
      }
      match=change;
    }
  }
  return match;
}
