import { app, Notification, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { NativeReminders } from '../server/reminders.js';
import { appIdentity, toastActivator } from './windows-identity.js';

function shorten(value:string) {
  const line=value.replace(/\s+/g,' ').trim();
  if(Buffer.byteLength(line)<=72)return line;
  let result='',size=0;
  for(const char of line){
    size+=Buffer.byteLength(char);
    if(size>69)break;
    result+=char;
  }
  return result+'…';
}

export function desktopNotifications(focus:()=>void):NativeReminders {
  let shortcut=false;
  const visible=new Set<Notification>();
  const prepare=()=>{
    if(process.platform!=='win32'||shortcut)return true;
    const exe=app.getPath('exe');
    const folder=path.join(app.getPath('appData'),'Microsoft','Windows','Start Menu','Programs');
    const icon=app.isPackaged ? path.join(process.resourcesPath,'narrow-signal.ico') : path.join(app.getAppPath(),'static','icon.ico');
    try {
      fs.mkdirSync(folder,{recursive:true});
      // Electron validates <productName>.lnk when registering toast activation.
      const link=path.join(folder,app.getName()+'.lnk');
      const exists=fs.existsSync(link);
      if(exists && shell.readShortcutLink(link).target.toLowerCase()!==exe.toLowerCase())return false;
      shortcut=shell.writeShortcutLink(link,exists?'update':'create',{
        target:exe,cwd:path.dirname(exe),description:app.getName(),
        icon:fs.existsSync(icon)?icon:exe,iconIndex:0,
        args:app.isPackaged?'':'"'+app.getAppPath()+'"',
        appUserModelId:appIdentity,toastActivatorClsid:toastActivator,
      });
      return shortcut;
    } catch {return false;}
  };

  return {
    supported:()=>Notification.isSupported(),
    prepare,
    notify:async (core,due)=>{
      if(!prepare())return false;
      const zh=app.getLocale().startsWith('zh');
      const scope=core==='daily'?(zh?'日常':'Daily'):(zh?'工作':'Work');
      const body=due.map(item=>shorten(core==='daily'?item.title:item.projectName+' · '+item.title)).join('\n');
      const notification=new Notification({title:'Narrow Signal · '+scope,body});
      return new Promise(resolve=>{
        const settle=(sent:boolean)=>{clearTimeout(timer);resolve(sent);};
        const timer=setTimeout(()=>{visible.delete(notification);settle(false);},3500);
        timer.unref();
        visible.add(notification);
        notification.once('show',()=>settle(true));
        notification.once('failed',()=>{visible.delete(notification);settle(false);});
        notification.once('close',()=>{visible.delete(notification);settle(false);});
        notification.once('click',()=>{visible.delete(notification);focus();});
        if(visible.size>12)visible.delete(visible.values().next().value!);
        try{notification.show();}catch{visible.delete(notification);settle(false);}
      });
    },
  };
}
