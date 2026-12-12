import {E,icon,logo,opts} from './ui.js';
import {languages,lang,t} from './i18n.js';
import {version} from '../shared/version.js';
export function home(){
 const download=document.documentElement.dataset.sourceDownloads!=='off' ?
   `<a class="btn" href="/download" download>${t('download')} ${icon('down',16)}</a>` : '';
 return `<div class="site"><nav><a class="brand" href="/home">${logo()}<span>Narrow <b>Signal</b></span></a><div><a href="#start">${t('start')}</a><label><select id="home-lang" aria-label="${t('language')}">${opts(languages,lang())}</select></label><a class="btn" href="/">${t('launch')} ${icon('arrow',15)}</a></div></nav>
 <main><div class="sitehero"><div><span class="siteversion">NUVORA CODE / ${version}</span><h1><span class="type-line">Build everything</span><br><em class="type-ink">with code.</em><i aria-hidden="true"></i></h1><p>${E(t('intro'))}</p><div class="actions"><a class="btn primary" href="/">${t('launch')} ${icon('arrow',16)}</a>${download}</div></div>
 <div class="siteart" aria-hidden="true"><div class="stacks"><i></i><i></i><i></i><i></i><i></i></div><div class="artmark">${logo()}</div></div></div>
 <section id="start"><div><h2>${t('start')}</h2><p>${t('launchHelp')}</p></div><pre><code>node dist/server/cli.js --open</code></pre></section></main>
 <footer>NUVORA CODE <span>TypeScript</span></footer></div>`;
}
