// Exercise the production desktop entry below its process-singleton bootstrap.
const {app}=require('electron');
app.whenReady().then(async()=>{
  const {startDesktop}=await import('../dist/desktop/application.js');
  const {ReleaseManager,updateOptions}=await import('../dist/server/releases.js');
  const {version}=await import('../dist/shared/version.js');
  await startDesktop(new ReleaseManager(updateOptions(app.getPath('userData')+'/updates',version,'NUVORA_UPDATE_')));
}).catch(error=>{console.error(error);app.exit(1);});
