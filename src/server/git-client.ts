import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {Problem} from '../shared/contracts.js';
import type {GitFile, GitPreview} from '../shared/git.js';
import {digest, workspaceRoot} from './files.js';
import {excerpt} from './context-memory.js';

function executable(root:string){
  // Never search the project's working directory for git.exe on Windows.
  const name=process.platform==='win32'?'git.exe':'git';
  const directories=(process.env.PATH??'').split(path.delimiter);
  if(process.platform==='win32'){
    for(const prefix of [process.env.ProgramFiles,process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA,'Programs')])
      if(prefix) directories.push(path.join(prefix,'Git','cmd'));
  } else directories.push('/usr/bin','/usr/local/bin','/opt/homebrew/bin');
  for(const dir of directories) {
    if(!path.isAbsolute(dir)) continue;
    try {
      const file=path.join(dir,name),relative=path.relative(root,fs.realpathSync.native(file));
      if (!relative.startsWith('..'+path.sep) && !path.isAbsolute(relative)) continue;
      if(!fs.statSync(file).isFile()) continue;
      fs.accessSync(file,fs.constants.X_OK);
      return file;
    } catch { /* try the next installation */ }
  }
  throw new Problem(409,'git_unavailable');
}

const envForGit=()=>{
  const env:NodeJS.ProcessEnv={};
  for(const key of ['PATH','HOME','USERPROFILE','HOMEDRIVE','HOMEPATH','SystemRoot','TEMP','TMP','TMPDIR','LOCALAPPDATA','APPDATA',
    'ProgramFiles','ProgramFiles(x86)','COMSPEC','PATHEXT','XDG_CONFIG_HOME','LANG','LC_ALL','SSH_AUTH_SOCK','GNUPGHOME']){
    if(process.env[key]) env[key]=process.env[key];
  }
  return {...env,GIT_TERMINAL_PROMPT:'0',GIT_NO_LAZY_FETCH:'1',GIT_OPTIONAL_LOCKS:'0',GIT_LITERAL_PATHSPECS:'1',GCM_INTERACTIVE:'Never'};
};

export const oid=(value:string)=>/^(?:[\da-f]{40}|[\da-f]{64})$/.test(value);
export const samePath=(a:string,b:string)=>path.relative(path.resolve(a),path.resolve(b))==='';
export const nulList=(value:string)=>value.split('\0').filter(Boolean);
export const diffFlags=['--no-ext-diff','--no-textconv','--no-color','--no-renames','--no-relative'];
export function preview(diff:string):GitPreview {
  const text=excerpt(diff,160000);
  return {diff:text,truncated:text!==diff};
}

// Only fixed command templates below are reachable from a trusted local Git
// action. No shell, raw git arguments, remote operation or arbitrary cwd API.
export class GitClient{
  private executable:string;
  gitDir='';
  common='';
  readonly root:string;
  private signal:AbortSignal;
  constructor(root:string,signal:AbortSignal) {
    root=workspaceRoot(root);
    this.root=root;
    this.signal=signal;
    if(!path.isAbsolute(root)||!samePath(fs.realpathSync.native(root),root) || path.parse(root).root===root)
      throw new Problem(400,'git_root');
    this.executable=executable(root);
  }
  run(args:string[],allowed:number[]=[],limit=4*1024*1024):Promise<string>{
    this.signal.throwIfAborted();
    const flags=['--no-pager','-c','core.fsmonitor=false','-c','submodule.recurse=false','-c','color.ui=false',
      '-c','log.showSignature=false','-c','maintenance.auto=false','-c','gc.auto=0'];
    return new Promise((resolve,reject)=>{
      const child=execFile(this.executable,[...flags,...args],{cwd:this.root,env:envForGit(),windowsHide:true,
        encoding:'buffer',timeout:30000,maxBuffer:limit,signal:this.signal},(error,stdout,stderr)=>{
        if(this.signal.aborted) return reject(new Problem(409,'tool_cancelled'));
        if(error && !allowed.includes(Number(error.code))){
          if(error.killed || String(error.code)==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
            return reject(new Problem(413,'git_limit'));
          const reason=stderr.toString('utf8').replace(/[\x00-\x08\x0b-\x1f]/g,' ').trim().slice(0,600);
          return reject(new Problem(409,'git_failed',reason));
        }
        try {resolve(new TextDecoder('utf-8',{fatal:true}).decode(stdout));}
        catch { reject(new Problem(409,'git_encoding')); }
      });
      child.stdin?.end();
    });
  }
  async verify(){
    const marker=fs.lstatSync(path.join(this.root,'.git'),{throwIfNoEntry:false});
    if(!marker || (!marker.isDirectory()&&!marker.isFile())) throw new Problem(409,'git_root');
    const parts=(await this.run(['rev-parse','--path-format=absolute','--show-toplevel','--absolute-git-dir','--git-common-dir'])).trimEnd().split(/\r?\n/);
    if(parts.length!==3||!samePath(parts[0],this.root)||!parts.every(item=>path.isAbsolute(item)))
      throw new Problem(409,'git_root');
    this.gitDir=fs.realpathSync.native(parts[1]);
    this.common=fs.realpathSync.native(parts[2]);
    if(marker.isDirectory() && !samePath(this.gitDir,path.join(this.root,'.git'))) throw new Problem(409,'git_root');
    return this;
  }
  async identity(){
    const branch=(await this.run(['symbolic-ref','-q','--short','HEAD'],[1])).trim();
    const head=(await this.run(['rev-parse','--verify','--quiet','HEAD'],[1])).trim();
    if((head && !oid(head))||(!branch && !head)) throw new Problem(409,'git_root');
    return {branch,head};
  }
  async state(){
    const {head,branch}=await this.identity();
    const operation=['MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','rebase-apply','rebase-merge','sequencer','BISECT_LOG','index.lock']
      .find(name=>fs.existsSync(path.join(this.gitDir,name)))??'';
    const raw=await this.run(['status','--porcelain=v1','-z','--no-renames','--untracked-files=all','--ignore-submodules=none']);
    const changes:GitFile[]=nulList(raw).map(item=>{
      const code=item.slice(0,2),name=item.slice(3);
      if(item[2]!==' '||!name||code.includes('R')||code.includes('C')||name.split('/').some(c=>c==='..'||c.toLowerCase()==='.git')||
        path.isAbsolute(name)||process.platform==='win32'&&/[\\:]/.test(name)) throw new Problem(409,'git_encoding');
      return {path:name,code,staged:!['?',' '].includes(code[0]),changed:code[1]!==' ',untracked:code==='??',
        conflict:code.includes('U')||code==='AA'||code==='DD'};
    });
    if(changes.length>6000) throw new Problem(413,'git_limit');
    const index=await this.run(['diff','--cached','--raw','--no-abbrev','-z',...diffFlags]);
    const stats=changes.map(file=>{
      const st=fs.lstatSync(path.join(this.root,file.path),{bigint:true,throwIfNoEntry:false});
      return st?[st.dev,st.ino,st.size,st.mtimeNs,st.ctimeNs].map(String):null;
    });
    const version=digest(JSON.stringify([this.root,this.gitDir,head,branch,raw,index,stats,operation]));
    return {head,branch,changes,operation,version};
  }
  async branches(){
    return (await this.run(['for-each-ref','--format=%(refname:strip=2)','refs/heads/'])).split(/\r?\n/).filter(Boolean);
  }
  async history(head:string){
    if (!head) return [];
    const fields=(await this.run(['log','-20','-z','--no-show-signature','--format=%H%x00%s',head,'--'])).split('\0');
    const rows=[];
    for(let i=0;i+1<fields.length;i+=2) if(oid(fields[i])) rows.push({id:fields[i],subject:fields[i+1].slice(0,400)});
    return rows;
  }
  async checkBranch(branch:string) {
    if(!branch || /^[-@]/.test(branch) || /[\x00-\x20\x7f]/.test(branch)||branch.length>128 || branch==='HEAD') throw new Problem(400,'git_branch');
    if ((await this.run(['check-ref-format','--branch',branch],[1,128])).trim()!==branch) throw new Problem(400,'git_branch');
  }
}
