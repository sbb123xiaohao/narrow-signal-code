import { petFrequencies } from '../shared/pet-activity.js';
import { isGesture, petStates, validPetAnimation } from '../shared/pet-animation.js';
import { app, BrowserWindow, screen } from 'electron';
import type { IpcMainEvent, IpcMainInvokeEvent, Point, Rectangle } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { customizationColor, matchesRaster, petImageLimit, petSizes } from '../shared/customization.js';
import type { DesktopPetAppearance } from '../shared/desktop-pet.js';
import { durableJson } from '../server/durable.js';

const page = new URL('../public/desktop-pet/index.html', import.meta.url);
const fallback: DesktopPetAppearance = {
  name: 'Narrow Signal', chat: 'Chat', hide: 'Hide', quit: 'Quit Narrow Signal', color: '#779078', size: 120, motion: true, state: 'idle',
  frequency: 'off', resting: false, activeIdle: false, patLabel: 'Pat', message: '',
};
type PetPreference = {visible: boolean; position?: Point};
type FrameEvent = IpcMainEvent | IpcMainInvokeEvent;

function readPreference(filename: string): PetPreference {
  try {
    const value = JSON.parse(fs.readFileSync(filename, 'utf8'));
    const { x, y } = value?.position ?? {};
    return {visible: value?.visible === true, ...(Number.isInteger(x) && Number.isInteger(y) ? {position:{x, y}} : {})};
  } catch { return {visible: false}; }
}

function appearanceFor(value: unknown): DesktopPetAppearance | undefined {
  if (!value || typeof value !== 'object') return;
  const { name, chat, hide, quit, color, size, motion, image, state, sheet, actions } = value as DesktopPetAppearance;
  const {head, interactions, resting, activeIdle, frequency, patLabel, message} = value as DesktopPetAppearance;
  const label = (text: unknown) => typeof text === 'string' && text.trim().length > 0 && text.length <= 128;
  if (!label(name) || !label(chat) || !label(hide) || !label(quit) || typeof color !== 'string' || !customizationColor.test(color) ||
      !petSizes.some(option => option === size) || typeof motion !== 'boolean') return;
  if (image !== undefined && (!image || typeof image.type !== 'string' || !(image.bytes instanceof ArrayBuffer) ||
      image.bytes.byteLength > petImageLimit || !matchesRaster(image.type, new Uint8Array(image.bytes)))) return;
  if ((!isGesture(state) && !petStates.includes(state)) || !validPetAnimation({sheet, actions, head, interactions}, !!image)) return;
  if (!petFrequencies.includes(frequency) || typeof activeIdle !== 'boolean' || typeof resting !== 'boolean' || !label(patLabel) ||
      typeof message !== 'string' || message.length > 48) return;
  return {name, chat, hide, quit, color, size, motion, image, state, sheet, actions,
    head, interactions, resting, activeIdle, frequency, patLabel, message};
}

export function desktopPet(directory: string, openChat: () => void, onError: (error: unknown) => void) {
  const file = path.join(directory, 'desktop-pet.json');
  let preference = readPreference(file);
  let appearance = fallback;
  let pet: BrowserWindow | undefined;
  let host: BrowserWindow | undefined;
  let loaded = false;
  let ready = false;
  let disposed = false;
  let savePosition: NodeJS.Timeout | undefined;

  function bounds(size: number, position: Point | undefined): Rectangle {
    const width = size + 20, height = size + 42;
    const area = position
      ? screen.getDisplayMatching({...position, width, height}).workArea
      : screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const x = position?.x ?? area.x + area.width - width - 24;
    const y = position?.y ?? area.y + area.height - height - 24;
    return {
      x: Math.max(area.x, Math.min(x, area.x + area.width - width)),
      y: Math.max(area.y, Math.min(y, area.y + area.height - height)),
      width, height,
    };
  }

  function rememberPosition() {
    clearTimeout(savePosition);
    if (!pet || pet.isDestroyed()) return;
    const {x, y} = pet.getBounds();
    if (preference.position?.x === x && preference.position?.y === y) return;
    preference = {...preference, position:{x, y}};
    try { durableJson(file, preference); } catch (error) { onError(error); }
  }

  function updateBounds(reposition = false) {
    if (!pet || pet.isDestroyed()) return;
    const current = pet.getBounds();
    const next = bounds(appearance.size, current);
    if (current.width !== next.width || current.height !== next.height ||
        (reposition && (current.x !== next.x || current.y !== next.y))) pet.setBounds(next);
  }

  function publish() {
    if (!pet || pet.isDestroyed() || !loaded) return;
    updateBounds();
    pet.webContents.send('desktop-pet:render', appearance);
  }

  function setVisible(visible: boolean) {
    if (preference.visible === visible) { reconcile(); return; }
    const next = {...preference, visible};
    durableJson(file, next);
    preference = next;
    reconcile();
    if (host && !host.isDestroyed()) host.webContents.send('desktop-pet:visibility', visible);
  }

  function reconcile() {
    if (disposed || !ready || !host || host.isDestroyed() || !preference.visible) {
      rememberPosition();
      if (pet && !pet.isDestroyed()) pet.destroy();
      return;
    }
    if (pet) { publish(); return; }
    const window = new BrowserWindow({
      ...bounds(appearance.size, preference.position), title: appearance.name, show: false,
      frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false, skipTaskbar: true, alwaysOnTop: true,
      resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
      webPreferences: {
        preload: fileURLToPath(new URL('./desktop-pet-preload.cjs', import.meta.url)),
        contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false, partition: 'nuvora-desktop-pet',
      },
    });
    pet = window;
    loaded = false;
    if (process.platform === 'darwin') window.setVisibleOnAllWorkspaces(true);
    const contents = window.webContents;
    contents.setWindowOpenHandler(() => ({action:'deny'}));
    contents.on('will-navigate', event => event.preventDefault());
    contents.on('will-attach-webview', event => event.preventDefault());
    contents.session.setPermissionRequestHandler((_contents, _permission, reply) => reply(false));
    const trusted = (event: IpcMainEvent) => {
      const frame = event.senderFrame;
      return frame && frame === contents.mainFrame && frame.url === page.href;
    };
    contents.ipc.on('desktop-pet:ready', event => {
      if (!trusted(event) || !host || host.isDestroyed() || pet !== window) return;
      loaded = true;
      publish();
      if (process.platform === 'linux' && process.env.XDG_SESSION_TYPE === 'wayland') window.show();
      else window.showInactive();
      // Windows can leave a transparent floating window without WS_EX_TOPMOST.
      // Use the first level that sets it, keeping the pet inside the work area.
      if (process.platform === 'win32') window.setAlwaysOnTop(true, 'pop-up-menu');
      else window.setAlwaysOnTop(true);
    });
    contents.ipc.on('desktop-pet:action', (event, action: unknown) => {
      if (!trusted(event) || !host || host.isDestroyed() || pet !== window) return;
      if (isGesture(action)) host.webContents.send('desktop-pet:touch', action);
      if (action === 'chat') openChat();
      if (action === 'hide') window.close();
      if (action === 'quit') app.quit();
    });
    window.on('move', () => {
      clearTimeout(savePosition);
      savePosition = setTimeout(rememberPosition, 300);
    });
    if (process.platform === 'win32') window.on('moved', () => updateBounds(true));
    window.on('close', event => {
      rememberPosition();
      if (disposed) return;
      event.preventDefault();
      try { setVisible(false); } catch (error) { onError(error); }
    });
    window.once('closed', () => {
      clearTimeout(savePosition);
      if (pet === window) { pet = undefined; loaded = false; }
    });
    void window.loadURL(page.href).catch(error => {
      if (!window.isDestroyed()) { window.destroy(); onError(error); }
    });
  }

  const reposition = () => updateBounds(true);
  screen.on('display-removed', reposition);
  screen.on('display-metrics-changed', reposition);
  return {
    attach(window: BrowserWindow, origin: string) {
      host = window;
      window.once('closed', () => {
        if (host !== window) return;
        host = undefined;
        // Destroy the companion without changing the user's visibility preference.
        // Otherwise the extra window keeps Electron alive after the workbench closes.
        ready = false;
        reconcile();
        appearance = fallback;
      });
      const contents = window.webContents;
      const trusted = (event: FrameEvent) => {
        const frame = event.senderFrame;
        return frame && frame === contents.mainFrame && URL.parse(frame.url)?.origin === origin;
      };
      contents.ipc.handle('desktop-pet:visible', (event, value: unknown) => {
        if (!trusted(event)) throw Error('Invalid desktop pet request.');
        if (typeof value === 'boolean') setVisible(value);
        return preference.visible;
      });
      contents.ipc.on('desktop-pet:appearance', (event, value: unknown) => {
        if (!trusted(event)) return;
        const next = appearanceFor(value);
        if (!next) return;
        appearance = next;
        if (pet && !pet.isDestroyed()) pet.setTitle(appearance.name);
        reconcile();
      });
    },
    start() { ready = true; reconcile(); },
    dispose() {
      disposed = true;
      screen.off('display-removed', reposition);
      screen.off('display-metrics-changed', reposition);
      reconcile();
    },
  };
}
