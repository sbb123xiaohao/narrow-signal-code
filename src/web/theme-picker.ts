import { t } from './i18n.js';
import { E } from './ui.js';

export const themes = ['light', 'dark', 'system'] as const;

export function themePicker(selected: string) {
  return `<fieldset class="theme-picker">
    <legend>${E(t('appearance'))}</legend>
    <div class="theme-options">${themes.map(theme => `<label class="theme-option">
      <input name="theme" type="radio" value="${theme}" ${theme === selected ? 'checked' : ''}>
      <span class="theme-option-body">
        <span class="theme-preview" data-preview="${theme}" aria-hidden="true">
          <span class="theme-preview-sidebar"><b></b><i></i><i></i></span>
          <span class="theme-preview-workspace"><i></i><i></i><em></em></span>
        </span>
        <span class="theme-name">${E(t(theme))}</span>
      </span>
    </label>`).join('')}</div>
  </fieldset>`;
}
