import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startServer } from '../dist/server/http.js';
import { knownPreferences, interfaceLanguage, interfaceTheme, openPreferences } from './browser-preferences.mjs';

const home = await fs.mkdtemp(path.join(os.tmpdir(), 'nuvora-accessibility-'));
const root = path.join(home, 'project');
await fs.mkdir(root);
let app, browser, releaseDiscovery, releaseHistory;
const errors = [], contrastSamples = [];
const longName = 'project_reports_' + 'long_fragment_'.repeat(12);

try {
  app = await startServer({ dir: path.join(home, 'data'), root });
  const executablePath = process.env.NUVORA_CHROMIUM;
  browser = await chromium.launch(executablePath ? { executablePath, headless: true } : { channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => errors.push(error.message));
  await knownPreferences(page);
  await page.route('**/api/workspace*', async route => {
    const response = await route.fetch();
    const snapshot = await response.json();
    if (!response.ok()) { await route.fulfill({ response }); return; }
    const view = snapshot.view;
    if (!view) { await route.fulfill({ response }); return; }
    view.messages = [{
      id: 'readability-fixture',
      session: view.session.id,
      role: 'assistant',
      text: 'Ordinary chat text stays readable at the normal window and text scale.\n\n' + longName.repeat(3),
      parts: [{ name: longName + '.txt', type: 'text', data: 'Readability fixture' }],
      created: 0,
      input: 38,
      output: 19,
      cost: 0,
    }];
    if (route.request().headers()['x-nuvora-core'] === 'work') {
      const call = { session: view.session.id, plugin: longName, tool: 'verify', mode: 'build',
        name: 'Readability fixture', args: { path: longName }, files: [longName + '.txt'] };
      view.pluginCalls = [
        { ...call, id: 'completed-tool', status: 'done', output: JSON.stringify({ file: longName.repeat(3) }) },
        { ...call, id: 'pending-tool', status: 'pending' },
      ];
    }
    await route.fulfill({ response, json: snapshot });
  });
  await page.goto(app.address + '/work');
  await page.locator('.message-text').waitFor();
  await interfaceLanguage(page, 'en');

  async function measure(selector, minimumSize, pseudo = null) {
    const result = await page.locator(selector).first().evaluate((element, pseudo) => {
      const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      function rgba(color) {
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
        return Array.from(context.getImageData(0, 0, 1, 1).data);
      }
      function overlay(top, bottom) {
        const alpha = top[3] / 255;
        return bottom.map((channel, i) => top[i] * alpha + channel * (1 - alpha));
      }
      function luminance(rgb) {
        const linear = rgb.map(channel => channel / 255).map(value =>
          value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
        return linear[0] * .2126 + linear[1] * .7152 + linear[2] * .0722;
      }
      const layers = [];
      for (let node = element; node; node = node.parentElement) layers.push(rgba(getComputedStyle(node).backgroundColor));
      const background = layers.reverse().reduce((bottom, top) => overlay(top, bottom), [255, 255, 255]);
      const style = getComputedStyle(element, pseudo);
      const foregroundColor = rgba(style.color);
      foregroundColor[3] *= Number(style.opacity);
      const foreground = luminance(overlay(foregroundColor, background)), behind = luminance(background);
      return { size: parseFloat(style.fontSize), contrast: (Math.max(foreground, behind) + .05) / (Math.min(foreground, behind) + .05) };
    }, pseudo);
    assert.ok(result.size >= minimumSize, selector + ' is only ' + result.size + 'px');
    assert.ok(result.contrast >= 4.5, selector + ' contrasts ' + result.contrast.toFixed(2) + ':1');
    contrastSamples.push(result.contrast);
  }

  const textStyles = [
    ['.message-text', 15], ['.message time', 12], ['.message-copy', 12], ['.session-row', 13],
    ['.usage-summary-grid dt', 12], ['.conversation-location h1', 13], ['.sidebar-new', 13],
    ['#prompt', 15], ['#prompt', 15, '::placeholder'], ['.model-add-control', 13], ['.todo-toggle', 13],
    ['.message-attachments > .sent-part', 12], ['.tool-result > div span', 12],
    ['.tool-review-heading span', 12], ['.tool-result pre', 12],
  ];
  for (const [selector, size, pseudo] of textStyles) await measure(selector, size, pseudo);
  const footer = page.locator('[data-feature=preferences]');
  await footer.hover();
  await measure('[data-feature=preferences]', 13);
  await openPreferences(page);
  await measure('.theme-name', 12);
  await measure('.preftab:not(.active)', 13);
  await measure('.preference-media small', 12);
  await page.keyboard.press('Escape');

  const focused = locator => locator.evaluate(element => element === document.activeElement);
  const inside = locator => locator.evaluate(element => element.contains(document.activeElement));
  async function cycle(dialog, first, last) {
    await first.focus();
    await page.keyboard.press('Shift+Tab');
    assert.equal(await focused(last), true, 'Shift+Tab wraps to the final control');
    await page.keyboard.press('Tab');
    assert.equal(await focused(first), true, 'Tab wraps to the first control');
    for (const key of ['Tab', 'Shift+Tab']) {
      for (let i = 0; i < 20; i++) {
        await page.keyboard.press(key);
        assert.equal(await inside(dialog), true, key + ' moved focus behind the modal');
      }
    }
  }

  const modelButton = page.locator('.model-add-control');
  const native = page.locator('#modal');
  async function openModelSettings() {
    await modelButton.click();
    await native.locator('#model-service').selectOption('local:ollama');
    await native.locator('#model-form').waitFor();
  }
  await openModelSettings();
  assert.equal(await focused(native.locator('#model-service')), true);
  await cycle(native, native.locator('#preferences-search'), native.locator('.preferences-save button'));
  await page.locator('.search-shortcut').evaluate(element => element.focus());
  assert.equal(await inside(native), true, 'Programmatic focus stays in the topmost dialog');
  await page.keyboard.press('ControlOrMeta+k');
  assert.equal(await page.locator('.command-palette[open]').count(), 0);
  await page.keyboard.press('Escape');
  await native.waitFor({ state: 'hidden' });
  assert.equal(await focused(modelButton), true, 'Focus returns to the workspace opener');

  const search = page.locator('.search-shortcut');
  const palette = page.locator('.command-palette');
  await search.click();
  const query = palette.locator('input');
  await query.waitFor();
  assert.equal(await focused(query), true);
  await cycle(palette, query, palette.locator('.command-row').last());
  await query.fill('nothing matches this command exactly');
  await palette.locator('.palette-empty').waitFor();
  await cycle(palette, query, palette.locator('.icon-button'));
  await page.keyboard.press('Escape');
  await palette.waitFor({ state: 'hidden' });
  assert.equal(await focused(search), true);

  await page.route('**/api/models', route => new Promise(resolve => {
    releaseDiscovery = () => {
      releaseDiscovery = undefined;
      void route.fulfill({ json: { models: ['stale-provider-result'] } }).then(resolve);
    };
  }));
  await openModelSettings();
  const pending = page.waitForRequest('**/api/models');
  await native.locator('[data-act=discover]').click();
  await pending;
  await page.keyboard.press('Escape');
  await native.waitFor({ state: 'hidden' });
  await openModelSettings();
  const response = page.waitForResponse('**/api/models');
  releaseDiscovery();
  await (await response).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await native.locator('#service-model option[value="model:stale-provider-result"]').count(), 0);
  assert.equal(await native.locator('[data-act=discover]').isEnabled(), true);
  await page.keyboard.press('Escape');
  await page.unroute('**/api/models');

  const lightContrast = Math.min(...contrastSamples);
  const measuredLight = contrastSamples.length;
  contrastSamples.length = 0;
  await interfaceTheme(page, 'dark');
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.main-stage')).backgroundColor === 'rgb(34, 34, 32)');

  async function noHorizontalOverflow(selector) {
    await page.locator(selector).first().evaluate((element, selector) => {
      if (element.scrollWidth > element.clientWidth + 1) {
        throw new Error(selector + ' overflows ' + element.clientWidth + 'px by ' +
          (element.scrollWidth - element.clientWidth) + 'px');
      }
    }, selector);
  }
  for (const viewport of [{ width: 700, height: 560 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    for (const [selector, size, pseudo] of textStyles) await measure(selector, size, pseudo);
    for (const selector of ['.message-scroll', '.message-attachments', '.tool-review', '.tool-result', '.tool-result pre']) {
      await noHorizontalOverflow(selector);
    }
  }
  await page.locator('.mobile-menu').click();
  await openPreferences(page);
  await native.locator('.preftab[data-v=models]').click();
  await native.locator('#model-service').selectOption('local:ollama');
  const longError = 'Provider error ' + longName.repeat(5);
  await page.route('**/api/models', route =>
    route.fulfill({ status: 400, json: { code: 'provider_error', detail: longError } }));
  await native.locator('[data-act=discover]').click();
  await native.locator('#form-error').getByText(/Provider error/).waitFor();
  await noHorizontalOverflow('.prefpage');
  await measure('#form-error', 12);
  await native.locator('.preferences-save button').scrollIntoViewIfNeeded();
  const dialogBounds = await native.boundingBox(), saveBounds = await native.locator('.preferences-save button').boundingBox();
  assert.ok(saveBounds.y + saveBounds.height <= dialogBounds.y + dialogBounds.height + 1);
  await page.keyboard.press('Escape');
  await page.locator('.mobile-close').click();
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.route('**/api/history/search?*', route => {
    const match = title => ({ session: 'fixture', title, main: 0, message: null, snippet: '', time: 0 });
    if (route.request().headers()['x-nuvora-core'] === 'daily') {
      return route.fulfill({ json: { matches: [match('Daily current result')] } });
    }
    return new Promise(resolve => {
      releaseHistory = () => {
        releaseHistory = undefined;
        void route.fulfill({ json: { matches: [match('Stale Work result')] } }).then(resolve);
      };
    });
  });
  const history = page.locator('.history-search');
  await page.locator('[data-feature=history]').click();
  assert.equal(await history.locator('input').evaluate(input => input.maxLength), 100);
  await page.locator('.history-scope input').check();
  await history.locator('input').fill('work history');
  const oldSearch = page.waitForRequest('**/api/history/search?*');
  await history.locator('button').click();
  await oldSearch;
  await page.locator('.panel-heading .icon-button').click();
  await page.locator('.context-panel').waitFor({ state: 'detached' });
  await page.locator('.core-switch button').first().click();
  await page.locator('.main-stage[data-core=daily] #prompt').waitFor();
  await page.locator('[data-feature=history]').click();
  assert.equal(await page.locator('.history-scope input').isChecked(), false);
  await history.locator('input').fill('daily history');
  await history.locator('button').click();
  await page.getByRole('button', { name: /Daily current result/ }).waitFor();
  const lateHistory = page.waitForResponse(response =>
    response.url().includes('/api/history/search') && response.request().headers()['x-nuvora-core'] === 'work');
  releaseHistory();
  await (await lateHistory).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.getByRole('button', { name: /Stale Work result/ }).count(), 0);
  assert.equal(await page.getByRole('button', { name: /Daily current result/ }).count(), 1);

  await page.unroute('**/api/history/search?*');
  await page.route('**/api/history/search?*', route => {
    const term = new URL(route.request().url()).searchParams.get('q');
    const reply = title => route.fulfill({json:{matches:[{session:'fixture',title,main:0,message:null,snippet:'',time:0}]}});
    if (term !== 'slow query') return reply('Changed query result');
    return new Promise(resolve => {
      releaseHistory = () => {
        releaseHistory = undefined;
        return reply('Result from abandoned query').finally(resolve);
      };
    });
  });
  const searchInput = history.locator('input'), searchButton = history.locator('button');
  await searchInput.fill('slow query');
  const pendingSearch = page.waitForRequest('**/api/history/search?*');
  await searchButton.click();
  await pendingSearch;
  await searchInput.fill('changed query');
  const enabledAfterEditing = await searchButton.isEnabled();
  const abandonedResponse = page.waitForResponse('**/api/history/search?*');
  await releaseHistory();
  assert.equal(await (await abandonedResponse).finished(), null);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const staleAfterEditing = Boolean(await page.getByRole('button', {name:/Result from abandoned query/}).count());
  const emptyBeforeSubmitting = Boolean(await page.locator('.history-empty').count());
  await searchButton.click();
  const fresh = page.getByRole('button', {name:/Changed query result/});
  await fresh.waitFor();
  await searchInput.fill('');
  const resultAfterClearing = Boolean(await fresh.count());
  assert.deepEqual({enabledAfterEditing,staleAfterEditing,emptyBeforeSubmitting,resultAfterClearing},
    {enabledAfterEditing:true,staleAfterEditing:false,emptyBeforeSubmitting:false,resultAfterClearing:false});

  assert.deepEqual(errors, []);
  console.log('Keyboard focus, settings navigation, late model results and history scope passed.');
  console.log('Light contrast: ' + measuredLight + ' samples, minimum ' + lightContrast.toFixed(2) + ':1.');
  console.log('Dark contrast: ' + contrastSamples.length + ' samples at 700px and 390px, minimum ' +
    Math.min(...contrastSamples).toFixed(2) + ':1. Long tool output, attachment names and model errors stay in bounds.');
} finally {
  releaseDiscovery?.();
  releaseHistory?.();
  await browser?.close();
  await app?.close();
  await fs.rm(home, { recursive: true, force: true });
}
