import {Problem} from '../shared/contracts.js';
import {chosenRuntime,componentObject} from './runtime-components.js';
import type {Store} from './store.js';

type Phase='run'|'model'|'tool'|'edit'|'investigation'|'git';
type Info={session?:string;run?:string;mode?:string;step?:number;plugin?:string;tool?:string;paths?:string[];
  action?:string;program?:string;verify?:boolean;automatic?:boolean;model?:string;input?:number|null;output?:number|null};

// The caller remains responsible for authorization. No hook can switch an
// action, replace arguments, or turn a missing user grant into permission.
export function beforeHook(store:Store,project:string,phase:Phase,info:Info) {
  const selected=chosenRuntime(store,project,'hooks');
  if(!selected) return (_status:string,_usage?:Pick<Info,'input'|'output'>)=>{};
  const record=(event:string,decision:string,note?:string)=>{
    store.db.prepare(`INSERT INTO hook_events(project,session,created,provider,event,decision,note)
      VALUES(?,?,?,?,?,?,?)`).run(project,info.session??null,Date.now(),selected.name,event,decision,note??null);
    store.db.prepare(`DELETE FROM hook_events WHERE rowid IN
      (SELECT rowid FROM hook_events WHERE project=? ORDER BY rowid DESC LIMIT -1 OFFSET 200)`).run(project);
  };
  const notify=(before:boolean,status?:string,usage?:Pick<Info,'input'|'output'>)=>{
    const event=phase+(before?'.before':'.after');
    let note:string|undefined,deny=false;
    try {
      selected.assertCurrent();
      const answer=componentObject('hooks',selected.invoke({version:1,event,...info,status,...usage},4096));
      if (Object.keys(answer).some(key=>key!=='decision'&&key!=='note') ||
          (answer.note!==undefined && (typeof answer.note!=='string'||answer.note.length>300)) ||
          (answer.decision!==undefined && answer.decision!=='continue' && !(before && answer.decision==='deny')))
        throw new Problem(422,'runtime_failed','hooks');
      deny=answer.decision==='deny';
      note=typeof answer.note==='string'?answer.note:undefined;
    } catch(error) {
      if (!before && error instanceof Problem && error.code==='runtime_changed') return;
      record(event,'error');
      if(before) throw error;
      return;
    }
    record(event,deny?'deny':status??'continue',note);
    if(deny) throw new Problem(403,'hook_denied',note);
  };
  notify(true);
  return (status:string,usage?:Pick<Info,'input'|'output'>)=>{
    // An observer failure after a write must not invite duplicate execution.
    try { notify(false,status,usage); } catch { /* use the original outcome */ }
  };
}

export function hookHistory(store:Store,project:string,session:string){
  return store.db.prepare(`SELECT created,provider,event,decision,note FROM hook_events WHERE project=?
    AND (session=? OR session IS NULL) ORDER BY rowid DESC LIMIT 60`).all(project,session);
}
