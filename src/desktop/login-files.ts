import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { LoginStartupStatus } from '../shared/contracts.js';

const label='dev.nuvora.code';
const controls=/[\u0000-\u001f\u007f]/;
const xml=(value:string)=>value.replace(/[&<>]/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[char]!));

function desktopArgument(value:string) {
  // The desktop entry string escapes are decoded before the Exec argument quoting.
  const quoted=value.replace(/["\\$\x60]/g,char=>'\\'+char).replace(/%/g,'%%');
  return '"'+quoted.replace(/\\/g,'\\\\')+'"';
}

export function loginFile(platform:'linux'|'darwin',home:string,executable:string,args:string[],configHome?:string) {
  const arguments_=[executable,...args];
  if(!path.isAbsolute(executable)||arguments_.some(value=>controls.test(value))||
    (platform==='linux'&&executable.includes('=')))return undefined;
  if(platform==='linux'){
    const config=configHome&&path.isAbsolute(configHome)?configHome:path.join(home,'.config');
    return {
      file:path.join(config,'autostart',label+'.desktop'),
      content:['[Desktop Entry]','Type=Application','Name=Narrow Signal','Terminal=false',
        // Keep the first word resolvable before the desktop expands field escapes in paths.
        'Exec=env '+arguments_.map(desktopArgument).join(' '),''].join('\n'),
    };
  }
  const argv=arguments_.map(value=>'    <string>'+xml(value)+'</string>').join('\n');
  const content=[
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><dict>',
    '  <key>Label</key><string>'+label+'</string>',
    '  <key>ProgramArguments</key><array>',argv,'  </array>',
    '  <key>RunAtLoad</key><true/>','  <key>LimitLoadToSessionType</key><string>Aqua</string>',
    '</dict></plist>','',
  ].join('\n');
  return {file:path.join(home,'Library','LaunchAgents',label+'.plist'),content};
}

export function manageLoginFile(entry:{file:string;content:string}) {
  const {file,content}=entry;
  function status():LoginStartupStatus {
    const info=fs.lstatSync(file,{throwIfNoEntry:false});
    if(!info)return {supported:true,enabled:false};
    if(!info.isFile()||info.size>16_384)return {supported:true,enabled:true,needsUpdate:true};
    const stored=fs.readFileSync(file,'utf8');
    if(file.endsWith('.desktop')&&/^(Hidden=true|X-GNOME-Autostart-enabled=false)\s*$/im.test(stored)) {
      return {supported:true,enabled:false};
    }
    return {supported:true,enabled:true,needsUpdate:stored!==content};
  }
  return {
    status,
    setEnabled(enabled:boolean) {
      if(!enabled){
        try {fs.unlinkSync(file);}
        catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
      }else{
        fs.mkdirSync(path.dirname(file),{recursive:true});
        const temp=file+'.'+randomUUID()+'.tmp';
        try{
          fs.writeFileSync(temp,content,{mode:0o600,flag:'wx'});
          fs.renameSync(temp,file);
        }finally{fs.rmSync(temp,{force:true});}
      }
      return status();
    },
  };
}
