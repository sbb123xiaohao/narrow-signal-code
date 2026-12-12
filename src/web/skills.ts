import { err, lang, t } from './i18n.js';
import { api, btn, dialog, modal, titlebar } from './ui.js';
import { field } from './modals.js';
import { provider } from './state.js';

export function skillEditor() {
  dialog(titlebar(t('skillEditor'))+`<div class="skill-editor">
    <div class="actions">${btn('skills',t('skills'),'','textbtn')}</div>
    <form id="skill-draft">
      ${field('skillBrief','<textarea name="brief" rows="3" maxlength="4000" required></textarea>')}
      <button class="btn">${t('pluginGenerate')}</button>
    </form>
    <form id="skill-save">
      ${field('name','<input name="name" maxlength="70" required>')}
      ${field('skillBody','<textarea name="body" rows="9" maxlength="32768" spellcheck="false" required></textarea>')}
      <button class="btn primary">${t('save')}</button>
    </form>
  </div>`,true);
}

export async function generateSkill(form:HTMLFormElement, fields:FormData) {
  if(!provider().model)throw Error(err('model_required'));
  const button=form.querySelector('button')!;
  if(button.disabled)return;
  const editor=document.querySelector<HTMLFormElement>('#skill-save')!;
  const name=editor.querySelector<HTMLInputElement>('input[name=name]')!;
  const body=editor.querySelector<HTMLTextAreaElement>('textarea[name=body]')!;
  const prevName=name.value, prevBody=body.value;
  button.disabled=true;
  button.textContent=t('thinking');
  try {
    const draft=await api<{name:string;body:string}>('skill/draft',{brief:fields.get('brief'),locale:lang()});
    if(!modal.open||!form.isConnected)return;
    if(name.value!==prevName||body.value!==prevBody)throw Error(t('skillDraftChanged'));
    name.value=draft.name;
    body.value=draft.body;
    name.focus();
  }finally {
    button.disabled=false;
    button.textContent=t('pluginGenerate');
  }
}

export async function saveSkill(form:HTMLFormElement,fields:FormData) {
  const button=form.querySelector('button')!;
  if(button.disabled)return false;
  button.disabled=true;
  try {
    await api('skill',{action:'create',name:fields.get('name'),body:fields.get('body')});
    return true;
  }finally{button.disabled=false;}
}
