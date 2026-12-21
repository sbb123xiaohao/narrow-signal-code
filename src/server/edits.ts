import { Problem, nonempty, reviewEditLimit } from '../shared/contracts.js';
import type { Edit } from '../shared/contracts.js';
import { readSource, renameName } from './files.js';
import { ensureEditRecovery, prepareEditBatch, recoverEditBatches, writeEditBatch } from './edit-batches.js';
import { previewMerge, resolveMerge } from './file-merge.js';
import type { Store } from './store.js';
import { beforeHook } from './agent-hooks.js';
import { isReadOnly } from './agent-controls.js';
import { approvalPolicy } from './runtime-components.js';

const transitions = {
  apply: { from: 'pending', to: 'applied' },
  reject: { from: 'pending', to: 'rejected' },
  undo: { from: 'applied', to: 'undone' },
} as const;

function selectedEdits(store: Store, session: string, id: string, ids?: Set<string>) {
  let message = id;
  if (!ids) {
    const edit = store.db.prepare('SELECT * FROM edits WHERE id=? AND session=?').get(id, session) as Edit | undefined;
    if (!edit) throw new Problem(404, 'missing');
    if (!edit.message || (edit.before !== null && edit.after !== null)) return { selected: [edit], exact: new Set<string>() };
    message = edit.message;
    ids = new Set([id]);
  }
  const rows = store.db.prepare('SELECT * FROM edits WHERE session=? AND message=? ORDER BY rowid')
    .all(session, message) as unknown as Edit[];
  const selected = rows.filter(row => ids!.has(row.id));
  if (selected.length !== ids.size) throw new Problem(404, 'missing');
  const exact = new Set<string>();
  for (const group of caseRenames(rows)) {
    if (!group.some(edit => ids!.has(edit.id))) continue;
    for (const edit of group) {
      exact.add(edit.path);
      if (!ids.has(edit.id)) selected.push(edit);
    }
  }
  return { selected, exact };
}

type ReviewedFile = Pick<Edit, 'path' | 'before' | 'after' | 'tool_call'>;

function isCaseRename(left: ReviewedFile, right: ReviewedFile) {
  if (left.path === right.path) return false;
  const added = left.before === null ? left : right;
  const removed = added === left ? right : left;
  return added.before === null && added.after !== null && removed.before !== null && removed.after === null;
}

function caseRenames<T extends ReviewedFile>(rows: T[]) {
  const names = new Map<string, T[]>();
  for (const row of rows) {
    const key = (row.tool_call ?? '') + '\0' + renameName(row.path);
    const others = names.get(key) ?? [];
    others.push(row);
    names.set(key, others);
  }
  const renames: T[][] = [];
  for (const group of names.values()) {
    if (group.length === 2) {
      if (isCaseRename(group[0], group[1])) renames.push(group);
      continue;
    }
    // Older releases inserted a case change as a new path followed by removal
    // of the old spelling. Use that order for replies with successive renames.
    if (group[0].tool_call) continue;
    for (let index = 0; index + 1 < group.length; index++) {
      const added = group[index], removed = group[index + 1];
      if (added.before !== null || !isCaseRename(added, removed)) continue;
      renames.push([added, removed]);
      index++;
    }
  }
  return renames;
}

function checkDistinctPaths(edits: Edit[], exact: Set<string>) {
  // Keep a batch unambiguous on case-insensitive and Unicode-normalizing volumes.
  const canonical = (file: string) => file.normalize('NFC').toLowerCase();
  const paths = new Map<string, string>();
  for (const edit of edits) {
    const key = canonical(edit.path), prior = paths.get(key);
    if (prior && (prior === edit.path || !exact.has(edit.path) || !exact.has(prior) || renameName(prior) !== renameName(edit.path)))
      throw new Problem(409, 'edit_overlap', edit.path);
    paths.set(key, edit.path);
  }
  for (const edit of edits) {
    const parts = canonical(edit.path).split('/');
    while (parts.length > 1) {
      parts.pop();
      if (paths.has(parts.join('/'))) throw new Problem(409, 'edit_overlap', edit.path);
    }
  }
}

export function previewEditMerge(store: Store, root: string, session: string, id: unknown) {
  const { selected: [edit] } = selectedEdits(store, session, nonempty(id, 80));
  return previewMerge(root, edit);
}

function checkRejection(root:string,edit:ReviewedFile,exactName=false) {
  // A pre-journal version or an external editor may already have written this proposal.
  if(edit.before===edit.after)return;
  let current;
  try{current=readSource(root,edit.path,true,exactName);}
  catch(error){
    // This path now holds a directory, an oversized or non-text file, or
    // has a file in place of a parent directory. It cannot be our proposal.
    // Keep path and permission failures distinct from these known changes.
    if(error instanceof Problem&&['file_missing','file_changed','file_large','not_text'].includes(error.code))return;
    throw error;
  }
  if(current===edit.after)throw new Problem(409,'edit_already_on_disk',edit.path);
}

export function checkTaskEditRejection(root: string, edits: ReviewedFile[]) {
  const exact = new Set(caseRenames(edits).flatMap(pair => pair.map(edit => edit.path)));
  for (const edit of edits) checkRejection(root, edit, exact.has(edit.path));
}

// Explicit denials are final for this proposal, including changes produced
// by a sandbox. Never leave an approvable card behind after a veto.
export function applyAutomaticEdits(store:Store,root:string,session:string,message:string,ids:string[]) {
  try {
    return reviewEdits(store,root,session,{id:message,action:'apply',edits:ids},true,true);
  } catch (error) {
    if (error instanceof Problem && (error.code==='permission_denied'||error.code==='hook_denied')) {
      const reject=store.db.prepare("UPDATE edits SET status='rejected' WHERE session=? AND message=? AND id=? AND status='pending'");
      store.tx(()=>{for (const id of ids) reject.run(session,message,id);});
    }
    throw error;
  }
}

export function reviewEdits(store: Store, root: string, session: string, body: Record<string, unknown>, batch: boolean, automatic = false) {
  const id = nonempty(body.id, 80);
  const action = nonempty(body.action, 12);
  const merging = action === 'merge' && !batch;
  const decision = merging ? 'apply' : action;
  if (decision !== 'apply' && decision !== 'reject' && decision !== 'undo') throw new Problem(400, 'invalid_input');
  let ids: Set<string> | undefined;
  if (batch) {
    if (!Array.isArray(body.edits) || !body.edits.length || body.edits.length > reviewEditLimit) throw new Problem(400, 'invalid_input');
    ids = new Set(body.edits.map(value => nonempty(value, 80)));
    if (ids.size !== body.edits.length) throw new Problem(400, 'invalid_input');
  }
  const row=store.db.prepare('SELECT s.project FROM sessions s JOIN projects p ON p.id=s.project WHERE s.id=? AND p.root=?').get(session,root);
  if(!row)throw new Problem(404,'missing');
  if (decision!=='reject' && isReadOnly(store,session)) throw new Problem(403,'agent_readonly');
  const project=String(row.project);
  ensureEditRecovery(store,project);
  const { from, to } = transitions[decision];
  const update = store.db.prepare('UPDATE edits SET status=?,before=?,after=?,before_mode=?,after_mode=? WHERE id=? AND status=?');
  const save = (edits:Edit[]) => {
    for(const edit of edits) {
      if(update.run(to,edit.before,edit.after,edit.before_mode??null,edit.after_mode??null,edit.id,from).changes!==1)throw new Problem(409,'changed');
    }
  };
  const paths=selectedEdits(store,session,id,ids).selected.filter(row=>row.status===from).map(row=>row.path);
  const finish=paths.length && decision!=='reject' ? beforeHook(store,project,'edit',{session,action,paths,automatic}) : undefined;
  let outcome='failed';
  try {
  const prepared=store.tx(()=>{
    // Another process can publish a prepared batch between recovery and this transaction.
    if(store.db.prepare('SELECT id FROM edit_batches WHERE project=?').get(project))throw new Problem(409,'changed');
    const {selected:rows,exact}=selectedEdits(store,session,id,ids);
    if(rows.some(edit=>edit.status!==from&&edit.status!==to))throw new Problem(409,'changed');
    const pending=rows.filter(edit=>edit.status===from);
    if (decision === 'apply' && pending.length) {
      const mode = store.settings().approval;
      const policy = approvalPolicy(store, project, 'work', mode, mode === 'manual' ? 'ask' : 'allow',
        { operation: 'edit', paths: pending.map(edit => edit.path) });
      if (policy.decision === 'deny') throw new Problem(403, 'permission_denied');
      if (automatic && policy.decision === 'ask') {outcome='review';return;}
    }
    if(decision==='reject'){
      for(const edit of pending)checkRejection(root,edit,exact.has(edit.path));
      save(pending);
      return;
    }
    const edits=merging?pending.map(edit=>resolveMerge(root,edit,body)):pending;
    if(batch||exact.size)checkDistinctPaths(edits,exact);
    const intent=prepareEditBatch(store,project,root,edits,decision==='undo',exact);
    if(!intent){save(edits);return;}
    return {intent,edits};
  });
  if(prepared){
    const {intent,edits}=prepared;
    try{
      store.tx(()=>{
        writeEditBatch(store,root,intent);
        save(edits);
      });
    }catch(error){
      const conflicts=recoverEditBatches(store,project,intent.id);
      if(conflicts.length)throw new Problem(409,'edit_rollback',conflicts.join(', '));
      throw error;
    }
  }
  if(outcome!=='review') outcome='done';
  return { ok: true };
  } finally { finish?.(outcome); }
}
