import { Problem } from '../shared/contracts.js';
import { latestPublicVersion } from '../server/releases.js';
import type { UpdateControl } from '../server/update-control.js';

const repository='sbb123xiaohao/narrow-signal-code';
const releasePage='https://github.com/'+repository+'/releases/latest';

// Only the desktop gets a manual fallback. The host picks the destination,
// never the page, a plugin, or the contents of a remote release.
export function desktopUpdates(signed:UpdateControl, open:(url:string)=>Promise<void>, upstream?:typeof fetch):UpdateControl {
  if(signed.status().configured) return signed;
  let checking=false;
  let checked:number|undefined, available:string|undefined;
  const status=()=>({...signed.status(),automatic:false,publicReleases:true,checked,available});
  return {
    status,
    async action(action) {
      if(action==='releases') {
        try { await open(releasePage); }
        catch { throw new Problem(502,'update_open'); }
        return status();
      }
      if(action!=='check') throw new Problem(409,'update_configuration');
      if(checking) throw new Problem(409,'update_busy');
      checking=true;
      try {
        const endpoint=new URL('https://api.github.com/repos/'+repository+'/releases/latest');
        available=await latestPublicVersion(endpoint,signed.status().current,upstream);
        checked=Date.now();
        return status();
      } catch (error) {
        checked=undefined;
        available=undefined;
        throw error;
      } finally { checking=false; }
    },
  };
}
