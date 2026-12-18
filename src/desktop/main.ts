import { app, dialog } from 'electron';
import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { version } from '../shared/version.js';
import { ReleaseManager, updateOptions } from '../server/releases.js';
import { workspaceHome } from '../server/schedule-tick.js';
import { workspaceSchemaVersion } from '../server/workspace-schema.js';
import { startDesktopRelease } from './release-startup.js';
import { appIdentity, toastActivator } from './windows-identity.js';

if (process.platform === 'win32') {
  app.setAppUserModelId(appIdentity);
  app.setToastActivatorCLSID(toastActivator);
}

// Retain the Electron profile used before the brand change (vault, updates and window state).
const customProfile = app.commandLine.getSwitchValue('user-data-dir');
const profile = customProfile ? path.resolve(customProfile) : path.join(app.getPath('appData'), 'Nuvora Code');
mkdirSync(profile, { recursive: true, mode: 0o700 });
app.setPath('userData', profile);

if (!app.requestSingleInstanceLock()) app.quit();
else app.whenReady().then(async () => {
  const manager = new ReleaseManager(updateOptions(path.join(app.getPath('userData'),'updates'),version,'NUVORA_UPDATE_'));
  const scheduled = process.argv.includes('--schedule-tick');
  const home=scheduled&&process.argv.find(arg=>arg.startsWith('--schedule-home='))?.slice('--schedule-home='.length);
  const workspace=home&&path.isAbsolute(home)?home:workspaceHome();
  await startDesktopRelease(manager,{workspace,bundledVersion:version,bundledSchema:workspaceSchemaVersion,
    scheduled,rollback:process.argv.includes('--rollback-release'),async launch(receipt,trial){
      const entry=receipt ? pathToFileURL(path.join(manager.location(receipt),'dist/desktop/application.js')).href
        : new URL('./application.js',import.meta.url).href;
      const {startDesktop}=await import(entry) as typeof import('./application.js');
      await startDesktop(manager,trial,workspaceSchemaVersion);
    }});
}).catch(error=>{
  if (process.argv.includes('--schedule-tick')) console.error('Narrow Signal background startup failed');
  else dialog.showErrorBox('Narrow Signal',String(error));
  app.quit();
});
