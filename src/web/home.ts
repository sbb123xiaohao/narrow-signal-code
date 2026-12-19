import { E, icon, logo, opts } from './ui.js';
import { languages, lang, t } from './i18n.js';
import { version } from '../shared/version.js';
import type { Core } from '../shared/contracts.js';

function space(core: Core) {
  const daily = core === 'daily';
  return `<a class="space" href="/${core}" aria-labelledby="${core}-label" aria-describedby="${core}-help">
    <span class="space-icon">${icon(daily ? 'chat' : 'folder', 22)}</span>
    <strong id="${core}-label">${E(t(daily ? 'dailyCore' : 'workCore'))}</strong>
    <span id="${core}-help">${E(t(daily ? 'welcomeDaily' : 'welcomeWork'))}</span>
    ${icon('arrow', 19)}
  </a>`;
}

export function home() {
  const source = document.documentElement.dataset.sourceDownloads === 'off' ? '' :
    `<footer>
      <a href="/download" download>${icon('down', 16)} ${E(t('download'))}</a>
      <details>
        <summary>${E(t('runSourceKit'))} ${icon('chev', 16)}</summary>
        <p>${E(t('launchHelp'))}</p>
        <pre><code>node dist/server/cli.js --open</code></pre>
      </details>
    </footer>`;
  return `<div class="site">
    <header>
      <div class="brand">${logo()}<span>Narrow <b>Signal</b></span>
        <span class="siteversion" title="${E(t('updateCurrent'))}">${E(version)}</span>
      </div>
      <select id="home-lang" aria-label="${E(t('language'))}">${opts(languages, lang())}</select>
    </header>
    <main id="start" class="sitehero">
      <h1 id="space-title">${E(t('welcomeSpace'))}</h1>
      <p>${E(t('homeSpaces'))}</p>
      <nav aria-labelledby="space-title">${space('daily')}${space('work')}</nav>
    </main>
    ${source}
  </div>`;
}
