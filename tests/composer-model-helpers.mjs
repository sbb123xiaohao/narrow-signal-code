// Callers can hold the settings response to exercise pending saves.
export async function chooseSavedModel(page, id) {
  await page.locator('.model-select').click();
  const menu = page.locator('.composer-model-menu:popover-open');
  await menu.locator('.composer-model-option[data-provider-id=' + JSON.stringify(id) + ']').click();
}
