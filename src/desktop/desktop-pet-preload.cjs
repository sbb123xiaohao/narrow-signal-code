const {contextBridge, ipcRenderer} = require('electron');

if (process.isMainFrame) contextBridge.exposeInMainWorld('desktopPet', {
  connect(render) {
    ipcRenderer.on('desktop-pet:render', (_event, appearance) => render(appearance));
    ipcRenderer.send('desktop-pet:ready');
  },
  action(action) { ipcRenderer.send('desktop-pet:action', action); },
});
