import { app } from 'electron';
import path from 'node:path';
import type { LoginStartupStatus } from '../shared/contracts.js';
import { loginFile, manageLoginFile } from './login-files.js';

export function desktopStartup() {
  const exe=app.getPath('exe');
  const appArgs=app.isPackaged?[]:[app.getAppPath()];
  if(process.platform==='win32'){
    const name='dev.nuvora.code';
    const options={path:exe,args:appArgs.map(arg=>'"'+arg+'"')};
    function status():LoginStartupStatus {
      const ownItem=(items:Electron.LaunchItems[])=>items.find(item=>item.scope==='user'&&item.name===name);
      const current=ownItem(app.getLoginItemSettings(options).launchItems);
      // Electron 44.9's lookup can split an unquoted executable path on spaces.
      const own=current??(/\s/.test(exe)?ownItem(app.getLoginItemSettings({...options,path:'"'+exe+'"'}).launchItems):undefined);
      return {supported:true,enabled:own?.enabled??false};
    }
    return {
      status,
      setEnabled(enabled:boolean) {
        app.setLoginItemSettings({...options,name,openAtLogin:enabled,enabled});
        return status();
      },
    };
  }
  if(process.platform==='darwin'||process.platform==='linux'){
    const image=process.platform==='linux'&&app.isPackaged&&process.env.APPIMAGE;
    const target=image&&path.isAbsolute(image)?image:exe;
    const entry=loginFile(process.platform,app.getPath('home'),target,appArgs,process.env.XDG_CONFIG_HOME);
    if(entry)return manageLoginFile(entry);
  }
}
