import { test, expect } from '@rxtx4816/cockpit-plugin-base-react/e2e';
import { baseData } from './helpers/base';
import { closeDowned, downedCard, downedDialog, downStack, ensureDown, openDowned, stackRow, upStack } from './helpers/stacks';

// #409: with many stacks the bottom buttons and the downed stacks used to sit far below the
// list. The bar is now fixed under it and the downed stacks have their own dialog.
test.afterEach(async ({ pluginPage: page }) => {
  for (const name of ['gotify', 'multi']) {
    if (await stackRow(page, name).count()) {
      await downStack(page, name).catch(() => {});
    }
  }
});

test('The dialog makes way for a stack\'s own dialog and returns with its results and selection', async ({ pluginPage: page }) => {
  test.setTimeout(60_000);
  await baseData(page);
  await ensureDown(page, 'gotify');
  await ensureDown(page, 'multi');
  await openDowned(page);

  // Hidden until the row is hovered or something is selected, hence force.
  const checkbox = downedCard(page, 'gotify').locator('input[type="checkbox"]');
  await checkbox.check({ force: true });
  const found = await page.locator('.dss-stack-name').count();

  await downedCard(page, 'multi').getByRole('button', { name: 'Backup' }).click();
  const backup = page.getByRole('dialog', { name: 'Backup multi' });
  await expect(backup).toBeVisible();
  await expect(downedDialog(page)).toHaveCount(0);

  await backup.getByRole('button', { name: 'Cancel' }).click();
  await expect(downedDialog(page)).toBeVisible();
  await expect(checkbox).toBeChecked();
  await expect(downedCard(page, 'multi').locator('input[type="checkbox"]')).not.toBeChecked();
  await expect(page.locator('.dss-stack-name')).toHaveCount(found);
});

test('After a down, the notice leads straight to the stack in the dialog', async ({ pluginPage: page }) => {
  test.setTimeout(90_000);
  await baseData(page);
  await ensureDown(page, 'gotify');
  await upStack(page, 'gotify');
  await downStack(page, 'gotify');

  await expect(page.getByText('gotify is now in the downed stacks')).toBeVisible();
  await page.getByRole('button', { name: 'Show', exact: true }).click();
  await expect(downedDialog(page)).toBeVisible();
  await expect(downedCard(page, 'gotify')).toBeVisible();
  await closeDowned(page);
});

test('The bottom bar stays in view while only the stack list scrolls', async ({ pluginPage: page }) => {
  test.setTimeout(90_000);
  await baseData(page);
  for (const name of ['gotify', 'multi']) {
    await ensureDown(page, name);
    await upStack(page, name);
  }
  // Low enough for the list to overflow; below 480px the page scrolls as a whole (App.css).
  await page.setViewportSize({ width: 1280, height: 500 });
  await stackRow(page, 'multi').locator('[aria-controls="expand-multi"]').click();

  const entries = page.getByTestId('sv-entries');
  await expect.poll(() => entries.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0);

  const bar = [
    page.getByRole('button', { name: 'Create', exact: true }),
    page.getByRole('button', { name: /^Downed stacks/ }),
  ];
  for (const button of bar) await expect(button).toBeInViewport({ ratio: 1 });
  await entries.evaluate(el => el.scrollTo(0, el.scrollHeight));
  await expect.poll(() => entries.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  for (const button of bar) await expect(button).toBeInViewport({ ratio: 1 });
});
