import { configureAvatar } from '../../src/web/pet-avatar.ts';

const pet = document.getElementById('pet');
const chat = document.getElementById('chat');
const hide = document.getElementById('hide');
const quit = document.getElementById('quit');
const reply = document.getElementById('reply');
let portraitUrl;

function render(appearance) {
  document.title = appearance.name;
  pet.setAttribute('aria-label', appearance.name);
  for (const [button, label] of [[chat, appearance.chat], [hide, appearance.hide], [quit, appearance.quit]]) {
    button.setAttribute('aria-label', label);
    button.title = label;
  }
  if (portraitUrl) URL.revokeObjectURL(portraitUrl);
  const image = appearance.image;
  portraitUrl = image ? URL.createObjectURL(new Blob([image.bytes], {type: image.type})) : undefined;
  reply.textContent = appearance.message;
  configureAvatar({...appearance, url: portraitUrl});
}
pet.addEventListener('pet-touch', event => window.desktopPet?.action(event.detail));
chat.addEventListener('click', () => window.desktopPet?.action('chat'));
hide.addEventListener('click', () => window.desktopPet?.action('hide'));
quit.addEventListener('click', () => window.desktopPet?.action('quit'));
window.desktopPet?.connect(render);
