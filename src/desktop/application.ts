import { attachWindowController, windowOptions } from './window-controller.js';
import { app, BrowserWindow, dialog, Menu, powerMonitor, safeStorage, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../server/http.js';
import { desktopNotifications } from './notifications.js';
import { desktopStartup } from './startup.js';
import { nativeScheduler } from './scheduler.js';
import { desktopModelVault } from './model-vault.js';
import { scheduleTick, workspaceHome } from '../server/schedule-tick.js';
import { updateControl } from '../server/update-control.js';
import type { ReleaseManager } from '../server/releases.js';
import { openWorkspace } from '../server/workspace-runtime.js';
import { workspaceSchemas } from '../server/workspace-backups.js';
import { workspaceSchemaVersion } from '../server/workspace-schema.js';
import { Problem } from '../shared/contracts.js';
import type { DesktopTrial } from './release-startup.js';
import { openProjectTerminal } from './project-terminal.js';
import { desktopShortcutPreferences } from './shortcut-preferences.js';
import { desktopPet } from './desktop-pet.js';
import { desktopUpdates } from './updates.js';

export async function startDesktop(releases: ReleaseManager, trial?:DesktopTrial, bundledSchema=workspaceSchemaVersion) {
  const scheduled=process.argv.includes('--schedule-tick');
  const scheduledHome=scheduled&&process.argv.find(arg=>arg.startsWith('--schedule-home='))?.slice('--schedule-home='.length);
  const workspace=trial?.lease.dir??(scheduledHome&&path.isAbsolute(scheduledHome)?scheduledHome:workspaceHome());
  const vault=desktopModelVault(app.getPath('userData'),workspace);
  const chatGptProtection = process.platform==='win32' && safeStorage.isEncryptionAvailable() ? {
    encrypt: (text: string) => safeStorage.encryptString(text).toString('base64'),
    decrypt: (text: string) => safeStorage.decryptString(Buffer.from(text,'base64')),
  } : undefined;
  let service:Awaited<ReturnType<typeof startServer>>|undefined;
  let opening:Promise<void>|undefined;
  let main:BrowserWindow|null=null;
  const destroyWindow=()=>main?.destroy();
  let quitting=false;
  let foreground=!scheduled;
  let healthy=!trial;
  let autoPoll:ReturnType<typeof setInterval>|undefined;
  const signedUpdates=updateControl(releases,rollback=>{
    const args=process.argv.slice(1).filter(arg => !/^--(?:rollback-release|schedule-tick|schedule-home=)/.test(arg));
    app.relaunch({args:rollback?[...args,'--rollback-release']:args});
    app.quit();
  },rollback=>{
    if(!rollback)return;
    const previous=releases.previous();
    const schema=previous?releases.schemaFor(previous):bundledSchema;
    if(workspaceSchemas(workspace).some(value=>value!==null&&value>schema))
      throw new Problem(409,'update_schema');
  });
  const updater=desktopUpdates(signedUpdates,url=>shell.openExternal(url));
  const backgroundError=(error:unknown)=>console.error('Narrow Signal background task failed',error instanceof Error?error.message:'');
  const pet = desktopPet(app.getPath('userData'), () => {
    if (!main && !opening) { void show(true).catch(backgroundError); return; }
    void show().then(() => main?.webContents.send('desktop-pet:open-chat')).catch(backgroundError);
  }, backgroundError);
  const show=(companion = false)=>{
    foreground=true;
    return opening??=openWindow(companion).finally(()=>{opening=undefined;});
  };

  async function openWindow(companion: boolean) {
    if(main){if(main.isMinimized())main.restore();main.show();main.focus();return;}
    if(!service) {
      const portFile=path.join(app.getPath('userData'),'workspace-port');
      let port=4179;
      try {const n=Number(fs.readFileSync(portFile,'utf8'));if(Number.isInteger(n)&&n>=1024&&n<=65535)port=n;} catch {}
      const pickDirectory=async()=>{
        const result=await dialog.showOpenDialog({properties:['openDirectory']});
        return result.canceled?undefined:result.filePaths[0];
      };
      const nativeReminders=desktopNotifications(()=>{void show().catch(backgroundError);});
      const platform=process.platform;
      const image=platform==='linux'&&app.isPackaged&&process.env.APPIMAGE;
      const executable=image&&path.isAbsolute(image)?image:app.getPath('exe');
      const scheduler=platform==='linux'||platform==='win32'||platform==='darwin'
        ?nativeScheduler({platform,home:app.getPath('home'),data:workspace,executable,
          arguments:app.isPackaged?[]:[app.getAppPath()],env:process.env,uid:process.getuid?.()}):undefined;
      const desktopShortcuts=desktopShortcutPreferences(app.getPath('userData'));
      const options={dir:workspace,desktopShortcuts,pickDirectory,openTerminal:openProjectTerminal,nativeReminders,nativeStartup:desktopStartup(),
        nativeScheduler:scheduler,modelVault:vault,updater,sourceDownloads:!app.isPackaged,workspaceLease:trial?.lease,deferWork:!healthy,
        chatGptProtection,openExternal:(url:string)=>shell.openExternal(url)};
      try {service=await startServer({port,...options});}
      catch(e){if((e as NodeJS.ErrnoException).code!=='EADDRINUSE')throw e;service=await startServer(options);}
      fs.mkdirSync(path.dirname(portFile),{recursive:true});
      fs.writeFileSync(portFile,new URL(service.address).port,{mode:0o600});
    }
    main=new BrowserWindow({icon:fileURLToPath(new URL('../public/icon.png',import.meta.url)),title:'Narrow Signal',
      width:1390,height:900,minWidth:440,minHeight:510,backgroundColor:'#ffffff',show:healthy,
      ...windowOptions(process.platform)});
    Menu.setApplicationMenu(null);
    const origin=service.address;
    attachWindowController(main,origin);
    pet.attach(main, origin);
    main.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    main.webContents.on('will-navigate',(e,url)=>{if(new URL(url).origin!==origin)e.preventDefault();});
    main.webContents.session.setPermissionRequestHandler((_wc,_permission,callback)=>callback(false));
    main.on('closed',()=>{main=null;});
    await main.loadURL(new URL(companion ? '/workbench.html?core=daily&companion=1' : '/workbench.html?core=work',origin).href);
    if(trial&&!healthy){
      await Promise.all(['work','daily'].map(async core=>{
        const reply=await fetch(origin+'/api/bootstrap',{signal:AbortSignal.timeout(6_000),
          headers:{'X-Nuvora-Client':'workspace','X-Nuvora-Core':core}});
        if(!reply.ok)throw Error('The '+core+' workspace failed its startup check.');
        const state=await reply.json();
        const awaitingProject=core==='work'&&state.project===null&&Array.isArray(state.sessions)&&state.sessions.length===0;
        if(state.core!==core||state.version!==trial.version||(!state.sessions?.length&&!awaitingProject))
          throw Error('Invalid startup response from the '+core+' workspace.');
      }));
      trial.ready();
      healthy=true;
      service.beginWork();
      main.show();
    }
    pet.start();
  }
  const resume=()=>{void service?.checkReminders();void service?.checkSchedules();};
  const second = (_event:Electron.Event,args:string[])=>{
    if(!args.includes('--schedule-tick'))void show().catch(backgroundError);
  };
  const activate = ()=>{if(foreground)void show().catch(backgroundError);};
  const noWindows = ()=>{if(!quitting&&process.platform!=='darwin')app.quit();};
  const beforeQuit = (event:Electron.Event)=>{
    clearInterval(autoPoll);
    if(service&&!quitting){
      event.preventDefault();quitting=true;
      pet.dispose();
      service.close().finally(()=>{trial?.lease.close();app.quit();});
    }else trial?.lease.close();
  };
  app.on('second-instance',second);
  app.on('activate',activate);
  try {
    if(scheduled){
      if(trial&&!healthy){
        (await openWorkspace(workspace,trial.lease)).close();
        trial.ready();
        healthy=true;
      }
      await scheduleTick(workspace,desktopNotifications(()=>{void show().catch(backgroundError);}),vault,trial?.lease,chatGptProtection).catch(backgroundError);
      if(!foreground){pet.dispose();trial?.lease.close();app.quit();return;}
      await opening;
    }else await show();
    powerMonitor.on('resume',resume);
    app.on('window-all-closed',noWindows);
    app.on('before-quit',beforeQuit);
    if(releases.status().configured){
      const check=()=>void (releases.status().automatic?releases.automatic():releases.check()).catch(()=>{});
      setTimeout(check,12_000).unref();
      autoPoll=setInterval(check,6*60*60_000);
      autoPoll.unref();
    }
  }catch(error){
    app.off('second-instance',second);
    app.off('activate',activate);
    pet.dispose();
    destroyWindow();
    await service?.close();
    if(healthy)trial?.lease.close();
    throw error;
  }
}
