export type GitFile = {path:string; code:string; staged:boolean; changed:boolean; untracked:boolean; conflict:boolean};
export type WorktreeInfo = {root:string;branch:string;head:string;locked:boolean;missing:boolean;current:boolean;id?:string;base?:string};
export type GitSnapshot = {
  branch:string; head:string; version:string; operation:string; branches:string[];
  changes:GitFile[]; history:{id:string;subject:string}[]; worktrees:WorktreeInfo[];
};
export type GitPreview = {
  diff:string; truncated:boolean; source?:string; base?:string; dirty?:boolean; ignored?:boolean;
  canMerge?:boolean; canRemove?:boolean; files?:string[]; version?:string;
};
