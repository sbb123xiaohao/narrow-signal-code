import { t } from './i18n.js';
import { E, btn, dialog, ib, icon, titlebar } from './ui.js';
import type { SessionView, Task, TaskRun } from '../shared/contracts.js';

function taskRow(task: Task, index: number, total: number, current: boolean, generating: boolean, run?: TaskRun) {
  return `<li class="todo-entry ${current?'todo-current':''}" data-revision="${E(task.revision)}">
    <div class="todo-line"><label>
      <input type="checkbox" data-act="toggle-task" data-v="${E(task.id)}" ${task.done?'checked':''} ${run||generating?'disabled':''}>
      <span>${E(task.text)}</span></label>
      <details class="todo-menu">
        <summary aria-label="${E(t('taskActions'))}" title="${E(t('taskActions'))}">${icon('more',15)}</summary>
        <div class="todo-menu-items">
          ${!task.done&&!current?btn('task-select',t('taskSelect'),'pin','textbtn',task.id):''}
          ${!run?btn('task-edit',t('taskEdit'),'code','textbtn',task.id)+btn('remove-task',t('remove'),'trash','textbtn',task.id):''}
          ${index>0?btn('task-up',t('taskUp'),'up','textbtn',task.id):''}
          ${index<total-1?btn('task-down',t('taskDown'),'down','textbtn',task.id):''}
        </div>
      </details></div>
    ${run?btn('task-jump',t('taskReview'),'arrow','textbtn todo-row-action',run.id):
      !current&&!task.done?btn('task-run',t('taskRun'),'arrow','textbtn todo-row-action',task.id):''}
  </li>`;
}

export function taskList({ tasks, session, taskRuns }: SessionView, generating: boolean, taskId: string) {
  const inReview = new Map(taskRuns.filter(run=>run.status==='review').map(run=>[run.task,run]));
  const current = tasks.find(task=>!task.done&&task.id===session.task_current)??tasks.find(task=>!task.done);
  const review = current && inReview.get(current.id);
  const running = current && generating && taskId===current.id;
  return `${current?`<div class="todo-focus">
      <small>${t(running?'processing':'taskCurrent')}</small><b>${E(current.text)}</b>
      ${running?'':review?btn('task-jump',t('taskReview'),'arrow','btn',review.id):btn('task-run',t('taskRun'),'arrow','btn primary',current.id)}
    </div>`:''}
    ${tasks.length?'<ul class="tasks task-list">'+tasks.map((task,i)=>taskRow(task,i,tasks.length,task.id===current?.id,generating,inReview.get(task.id))).join('')+'</ul>':'<p class="hint">'+t('noTasks')+'</p>'}`;
}

export function taskReview(run: TaskRun) {
  const status = run.status==='review'?'taskReview':run.status==='accepted'?'taskCompleted':'taskSuperseded';
  return `<section id="task-run-${E(run.id)}" class="review todo-review" tabindex="-1">
    <div class="sectitle"><h3>${icon('plan',16)} ${E(run.text)}</h3><span class="numeral">${t(status)}</span></div>
    ${run.status==='review'?`<div class="todo-review-body">
      ${run.pending?'<p class="hint">'+E(t('taskPending'))+' · '+run.pending+'</p>':''}
      ${run.blocked?'<p class="hint">'+E(t('taskBlocked'))+' · '+run.blocked+'</p>':''}
      <div class="actions">
        <button class="btn primary" type="button" data-act="task-accept" data-v="${E(run.id)}" ${run.pending?'disabled':''}>${icon('check',16)} ${t('taskComplete')}</button>
        ${btn('task-retry-ask',t('taskRetry'),'refresh','btn',run.id)}
      </div>
    </div>`:''}
  </section>`;
}

export function taskEditor(task: Task) {
  dialog(titlebar(t('taskEdit'))+`<form id="edit-task" data-task="${E(task.id)}" data-revision="${E(task.revision)}">
    <label class="field"><span>${t('taskPlaceholder')}</span><input name="text" value="${E(task.text)}" maxlength="400" required autofocus></label>
    <div class="dialogactions">${btn('close',t('cancel'),'','btn')}<button class="btn primary">${t('save')}</button></div>
  </form>`);
}
