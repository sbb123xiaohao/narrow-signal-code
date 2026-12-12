import type { BrowserWindow, BrowserWindowConstructorOptions, IpcMainEvent } from 'electron';
import { fileURLToPath } from 'node:url';

export function windowOptions(platform: NodeJS.Platform): BrowserWindowConstructorOptions {
  return {
    frame:false, titleBarStyle:'hidden', resizable:true,
    ...(platform==='win32' ? {titleBarOverlay:{color:'#00000000',symbolColor:'#505050',height:52}, thickFrame:true} : {}),
    webPreferences:{contextIsolation:true,sandbox:true,nodeIntegration:false,autoplayPolicy:'no-user-gesture-required',
      preload:fileURLToPath(new URL('./window-preload.cjs',import.meta.url)),
      additionalArguments:process.argv.includes('--safe-titlebar')?['--nuvora-safe-titlebar']:[]}
  };
}
export function attachWindowController(win: BrowserWindow, origin: string) {
  if(process.platform==='darwin')win.setWindowButtonVisibility(false);
  const contents=win.webContents;
  contents.on('will-frame-navigate',event=>{
    if(!event.isMainFrame && ![origin+'/titlebar-widget.html', origin+'/component-widget.html'].includes(event.url))event.preventDefault();
  });
  const trusted=(event:IpcMainEvent)=>{
    const frame=event.senderFrame;
    if(!frame || frame!==contents.mainFrame)return false;
    const url=URL.parse(frame.url);
    return url?.origin===origin;
  };
  const publish=()=>{
    if(win.isDestroyed() || contents.isDestroyed())return;
    contents.send('window:state',{
      maximized:win.isMaximized(), fullscreen:win.isFullScreen(),
      minimized:win.isMinimized(), focused:win.isFocused()
    });
  };
  win.on('maximize',publish);
  win.on('unmaximize',publish);
  let introWantsFullscreen = false;
  let introOwnsFullscreen = false;
  let introEntering = false;
  function finishIntroFullscreen() {
    introWantsFullscreen = false;
    if (introOwnsFullscreen && !introEntering) {
      introOwnsFullscreen = false;
      win.setFullScreen(false);
    }
  }
  win.on('enter-full-screen',()=>{
    if(introEntering){
      introEntering=false;
      if(!introWantsFullscreen)finishIntroFullscreen();
    }
    publish();
  });
  win.on('leave-full-screen',()=>{
    introEntering=false;
    introOwnsFullscreen=false;
    publish();
  });
  contents.on('did-start-navigation',(_event,_url,isInPlace,isMainFrame)=>{
    if(isMainFrame&&!isInPlace)finishIntroFullscreen();
  });
  contents.ipc.on('window:intro-fullscreen',(event,active:unknown)=>{
    if(!trusted(event)||typeof active!=='boolean')return;
    if(!active){finishIntroFullscreen();return;}
    introWantsFullscreen=true;
    if(win.isFullScreen()||introEntering)return;
    introOwnsFullscreen=true;
    introEntering=true;
    win.setFullScreen(true);
  });
  win.on('restore',publish);
  win.on('minimize',publish);
  win.on('focus',publish);
  win.on('blur',publish);
  contents.ipc.on('window:observe',event=>{if(trusted(event))publish();});
  contents.ipc.on('window:command',(event,cmd:unknown)=>{
    if(!trusted(event))return;
    switch(cmd){
      case 'minimize': win.minimize(); break;
      case 'maximize': if(win.isMaximized())win.unmaximize();else win.maximize(); break;
      case 'fullscreen': win.setFullScreen(!win.isFullScreen()); break;
      case 'close': win.close(); break;
    }
  });
  contents.ipc.on('window:appearance',(event,color:unknown,height:unknown)=>{
    if(process.platform==='win32' && trusted(event) && typeof color==='string' && /^#[\da-f]{6}$/i.test(color) &&
       typeof height==='number' && Number.isInteger(height) && height>=40 && height<=64)
      win.setTitleBarOverlay({color:'#00000000',symbolColor:color,height});
  });
}
