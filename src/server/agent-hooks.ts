import {Problem} from '../shared/contracts.js';
import {chosenRuntime,componentObject} from './runtime-components.js';
import type {Store} from './store.js';

type Phase='run'|'model'|'tool'|'edit'|'investigation'|'git';
type Info={session?:string;run?:string;mode?:string;step?:number;plugin?:string;tool?:string;paths?:string[];
  action?:string;program?:string;verify?:boolean;automatic?:boolean;model?:string;input?:number|null;output?:number|null};

// Keep the built-in observer local and outcome-only. In particular, a tool's
// error string must never become free-form content in the activity history.
const outcomes=new Set(['done','complete','unverified','failed','error','review','cancelled','truncated','interrupted',
  'paused','readOnly','blocked','context','stalled','stepBudget','costBudget','tokenBudget','unknownUsage',
  'tool_cancelled','isolated_timeout','isolated_exit','permission_denied']);
const changeTypes=new Set(['git.init','git.stage','git.unstage','git.commit','git.branch','git.switch',
  'git.create','git.merge','git.remove','edit.apply','edit.merge','edit.undo']);

// The caller remains responsible for authorization. No hook can switch an
// action, replace arguments, or turn a missing user grant into permission.
export function beforeHook(store:Store,project:string,phase:Phase,info:Info) {
  const selected=chosenRuntime(store,project,'hooks');
  const record=(event:string,decision:string,note?:string)=>{
    store.db.prepare(`INSERT INTO hook_events(project,session,created,provider,event,decision,note)
      VALUES(?,?,?,?,?,?,?)`).run(project,info.session??null,Date.now(),selected?.name??'',event,decision,note??null);
    store.db.prepare(`DELETE FROM hook_events WHERE rowid IN
      (SELECT rowid FROM hook_events WHERE project=? ORDER BY rowid DESC LIMIT -1 OFFSET 200)`).run(project);
  };
  if(!selected) return (status:string)=>{
    const change=phase+'.'+info.action;
    if(!info.session || phase==='git' && !changeTypes.has(change)) return;
    try { record(phase+'.after',outcomes.has(status)?status:'failed',changeTypes.has(change)?change:undefined); }
    catch { /* History must not turn a completed action into a retry. */ }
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

export function hookHistory(store:Store,project:string,session:string,includeBuiltIn=false){
  // Older callers request only plugin callbacks.
  return store.db.prepare(`SELECT created,provider,event,decision,note FROM hook_events WHERE project=?
    AND (session=? OR session IS NULL) AND (? OR provider<>'') ORDER BY rowid DESC LIMIT 60`)
    .all(project,session,includeBuiltIn?1:0);
}
