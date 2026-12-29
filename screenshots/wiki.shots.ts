import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { downedCard, openDowned, stackRow } from '../e2e/helpers/stacks';
import { BACKUP_DIR, DEMO_DIR, VM } from './demo';
import { takeShots, WIDE } from './shoot';
import { sshExec } from '../e2e/helpers/vm';

const dialog = (page: Page, name: string | RegExp) => page.getByRole('dialog', { name });
const button = (page: Page, stack: string, name: string) => stackRow(page, stack).getByRole('button', { name, exact: true });

async function menu(page: Page, stack: string, item: string) {
  await button(page, stack, `More actions for ${stack}`).click();
  await page.getByRole('menuitem', { name: item, exact: true }).click();
}

async function select(page: Page, stacks: string[]) {
  // Hidden until the row is hovered or something is selected, hence force.
  for (const stack of stacks) await stackRow(page, stack).locator('input[type="checkbox"]').check({ force: true });
}

async function startCreate(page: Page, method: string) {
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  const modal = page.getByRole('dialog');
  await modal.locator('#csm-name').fill('bookstack');
  await modal.locator('#csm-dir').fill(DEMO_DIR);
  await modal.getByRole('button', { name: method }).click();
  return modal;
}

async function backUp(page: Page) {
  await button(page, 'nextcloud', 'Backup').click();
  const modal = dialog(page, 'Backup nextcloud');
  await modal.locator('#bm-dest-dir').fill(BACKUP_DIR);
  return modal;
}

takeShots([
  { name: 'layout-pretty', layout: 'pretty', size: WIDE, steps: async () => {} },
  { name: 'layout-minimal', layout: 'minimal', size: WIDE, steps: async () => {} },
  { name: 'layout-unix', layout: 'unix', size: WIDE, steps: async () => {} },
  {
    name: 'yaml-editor',
    steps: async page => {
      await button(page, 'nextcloud', 'Edit compose file').click();
      const modal = page.getByRole('dialog');
      await expect(modal.locator('.cm-content')).toContainText('nextcloud:31');
      return modal;
    },
  },
  {
    name: 'env-editor',
    steps: async page => {
      await button(page, 'nextcloud', 'Edit compose file').click();
      await page.getByRole('dialog').getByRole('button', { name: 'Env file' }).click();
      const modal = page.getByRole('dialog').filter({ has: page.locator('tr.env-row-entry') });
      await expect(modal.locator('tr.env-row-entry')).toHaveCount(3);
      return modal;
    },
  },
  {
    name: 'logs',
    steps: async page => {
      await button(page, 'nextcloud', 'View logs').click();
      const modal = dialog(page, /Logs — nextcloud/);
      await expect(modal.getByText('Could not reach the update server')).toBeVisible();
      return modal;
    },
  },
  {
    name: 'stack-info',
    steps: async page => {
      await button(page, 'nextcloud', 'Stack info').click();
      const modal = dialog(page, /Info — nextcloud/);
      await expect(modal.getByText('nextcloud:31-apache').first()).toBeVisible();
      return modal;
    },
  },
  {
    name: 'events',
    steps: async page => {
      await menu(page, 'nextcloud', 'Events');
      const modal = dialog(page, /Events — nextcloud/);
      await expect(modal.getByRole('button', { name: 'Stop' })).toBeVisible();
      await sshExec(VM, `cd ${DEMO_DIR}/nextcloud && docker compose restart cache 2>&1`, 30_000);
      await expect(modal.locator('.em-table tr').nth(4)).toBeVisible({ timeout: 20_000 });
      return modal;
    },
  },
  {
    name: 'process-viewer',
    steps: async page => {
      await menu(page, 'nextcloud', 'Top');
      const modal = dialog(page, /Top — nextcloud/);
      await expect(modal.getByRole('columnheader', { name: 'PID' }).first()).toBeVisible();
      return modal;
    },
  },
  {
    name: 'shell',
    steps: async page => {
      await button(page, 'nextcloud', 'Shell').click();
      const modal = dialog(page, /Shell — nextcloud/);
      await modal.getByRole('button', { name: 'Open shell' }).click();
      await expect(modal.locator('.em2-terminal .xterm')).toBeVisible();
      await page.waitForTimeout(1500);
      await modal.locator('.em2-terminal .xterm').click();
      await page.keyboard.type('ls\n');
      return modal;
    },
  },
  {
    name: 'run-command',
    steps: async page => {
      await menu(page, 'nextcloud', 'Run');
      const modal = dialog(page, /Run — nextcloud/);
      await modal.locator('#rm-service').selectOption('app');
      await modal.locator('#rm-command').fill('php occ files:scan --all');
      return modal;
    },
  },
  {
    name: 'scale',
    steps: async page => {
      await menu(page, 'nextcloud', 'Scale');
      return dialog(page, 'Scale services modal');
    },
  },
  {
    name: 'create-stack',
    steps: page => startCreate(page, 'Template'),
  },
  {
    name: 'create-stack-template',
    steps: async page => {
      const modal = await startCreate(page, 'Template');
      await modal.getByRole('button', { name: 'Next' }).click();
      await modal.getByText('Small (app + db)').click();
      await expect(modal.locator('.cm-content')).toBeVisible();
      return modal;
    },
  },
  { name: 'backup', steps: backUp },
  {
    name: 'restore',
    steps: async page => {
      const backup = await backUp(page);
      await backup.getByRole('button', { name: 'Create backup' }).click();
      await backup.getByRole('contentinfo').getByRole('button', { name: 'Close' }).click({ timeout: 20_000 });
      await page.getByRole('button', { name: 'Restore', exact: true }).click();
      const modal = dialog(page, 'Restore stack from backup');
      await modal.locator('#rm-scan-dir').fill(BACKUP_DIR);
      await modal.getByRole('button', { name: 'Rescan' }).click();
      await modal.getByRole('radio').first().check();
      await expect(modal.locator('#rm-new-name')).toBeVisible();
      return modal;
    },
  },
  {
    name: 'prune',
    steps: async page => {
      await menu(page, 'nextcloud', 'Prune');
      return dialog(page, /Prune resources — nextcloud/);
    },
  },
  {
    name: 'delete-stack',
    steps: async page => {
      await openDowned(page);
      await downedCard(page, 'freshrss').getByRole('button', { name: 'Delete compose file' }).click();
      return page.getByRole('dialog');
    },
  },
  { name: 'bulk-actions', size: WIDE, steps: page => select(page, ['homeassistant', 'jellyfin']) },
  {
    name: 'bulk-confirm',
    steps: async page => {
      await select(page, ['homeassistant', 'jellyfin']);
      await page.getByTestId('sv-bulk-bar').getByRole('button', { name: 'Down (remove containers)' }).click();
      return dialog(page, 'Confirm bulk action');
    },
  },
  {
    // Last: this one restarts stacks.
    name: 'background-tasks',
    size: WIDE,
    steps: async page => {
      await select(page, ['homeassistant', 'jellyfin']);
      await page.getByTestId('sv-bulk-bar').getByRole('button', { name: 'Restart' }).click();
      await dialog(page, 'Confirm bulk action').getByRole('button', { name: 'Restart', exact: true }).click();
      await page.getByRole('button', { name: 'Background tasks' }).click();
    },
  },
]);
