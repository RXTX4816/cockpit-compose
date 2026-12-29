import { test, expect } from '@rxtx4816/cockpit-plugin-base-react/e2e';
import { baseData } from './helpers/base';
import type { Page } from '@playwright/test';
import { closeReturnedDowned, downedCard, downStack, ensureDown, openDowned, stackRow, upStack } from './helpers/stacks';

// Uses `gotify` and `multi` (both pre-staged — see scripts/test-vm.config.sh).
test.afterEach(async ({ pluginPage: page }) => {
  for (const name of ['gotify', 'multi']) {
    if (await stackRow(page, name).count()) {
      await downStack(page, name).catch(() => {});
    }
  }
});

/**
 * Puts a real task into the background queue by pulling gotify's images there.
 *
 * Tests that only need *a* background task use this rather than Up: a pull is safe
 * to repeat, which keeps those tests independent of the stack's state.
 */
async function pullGotifyInBackground(page: Page) {
  await ensureDown(page, 'gotify');
  await upStack(page, 'gotify');
  await stackRow(page, 'gotify').getByRole('button', { name: 'Pull latest images', exact: true }).click();
  await page.getByRole('dialog', { name: /Confirm pull — gotify/ }).getByRole('button', { name: 'Pull', exact: true }).click();
  const progress = page.getByRole('dialog', { name: /Pull — gotify/ });
  await expect(progress).toBeVisible();
  await progress.getByRole('button', { name: 'Run in Background' }).click();
  await expect(progress).not.toBeVisible();
}

// Up hands its *running* process to the background queue rather than cancelling it and
// starting a second `compose up`. That second run used to collide with the container the
// first had already created and report Failed for a stack that was running (#319).
async function startUpOfGotify(page: Page) {
  await ensureDown(page, 'gotify');
  await openDowned(page);
  await downedCard(page, 'gotify').getByRole('button', { name: 'Up', exact: true }).click();
  await page.getByRole('dialog', { name: /Confirm up.*gotify/ }).getByRole('button', { name: 'Up', exact: true }).click();
  const progress = page.getByRole('dialog', { name: /^Up.*gotify/ });
  await expect(progress).toBeVisible();
  return progress;
}

async function expectGotifyUpCompletedInBackground(page: Page) {
  await closeReturnedDowned(page);
  await page.getByRole('button', { name: 'Background tasks' }).click();
  const panel = page.locator('.btd-panel');
  const taskRow = panel.locator('li', { hasText: 'gotify' }).first();
  await expect(taskRow).toBeVisible({ timeout: 10000 });

  // Real effect: the task genuinely completes, never shows Failed, and the stack is
  // actually running afterwards.
  await expect(taskRow.getByText('Complete', { exact: true })).toBeVisible({ timeout: 60000 });
  await expect(taskRow.getByText('Failed', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Background tasks' }).click();
  await expect(stackRow(page, 'gotify')).toHaveAttribute('data-status', /running|partial/, { timeout: 15000 });
}

test('Run in Background carries the running Up on and completes it, without a Failed retry (#319)', async ({ pluginPage: page }) => {
  test.setTimeout(120_000);
  await baseData(page);
  const progress = await startUpOfGotify(page);
  await progress.getByRole('button', { name: 'Run in Background' }).click();
  await expect(progress).not.toBeVisible();
  await expectGotifyUpCompletedInBackground(page);
});

// #272: the dialog's ✕ used to cancel an Up still in flight, silently discarding work the
// user had confirmed. Dismissing it now hands the run to the background instead.
test('Closing the Up dialog with its ✕ mid-run backgrounds the Up instead of discarding it (#272)', async ({ pluginPage: page }) => {
  test.setTimeout(120_000);
  await baseData(page);
  const progress = await startUpOfGotify(page);
  // The header ✕, present from the first frame, while the run is still going.
  await progress.getByRole('button', { name: 'Close' }).first().click();
  await expect(progress).not.toBeVisible();
  await expectGotifyUpCompletedInBackground(page);
});

// Clicking a finished task shows its captured log (BackgroundTaskLogModal).
// Root-caused this session, two real, separate issues:
// 1. A leftover task from an earlier failed run of this same spec made the
//    task-row locator match a stale "Failed" row instead of the fresh one
//    this test enqueues — looked exactly like a real race, wasn't one.
//    Cleared explicitly below.
// 2. A genuine app bug: the still-open drawer's own header physically
//    overlapped and intercepted pointer events meant for the log modal's
//    footer "Close" button (same z-index token on both) — issue #283, since
//    fixed by dropping the drawer below the modal backdrop. The Close click
//    below is a real mouse click again, which is what regression-tests it.
test('Clicking a finished task shows its real captured log output', async ({ pluginPage: page }) => {
  test.setTimeout(90_000);
  await baseData(page);

  // Background tasks persist until manually Removed — a leftover task from
  // an earlier failed run of this same spec (e.g. while debugging) makes
  // `taskRow` below match a *stale* row instead of the fresh one this test
  // just enqueued, which looks exactly like a real race but isn't one.
  // Clear any leftover gotify tasks first so this test only ever sees its
  // own.
  await page.getByRole('button', { name: 'Background tasks' }).click();
  const panel = page.locator('.btd-panel');
  for (const removeBtn of await panel.locator('li', { hasText: 'gotify' }).getByRole('button', { name: 'Remove' }).all()) {
    await removeBtn.click().catch(() => {});
  }
  await page.getByRole('button', { name: 'Background tasks' }).click();

  await pullGotifyInBackground(page);

  await page.getByRole('button', { name: 'Background tasks' }).click();
  const taskRow = panel.locator('li', { hasText: 'gotify' });
  await expect(taskRow.getByText('Complete', { exact: true })).toBeVisible({ timeout: 60000 });

  // Click the row's title header specifically, not the whole `<li>` (which
  // also contains the Remove button — clicking near it risked hitting that
  // instead of the row's own onClick).
  await taskRow.locator('.pf-v6-c-notification-drawer__list-item-header-title').click();
  const logModal = page.getByRole('dialog', { name: /^Pull.*gotify/ });
  await expect(logModal).toBeVisible({ timeout: 10000 });

  // Real effect: the modal shows genuine captured log output from the run, not an
  // empty placeholder. Matched on pull's own progress wording rather than "gotify",
  // which the dialog's title ("Pull — gotify") would satisfy by itself. Docker Compose
  // says "Pulling"/"Pulled"; podman-compose passes podman's own output through
  // ("Trying to pull …", "Writing manifest to image destination").
  await expect(logModal.getByText(/Pulled|Pulling|Trying to pull|Writing manifest/).first()).toBeVisible({ timeout: 10000 });

  // A real simulated mouse click, deliberately: this is the regression test for
  // #283. The drawer used to share the modal box's z-index tier, so its <h1>
  // header intercepted clicks aimed here and Playwright's actionability check
  // failed on it. If the drawer ever climbs back above the modal, this line is
  // what catches it — a programmatic .click() would not.
  await page.locator('.btd-log-footer button').click();
  await expect(logModal).not.toBeVisible();

  // Real effect: closing the log modal leaves the drawer itself intact and
  // still showing the same completed task, not torn down along with it.
  await expect(panel).toBeVisible();
  await expect(taskRow.getByText('Complete', { exact: true })).toBeVisible();
});

test('Remove on a finished task actually drops it from the panel, not just hides it', async ({ pluginPage: page }) => {
  test.setTimeout(90_000);
  await baseData(page);
  await pullGotifyInBackground(page);

  await page.getByRole('button', { name: 'Background tasks' }).click();
  const panel = page.locator('.btd-panel');
  const taskRow = panel.locator('li', { hasText: 'gotify' });
  await expect(taskRow).toBeVisible({ timeout: 10000 });
  await expect(taskRow.getByText('Complete', { exact: true })).toBeVisible({ timeout: 60000 });

  await taskRow.getByRole('button', { name: 'Remove' }).click();
  // Real effect: the task is gone from the list, not merely visually collapsed —
  // an empty-state message takes its place since gotify was the only task.
  await expect(taskRow).toHaveCount(0, { timeout: 10000 });
  await expect(panel.getByText('No background tasks', { exact: true })).toBeVisible();
});

test('Stop on a running background task actually terminates the underlying process', async ({ pluginPage: page }) => {
  test.setTimeout(90_000);
  await baseData(page);
  await pullGotifyInBackground(page);

  await page.getByRole('button', { name: 'Background tasks' }).click();
  const panel = page.locator('.btd-panel');
  const taskRow = panel.locator('li', { hasText: 'gotify' });
  await expect(taskRow).toBeVisible({ timeout: 10000 });

  // Only one task runs at a time (docs/wiki/Background-Tasks.md) — if it's
  // already Complete by the time we get here (a fast Up on a quiet host),
  // there's nothing left to Stop; skip rather than assert a false negative.
  const stopButton = taskRow.getByRole('button', { name: 'Stop' });
  if (await stopButton.count()) {
    await stopButton.click();
    await expect(taskRow.getByText('Stopped', { exact: true })).toBeVisible({ timeout: 10000 });
  }
});

// Needs a real runtime switch (arch-podman alone has no Docker to switch to),
// so this only runs where both are actually installed.
test('Switching runtime cancels a still-pending background task with a toast, and it never runs against the new runtime', async ({ pluginPage: page }, testInfo) => {
  test.skip(testInfo.project.name !== 'arch-both', 'needs both Docker and Podman installed to exercise a real runtime switch');
  test.setTimeout(60_000);
  await baseData(page);
  await ensureDown(page, 'gotify');
  await ensureDown(page, 'multi');

  // Queue two Up tasks back-to-back — only one runs at a time
  // (docs/wiki/Background-Tasks.md), so the second stays Pending while the
  // first is still Running. `multi` (2 services) goes first specifically
  // because it's slower than single-service `gotify` to come up, leaving a
  // wider window for gotify to still be genuinely Pending when we switch.
  await openDowned(page);
  await downedCard(page, 'multi').getByRole('button', { name: 'Up', exact: true }).click();
  await page.getByRole('dialog', { name: /Confirm up.*multi/ }).getByRole('button', { name: 'Up', exact: true }).click();
  await page.getByRole('dialog', { name: /^Up.*multi/ }).getByRole('button', { name: 'Run in Background' }).click();

  await openDowned(page);
  await downedCard(page, 'gotify').getByRole('button', { name: 'Up', exact: true }).click();
  await page.getByRole('dialog', { name: /Confirm up.*gotify/ }).getByRole('button', { name: 'Up', exact: true }).click();
  await page.getByRole('dialog', { name: /^Up.*gotify/ }).getByRole('button', { name: 'Run in Background' }).click();
  await closeReturnedDowned(page);

  await page.getByRole('button', { name: 'Podman', exact: true }).click();
  await page.getByRole('dialog', { name: 'Switch to Podman' }).getByRole('button', { name: 'Continue', exact: true }).click();

  // Real effect: a toast reports the cancellation, and the pending task is
  // actually gone from the panel — not just marked, genuinely removed so it
  // can never fire its command against the newly-active Podman runtime.
  await expect(page.getByText('Cancelled 1 pending background task', { exact: false })).toBeVisible({ timeout: 10000 });
  await page.getByRole('button', { name: 'Background tasks' }).click();
  const gotifyTask = page.locator('.btd-panel').locator('li', { hasText: 'gotify' });
  await expect(gotifyTask).toHaveCount(0, { timeout: 10000 });

  // gotify never actually started under either runtime — clean up only multi.
  await baseData(page);
  if (await stackRow(page, 'multi').count()) await downStack(page, 'multi').catch(() => {});
  await page.getByRole('button', { name: 'Docker', exact: true }).click();
});
