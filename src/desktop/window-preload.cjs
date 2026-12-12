const {contextBridge,ipcRenderer}=require('electron');
if(process.isMainFrame){
  contextBridge.exposeInMainWorld('nuvoraWindow',{
    platform:process.platform,
    safeMode:process.argv.includes('--nuvora-safe-titlebar'),
    command(command){ipcRenderer.send('window:command',command);},
    appearance(color,height){ipcRenderer.send('window:appearance',color,height);},
    introFullscreen(active){ipcRenderer.send('window:intro-fullscreen',active);},
    desktopPetVisible(visible){return ipcRenderer.invoke('desktop-pet:visible',visible);},
    desktopPetAppearance(appearance){ipcRenderer.send('desktop-pet:appearance',appearance);},
    observeDesktopPet(callback){
      const listener=(_event,visible)=>callback(visible);
      ipcRenderer.on('desktop-pet:visibility',listener);
      return ()=>ipcRenderer.removeListener('desktop-pet:visibility',listener);
    },
    observePetTouch(callback){
      const listener=(_event,gesture)=>callback(gesture);
      ipcRenderer.on('desktop-pet:touch',listener);
      return ()=>ipcRenderer.removeListener('desktop-pet:touch',listener);
    },
    observeCompanionChat(callback){
      const listener=()=>callback();
      ipcRenderer.on('desktop-pet:open-chat',listener);
      return ()=>ipcRenderer.removeListener('desktop-pet:open-chat',listener);
    },
    observe(callback){
      const listener=(_event,state)=>callback(state);
      ipcRenderer.on('window:state',listener);
      ipcRenderer.send('window:observe');
      return ()=>ipcRenderer.removeListener('window:state',listener);
    }
  });
}
