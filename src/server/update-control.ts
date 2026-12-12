import { Problem } from '../shared/contracts.js';
import type { ReleaseManager, ReleaseStatus } from './releases.js';

export interface UpdateControl {
  status(): ReleaseStatus;
  action(action: unknown, after: (run:()=>void)=>void): Promise<ReleaseStatus>;
}

export function updateControl(manager: ReleaseManager, restart: (rollback: boolean)=>void, checkRestart?: (rollback:boolean)=>void): UpdateControl {
  let restarting = false;
  return {
    status:()=>manager.status(),
    async action(action,after) {
      if (restarting) throw new Problem(409,'update_busy');
      if (action==='check') return manager.check();
      if (action==='download') return manager.download();
      if (action!=='restart'&&action!=='rollback') throw new Problem(400,'invalid_input');
      const status=manager.status(), rollback=action==='rollback';
      if (rollback?!status.canRollback:!status.staged) throw new Problem(409,'update_missing');
      checkRestart?.(rollback);
      restarting=true;
      after(()=>{try {restart(rollback);} finally {restarting=false;}});
      return status;
    },
  };
}
