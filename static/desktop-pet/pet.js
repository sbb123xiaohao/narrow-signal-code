import { configureAvatar } from '../../src/web/pet-avatar.ts';
import { petActivity } from '../../src/shared/pet-activity.ts';

const pet = document.getElementById('pet');
const chat = document.getElementById('chat');
const hide = document.getElementById('hide');
const quit = document.getElementById('quit');
const reply = document.getElementById('reply');
let portraitUrl, current;
const detached = petActivity(paint);

function paint() {
  const {state, message, activeIdle} = current.standalone ? detached : current;
  reply.textContent = message;
  configureAvatar({...current, state, activeIdle, url: portraitUrl});
}

function render(appearance) {
  current = appearance;
  document.title = appearance.name;
  pet.setAttribute('aria-label', appearance.name);
  for (const [button, label] of [[chat, appearance.chat], [hide, appearance.hide], [quit, appearance.quit]]) {
    button.setAttribute('aria-label', label);
    button.title = label;
  }
  if (portraitUrl) URL.revokeObjectURL(portraitUrl);
  const image = appearance.image;
  portraitUrl = image ? URL.createObjectURL(new Blob([image.bytes], {type: image.type})) : undefined;
  detached.configure(appearance, appearance.standalone ? 'detached' : 'linked',
    appearance.standalone && appearance.motion ? appearance.frequency : 'off', appearance.resting);
  paint();
}
pet.addEventListener('pet-touch', event => {
  if (current?.standalone) detached.interact(event.detail);
  else window.desktopPet?.action(event.detail);
});
chat.addEventListener('click', () => window.desktopPet?.action('chat'));
hide.addEventListener('click', () => window.desktopPet?.action('hide'));
quit.addEventListener('click', () => window.desktopPet?.action('quit'));
window.desktopPet?.connect(render);
