import { home } from './home.js';
import { lang, setLang } from './i18n.js';
import { applyTheme } from './appearance.js';

const mount = document.getElementById('app')!;
function render() {
  document.documentElement.lang = lang();
  mount.innerHTML = home();
}

applyTheme();
render();
mount.addEventListener('change', event => {
  const input = event.target;
  if (!(input instanceof HTMLSelectElement) || input.id !== 'home-lang') return;
  const expanded = mount.querySelector('details')?.open;
  setLang(input.value);
  render();
  const details = mount.querySelector('details');
  if (details && expanded) details.open = true;
  mount.querySelector<HTMLSelectElement>('#home-lang')?.focus({preventScroll:true});
});
