import { t } from './i18n.js';
import { revealForFocus } from './modal-focus.js';
import { runtimeLabel, runtimeOptions } from './runtime-settings.js';
import { getBoot, workspace } from './state.js';

type Topic = [label: string, selector?: string];

// Index labels only. Rendering hidden account, model or plugin forms would
// fetch private state and could reset the form the user is editing.
function topics() {
  const theme = '[name=theme]:checked';
  const manage = '[data-act=plugin-list]';
  const pages: Record<string, Topic[]> = {
    general: [
      ['appearance',theme], ['preferencesTheme',theme], ['light',theme], ['dark',theme], ['system',theme],
      ['language','[name=locale]'], ['motion','[name=motion]'], ['background','[data-act=background]'],
      ['sound','[name=sound]'], ['preferencesChat','[name=trim]'], ['trim','[name=trim]'],
      ['cloudConnections','#cloud-conn-name'], ['SSH','#cloud-conn-endpoint'],
      ['sandboxMethod','.general-connections summary'],
    ],
    personalization: [
      ['replyPhrases','[data-v=replyPhrases]'], ['component.generation','[data-v=replyPhrases]'],
      ['startupIntro','[data-v=intro][role=switch]'], ['startupGreeting','[data-v=greeting]'],
      ['manageReminders','[data-act=reminders]'], ['introVisual','[data-act=personal-upload]'],
    ],
    desktopPet: [['petFrequency','#pet-frequency'], ['petFollow','[data-v=petFollow]'], ['petSource','#pet-source']],
    shortcuts: [['shortcutChange','.shortcut-search input'], ['shortcutResetAll','.shortcut-settings-heading button']],
    models: [
      ['addModel','[data-act=provider-add]'], ['providerKey','[name=key]'], ['endpoint','[name=base]'],
      ['preferencesGeneration','#context-window'], ['window','#context-window'], ['promptCache','[name=promptCache]'], ['providerAccount','[data-act=provider-account]'],
      ['chatGptService','#model-service'], ['protocol','#provider-kind'],
    ],
    webSearchTool: [['searchProvider','#search-service-form [name=choice]:checked'],
      ['Exa','#search-service-form [value=exa]'],['Brave Search','#search-service-form [value=brave]'],
      ['searchPlan','#search-service-form [value=auto]']],
    skills: [['importSkill','[data-act=import-skill]'], ['skillEditor','[data-act=skill-editor]']],
    plugins: [['pluginManage',manage], ['MCP',manage], ['pluginCatalogSearch',manage]],
    runtime: workspace().overview() ? runtimeOptions().map(kind => [runtimeLabel(kind), `select[name="${kind}"],[data-runtime-kind="${kind}"]`]) : [],
    permissions: [['approval'], ['permRulesTitle'], ['sandboxMethod'], ['permCapabilities']],
    sync: [['history'], ['liveSection'], ['login','[name=email]'], ['password','[name=password]']],
  };
  if (getBoot().connections?.platform==='windows') {
    pages.general.push(['wslDistributions','.general-connections summary'], ['sandboxWindowsMethod','.general-connections summary']);
  }
  if (window.nuvoraWindow) {
    pages.personalization.push(['loginStartup','[data-act=login-startup]'], ['backgroundScheduler','[data-act=background-scheduler]'],
      ['appUpdates','[data-release-heading]'], ['updateCurrent','[data-release-heading]'],
      ['updateCheck','[data-release-heading]']);
  }
  return pages;
}

export function bindPreferenceSearch(modal: HTMLDialogElement, previous = '') {
  const input = modal.querySelector<HTMLInputElement>('#preferences-search')!;
  const nav = modal.querySelector<HTMLElement>('.prefs-nav')!;
  const empty = nav.querySelector<HTMLElement>('.preferences-empty')!;
  const pages = topics();
  const tabs = [...nav.querySelectorAll<HTMLButtonElement>('.preftab')];
  const filter = () => {
    const query = input.value.trim().toLowerCase();
    let group: HTMLElement | null = null;
    for (const item of nav.children) {
      if (!(item instanceof HTMLElement)) continue;
      if (item.hasAttribute('data-nav-group')) {
        group = item;
        group.hidden = true;
      } else if (item instanceof HTMLButtonElement) {
        const page = item.dataset.v!;
        const byTitle = t(page).toLowerCase().includes(query);
        const match = byTitle ? undefined : pages[page]?.find(([label]) => t(label).toLowerCase().includes(query));
        item.hidden = !byTitle && !match;
        if (!item.hidden && group) group.hidden = false;
        const hint = item.querySelector('small')!;
        hint.hidden = !match;
        hint.textContent = match ? t(match[0]) : '';
        item.dataset.searchTarget = match?.[1] ?? '';
      }
    }
    empty.hidden = tabs.some(tab => !tab.hidden);
    const first = query ? tabs.find(tab => !tab.hidden) : tabs.find(tab => tab.classList.contains('active'));
    first?.scrollIntoView({block:'nearest',inline:'nearest'});
  };
  input.addEventListener('input', filter);
  input.addEventListener('keydown', event => {
    if (event.isComposing || !input.value.trim()) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      tabs.find(tab => !tab.hidden)?.click();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      input.value = '';
      filter();
    }
  });
  if (previous) {
    input.value = previous;
    filter();
  }
}

export function revealPreference(modal: HTMLDialogElement, selector: string) {
  const content = modal.querySelector<HTMLElement>('.preferences-content');
  const field = content?.querySelector<HTMLElement>(selector) ?? content?.querySelector<HTMLElement>('#model-service');
  if (!field) return;
  revealForFocus(field);
  field.focus({preventScroll:true});
  (field.closest('.preference-row, .theme-picker, .field') ?? field).scrollIntoView({block:'center'});
}
