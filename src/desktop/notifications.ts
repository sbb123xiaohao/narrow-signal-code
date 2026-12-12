import { app, Notification, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { NativeReminders } from '../server/reminders.js';

const appIdentity='dev.nuvora.code';
const activator='{86E1B2A3-E013-43E3-ABF4-58244C63B5F4}';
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
  if(process.platform==='win32'){
    app.setAppUserModelId(appIdentity);
    app.setToastActivatorCLSID(activator);
  }
  const prepare=()=>{
    if(process.platform!=='win32'||shortcut)return true;
    const exe=app.getPath('exe');
    const folder=path.join(app.getPath('appData'),'Microsoft','Windows','Start Menu','Programs');
    const icon=app.isPackaged ? path.join(process.resourcesPath,'narrow-signal.ico') : path.join(app.getAppPath(),'static','icon.ico');
    try {
      fs.mkdirSync(folder,{recursive:true});
      shortcut=shell.writeShortcutLink(path.join(folder,'Narrow Signal Reminders.lnk'),'create',{
        target:exe,cwd:path.dirname(exe),description:'Narrow Signal reminders',
        icon:fs.existsSync(icon)?icon:exe,iconIndex:0,
        args:app.isPackaged?'':'"'+app.getAppPath()+'"',
        appUserModelId:appIdentity,toastActivatorClsid:activator,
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
