export interface SourceLocation {
  path: string;
  line?: number;
  column?: number;
  version?: string;
}
export interface SourceDocument {
  text: string;
  bytes: number;
  version: string;
  canAttach: boolean;
}

// Keep offsets in UTF-16 so a tool's column can be used directly. A trailing
// newline does not introduce a synthetic line. Empty files have no lines.
export function indexSource(source:string) {
  const text=source.replace(/\r\n?/g,'\n');
  const end=text.endsWith('\n') ? text.length-1 : text.length;
  let count=text.length?1:0;
  for (let i=0;i<end;i++) if(text.charCodeAt(i)===10) count++;
  const starts=new Uint32Array(count);
  for (let i=0,line=1;i<end;i++) if(text.charCodeAt(i)===10) starts[line++]=i+1;
  function at(offset:number) {
    let low=0,high=count;
    while(low<high) {
      const mid=(low+high)>>>1;
      if(starts[mid]<=offset)low=mid+1;
      else high=mid;
    }
    return {line:low,column:offset-(starts[low-1]??0)+1};
  }
  function line(number:number) {
    if(number<1||number>count)return '';
    return text.slice(starts[number-1],number<count?starts[number]-1:end);
  }
  // Literal search only. Store offsets, never a DOM node or a copied line
  // for each match in a large generated file.
  function find(query:string) {
    if(!query || !text)return new Uint32Array();
    const pattern=new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'giu');
    const offsets=new Uint32Array(Math.floor(text.length/query.length));
    let n=0;
    while(pattern.test(text))offsets[n++]=pattern.lastIndex-query.length;
    return offsets.subarray(0,n);
  }
  return {count,line,at,find};
}
