import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startServer } from '../dist/server/http.js';
import { knownPreferences, interfaceLanguage, interfaceTheme, openPreferences } from './browser-preferences.mjs';

const home = await fs.mkdtemp(path.join(os.tmpdir(), 'nuvora-shortcuts-ui-'));
const prompts = [], errors = [];
const model = http.createServer(async (request, response) => {
  let body = '';
  for await (const chunk of request) body += chunk;
  prompts.push(JSON.parse(body));
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  response.end('data: {"choices":[{"delta":{"content":"Shortcut reply"}}]}\n\n' +
    'data: {"choices":[{"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
});
await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));

let server, browser;
try {
  server = await startServer({ dir: home });
  const headers = { 'X-Nuvora-Client': 'workspace', 'X-Nuvora-Core': 'daily', 'Content-Type': 'application/json' };
  const bootstrap = await (await fetch(server.address + '/api/bootstrap', { headers })).json();
  const provider = { ...bootstrap.settings.providers[0], kind: 'compatible',
    base: 'http://127.0.0.1:' + model.address().port + '/v1', model: 'shortcut-test', env: '' };
  const saved = await fetch(server.address + '/api/settings', {
    method: 'POST', headers, body: JSON.stringify({ provider, active: provider.id }),
  });
  assert.ok(saved.ok, await saved.text());

  const executablePath = process.env.NUVORA_CHROMIUM;
  browser = await chromium.launch(executablePath ? { executablePath } : { channel: 'chrome' });
  const page = await browser.newPage({ viewport: { width: 1300, height: 820 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => errors.push(error.message));
  const sendRequests = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/prompt') sendRequests.push(request);
  });
  await knownPreferences(page);
  await page.goto(server.address + '/daily');

  const prompt = page.locator('#prompt');
  await prompt.waitFor();
  await interfaceLanguage(page, 'en');
  const mac = await page.evaluate(() => /^Mac/i.test(navigator.platform));
  const modifier = mac ? 'Meta' : 'Control';
  const otherLabel = mac ? '⇧⌘Enter' : 'Ctrl+Shift+Enter';
  const remappedSend = mac ? 'Shift+Meta+Enter' : 'Control+Shift+Enter';
  const settings = page.locator('#modal[open]');
  const capture = page.locator('.shortcut-capture[open]');
  const row = id => settings.locator('[data-shortcut-id="' + id + '"]');
  const search = settings.getByRole('searchbox', { name:'Search by action or keys' });
  const hints = () => page.locator('.search-shortcut kbd, .command-button kbd').allTextContents();

  async function shortcuts() {
    await openPreferences(page);
    await settings.locator('[data-v=shortcuts]').click();
    await row('openPalette').waitFor();
  }

  async function edit(id) {
    const opener = row(id).getByRole('button', { name: /^Change/ });
    await opener.click();
    await capture.getByRole('textbox').waitFor();
    await page.waitForFunction(() => document.activeElement === document.querySelector('.shortcut-capture[open] input'));
    return opener;
  }

  async function remap(id, combination) {
    await edit(id);
    await page.keyboard.press(combination);
    await capture.waitFor({ state: 'hidden' });
  }

  assert.deepEqual(await hints(), [mac ? '⌘K' : 'Ctrl+K']);
  await prompt.fill('Send via the new shortcut');
  await shortcuts();
  await search.fill('Send message');
  assert.equal(await settings.locator('.shortcut-row').count(), 1);
  await search.fill('');

  const opener = await edit('sendMessage');
  await page.keyboard.press('Shift+Tab');
  assert.equal(await capture.getByRole('button', { name: 'Cancel' }).evaluate(node => node === document.activeElement), true);
  await page.keyboard.press('Tab');
  assert.equal(await capture.getByRole('textbox').evaluate(node => node === document.activeElement), true);
  await page.keyboard.press('Escape');
  await capture.waitFor({ state: 'hidden' });
  assert.equal(await settings.count(), 1, 'Esc closes only the shortcut recorder');
  assert.equal(await opener.evaluate(node => node === document.activeElement), true);

  await edit('sendMessage');
  await page.keyboard.press(modifier + '+k');
  const conflict = capture.getByRole('alert');
  await conflict.waitFor();
  assert.match(await conflict.innerText(), /Open command palette.*Send message/i);
  assert.equal(await row('sendMessage').locator('kbd').textContent(), mac ? '⌘Enter' : 'Ctrl+Enter');
  await page.keyboard.press(modifier + '+c');
  assert.match(await conflict.innerText(), /reserved/);
  await page.keyboard.press(modifier + '+Shift+Enter');
  await capture.waitFor({ state: 'hidden' });
  assert.equal(await row('sendMessage').locator('kbd').textContent(), otherLabel);
  assert.equal(await page.locator('.send-button').getAttribute('aria-keyshortcuts'), remappedSend);

  await search.fill(modifier + '+Shift+Enter');
  assert.equal(await settings.locator('.shortcut-row').count(), 1);
  await search.fill('');
  await settings.getByRole('button', { name: 'Press keys to search', exact: true }).click();
  await capture.getByRole('textbox').waitFor();
  await page.keyboard.press(modifier + '+Shift+Enter');
  await capture.waitFor({ state: 'hidden' });
  assert.equal(await search.inputValue(), otherLabel);
  assert.equal(await settings.locator('.shortcut-row').count(), 1);
  await search.fill('');

  await edit('focusComposer');
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await capture.waitFor({ state: 'hidden' });
  assert.equal(await row('focusComposer').locator('kbd').count(), 0);
  await remap('openPalette', modifier + '+Shift+k');
  await remap('openPreferences', modifier + '+Shift+e');
  const paletteHint = mac ? '⇧⌘K' : 'Ctrl+Shift+K';
  assert.deepEqual(await hints(), [paletteHint]);

  await page.keyboard.press(modifier + '+Shift+Enter');
  assert.equal(sendRequests.length, 0, 'Open settings own the keyboard');
  await page.keyboard.press('Escape');
  await settings.waitFor({ state: 'hidden' });
  await page.reload();
  await prompt.waitFor();
  assert.equal(await page.locator('.send-button').getAttribute('aria-keyshortcuts'), remappedSend);
  assert.deepEqual(await hints(), [paletteHint]);
  await page.locator('.topbar-start').click();
  await page.keyboard.press(modifier + '+Shift+k');
  const palette = page.locator('.command-palette[open]');
  await palette.waitFor();
  assert.equal(await palette.locator('input').evaluate(input => input === document.activeElement), true);
  await palette.locator('input').fill('settings');
  const settingsCommand = palette.getByRole('button', { name: /^Settings Settings/ }).first();
  assert.equal(await settingsCommand.locator('kbd').textContent(), mac ? '⇧⌘E' : 'Ctrl+Shift+E');
  await page.keyboard.press('Escape');
  await palette.waitFor({ state: 'hidden' });
  await page.keyboard.press(modifier + '+k');
  assert.equal(await palette.count(), 0);

  await page.locator('.topbar-start').click();
  await page.keyboard.press(modifier + '+Shift+e');
  await settings.locator('#general-form').waitFor();
  await page.keyboard.press('Escape');
  await settings.waitFor({ state: 'hidden' });

  await prompt.fill('IME and changed binding');
  await prompt.press(modifier + '+Enter');
  assert.equal(sendRequests.length, 0, 'The previous send binding must no longer submit');
  await prompt.press('Enter');
  assert.ok((await prompt.inputValue()).includes('\n'), 'Unmodified Enter inserts a new line');
  await page.locator('.topbar-start').click();
  await page.keyboard.press(modifier + '+Shift+Enter');
  assert.equal(sendRequests.length, 0, 'The send binding works only with composer focus');

  await prompt.focus();
  await prompt.evaluate((node, mac) => {
    const enter = extra => node.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter', ctrlKey: !mac, metaKey: mac, shiftKey: true, bubbles: true, cancelable: true, ...extra,
    }));
    enter({ isComposing: true });
    enter({ keyCode: 229 });
    node.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: 'ni' }));
    enter({});
    node.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '你' }));
    enter({});
  }, mac);
  assert.equal(sendRequests.length, 0, 'IME confirmation cannot send with the active combination');
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 40)));
  const send = page.waitForRequest(request => new URL(request.url()).pathname === '/api/prompt');
  await prompt.press(modifier + '+Shift+Enter');
  await send;
  await page.getByText('Shortcut reply', { exact: true }).waitFor();
  assert.equal(prompts.length, 1);
  assert.equal(sendRequests.length, 1);

  await shortcuts();
  await row('sendMessage').getByRole('button', { name: /^Clear/ }).click();
  await row('sendMessage').getByText('Unassigned', { exact: true }).waitFor();
  assert.equal(await page.locator('.send-hint').count(), 0);
  await row('sendMessage').getByRole('button', { name: /^Reset/ }).click();
  assert.equal(await page.locator('.send-button').getAttribute('aria-keyshortcuts'), modifier + '+Enter');
  await settings.getByRole('button', { name: 'Reset all', exact: true }).click();
  assert.deepEqual(await hints(), [mac ? '⌘K' : 'Ctrl+K']);
  assert.equal(await row('openPreferences').locator('kbd').count(), 0);

  await page.keyboard.press('Escape');
  await interfaceTheme(page, 'dark');
  await interfaceLanguage(page, 'de');
  await page.setViewportSize({ width: 390, height: 760 });
  await page.locator('.mobile-menu').click();
  await shortcuts();
  for (const id of ['openPalette', 'sendMessage', 'switchCore'])
    assert.equal(await row(id).evaluate(node => node.scrollWidth <= node.clientWidth + 1), true, id + ' overflows at 390px');
  assert.equal(await settings.locator('h3').textContent(), 'Tastenkürzel');
  assert.deepEqual(errors, []);
  console.log('Shortcut browser regression passed: capture, conflicts, search, focus, IME, hints, reload, reset and narrow dark settings.');
} finally {
  await browser?.close();
  await server?.close();
  await new Promise(resolve => { model.close(resolve); model.closeAllConnections(); });
  await fs.rm(home, { recursive: true, force: true });
}
