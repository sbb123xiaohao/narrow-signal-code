import assert from 'node:assert/strict';

export async function paintAfter(page, response) {
  assert.ok(response.ok(), response.url());
  // Chromium can report ERR_ABORTED after the app has consumed every
  // streamed frame, leaving Playwright's response.finished() pending.
  if (response.headers()['content-type']?.startsWith('application/x-ndjson')) {
    await page.locator('.live-message').waitFor({state:'detached'});
  } else assert.equal(await response.finished(), null);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  return response;
}

export async function whileResponseIsHeld(page, url, trigger, navigate) {
  const release = Promise.withResolvers();
  const hold = async route => {
    await release.promise;
    await route.continue();
  };
  await page.route(url, hold);
  try {
    const response = page.waitForResponse(url);
    await Promise.all([page.waitForRequest(url), trigger()]);
    await navigate();
    release.resolve();
    return await paintAfter(page, await response);
  } finally {
    release.resolve();
    await page.unroute(url, hold);
  }
}

export async function knownPreferences(page) {
  await page.addInitScript(() => { if (window === window.top) localStorage.setItem('nuvora.welcome', 'done'); });
}

export async function interfaceLanguage(page, locale) {
  await saveGeneralPreference(page, form => form.locator('select[name=locale]').selectOption(locale));
  await page.locator(`html[lang="${locale}"]`).waitFor();
}

export async function interfaceTheme(page, theme) {
  await saveGeneralPreference(page, form =>
    form.locator('.theme-option').filter({has:page.locator(`input[name=theme][value=${theme}]`)}).click());
  await page.locator(`html[data-theme=${theme}]`).waitFor();
}

async function saveGeneralPreference(page, change) {
  const modal = page.locator('#modal[open]');
  const navWasOpened = !await modal.count() && await page.locator('.mobile-menu').isVisible()
    && !await page.locator('.app-frame.nav-open').count();
  if (navWasOpened) await page.locator('.mobile-menu').click();
  if (!await modal.count()) await openPreferences(page);
  const form = modal.locator('#general-form');
  if (!await form.count()) await modal.locator('.preftab[data-v=general]').click();
  await change(form);
  await form.locator('button[type=submit]').click();
  await modal.waitFor({state:'hidden'});
  if (navWasOpened) {
    await page.locator('.mobile-close').click();
    await page.waitForFunction(() => document.querySelector('.sidebar').getBoundingClientRect().right <= 0);
  }
}

export async function openPreferences(page) {
  await page.locator('[data-feature=preferences]').click();
}

export async function openWorkspaceTools(page) {
  const menu = page.locator('#workspace-tools:popover-open');
  if (!await menu.count()) await page.locator('[data-feature=tools]').click();
  return menu;
}

export async function openWorkspaceTool(page, feature) {
  const menu = await openWorkspaceTools(page);
  await menu.locator(`[data-feature="${feature}"]`).click();
}

export async function openUsageSummary(page) {
  const summary = (await openWorkspaceTools(page)).locator('.usage-summary');
  if (await summary.getAttribute('open') === null) await summary.locator('summary').click();
}
