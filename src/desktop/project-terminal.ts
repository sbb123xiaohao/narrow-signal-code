import { spawn } from 'node:child_process';
import { constants, accessSync } from 'node:fs';
import path from 'node:path';
import { Problem } from '../shared/contracts.js';

function launch(executable:string, args:string[], cwd:string, windowsVerbatimArguments=false) {
  return new Promise<void>((resolve,reject)=>{
    const child=spawn(executable,args,{cwd,stdio:'ignore',detached:true,windowsVerbatimArguments});
    child.once('error',reject);
    child.once('spawn',()=>{child.unref();resolve();});
  });
}

function linuxTerminal(root:string): [string,string[]] | undefined {
  const candidates: [string,string[]][] = [
    ['/usr/bin/gnome-terminal',['--working-directory',root]],
    ['/usr/bin/konsole',['--workdir',root]],
    ['/usr/bin/xfce4-terminal',['--working-directory',root]],
    ['/usr/bin/x-terminal-emulator',[]],
    ['/usr/bin/xterm',[]],
  ];
  return candidates.find(([executable])=>{
    try {accessSync(executable,constants.X_OK);return true;}
    catch{return false;}
  });
}

export async function openProjectTerminal(root:string) {
  try {
    if(process.platform==='darwin')return await launch('/usr/bin/open',['-a','Terminal',root],root);
    if(process.platform==='win32'){
      const system=process.env.SystemRoot??'C:\\Windows';
      const cmd=path.join(system,'System32','cmd.exe');
      return await launch(cmd,['/d','/s','/c','start "" "%SystemRoot%\\System32\\cmd.exe" /d'],root,true);
    }
    const terminal=process.platform==='linux'&&(process.env.DISPLAY||process.env.WAYLAND_DISPLAY)&&linuxTerminal(root);
    if(terminal)return await launch(...terminal,root);
  }catch{/* The desktop translates terminal discovery and launch failures. */}
  throw new Problem(409,'terminal_unavailable');
}
