import { For, createMemo } from 'solid-js';
import { ChevronRight, FileCode2, Folder } from 'lucide-solid';
import type { FileEntry } from '../shared/contracts.js';
import { size } from '../web/ui.js';

interface Branch { name: string; path: string; folders: Map<string, Branch>; files: FileEntry[] }
export function FileTree(props: { files: FileEntry[]; filter: string; open: (path: string) => void }) {
  const tree = createMemo(() => {
    const root: Branch = {name:'',path:'',folders:new Map(),files:[]};
    const query = props.filter.trim().toLocaleLowerCase();
    for (const file of props.files) {
      if (query && !file.path.toLocaleLowerCase().includes(query)) continue;
      const parts = file.path.split('/');
      let parent = root;
      for (const name of parts.slice(0,-1)) {
        let folder = parent.folders.get(name);
        if (!folder) {
          folder = {name,path:parent.path ? parent.path+'/'+name : name,folders:new Map(),files:[]};
          parent.folders.set(name,folder);
        }
        parent = folder;
      }
      parent.files.push(file);
    }
    return root;
  });
  const Rows = (row: { branch: Branch }) => <>
    <For each={Array.from(row.branch.folders.values()).sort((a,b)=>a.name.localeCompare(b.name))}>{folder =>
      <details class="file-folder" open>
        <summary title={folder.path}><ChevronRight size={12} /><Folder size={14} /><span>{folder.name}</span></summary>
        <div class="file-children"><Rows branch={folder} /></div>
      </details>
    }</For>
    <For each={row.branch.files.slice().sort((a,b)=>a.path.localeCompare(b.path))}>{file =>
      <button type="button" class="file-row" title={file.path} onClick={()=>props.open(file.path)}>
        <FileCode2 size={14} /><span>{file.path.split('/').pop()}</span><small>{size(file.bytes)}</small>
      </button>
    }</For>
  </>;
  return <div class="file-tree"><Rows branch={tree()} /></div>;
}
