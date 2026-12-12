import { home } from './home.js';
import { lang, setLang } from './i18n.js';
import { applyTheme } from './appearance.js';
const mount = document.getElementById('app')!;
function render() { document.documentElement.lang = lang(); mount.innerHTML = home(); }
applyTheme(); render();
document.addEventListener('change', event => {
  const input = event.target as HTMLSelectElement;
  if (input.id === 'home-lang') { setLang(input.value); render(); }
});
