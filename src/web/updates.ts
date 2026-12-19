import type { ReleaseStatus } from '../server/releases.js';
import { t } from './i18n.js';
import { E, api, btn } from './ui.js';

let release: ReleaseStatus|null = null;
export async function readRelease() {
  release = await api<ReleaseStatus|null>('desktop/update').catch(()=>null);
}
export async function updateRelease(action:string) {
  release = await api<ReleaseStatus>('desktop/update',{action});
}
export function releasePanel() {
  if (!release) return '';
  const {current,available,staged,configured,automatic,failed,canRollback}=release;
  return `<section class="personal-section" aria-label="${E(t('appUpdates'))}"><h3 data-release-heading tabindex="-1">${E(t('appUpdates'))}</h3>
    <p>${E(t('updateCurrent'))} · ${E(current)}</p>
    ${!configured?`<p class="hint">${E(t('updateConfigure'))}</p>`:`
    <p class="hint">${E(t(staged?'updateStaged':available?'updateAvailable':release.checked?'updateLatest':
      automatic?'updateAutomatic':'updateVerified'))}${staged||available?' · '+E(staged??available):''}</p>
    ${failed?`<p role="status" class="hint">${E(t('updateRecovery'))} · ${E(failed)}</p>`:''}
    <div class="actions">
      ${btn('desktop-update',t('updateCheck'),'refresh','btn','check')}
      ${available&&available!==staged?btn('desktop-update',t('updateDownload'),'down','btn','download'):''}
      ${staged?btn('desktop-update',t('updateInstall'),'refresh','btn primary','restart'):''}
      ${canRollback?btn('desktop-update',t('updateRollback'),'refresh','btn','rollback'):''}
    </div>`}
  </section>`;
}
