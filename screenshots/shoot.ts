import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { test as base, expect } from '@rxtx4816/cockpit-plugin-base-react/e2e';
import { closeDowned, openDowned, stackRow } from '../e2e/helpers/stacks';
import { DEMO_DIR } from './demo';

/** For pictures of the whole page: wide enough that stack names do not wrap. */
export const WIDE = { width: 1360, height: 800 };

const OUT = path.resolve(import.meta.dirname, '../docs/assets/screenshots');

export interface Shot {
  /** File name in docs/assets/screenshots/, without the extension. */
  name: string;
  theme?: 'dark' | 'light';
  layout?: 'poweruser' | 'pretty' | 'minimal' | 'unix';
  /** Window size, when the default does not fit the content. */
  size?: { width: number; height: number };
  /** Brings the page into place. Returns what to photograph, or nothing for the whole page. */
  steps: (page: Page) => Promise<Locator | void>;
}

const test = base.extend<{ setup: void; theme: string; layout: string }>({
  theme: ['dark', { option: true }],
  layout: ['poweruser', { option: true }],
  // Set before the first page loads: the app reads both once, at start.
  setup: [async ({ context, theme, layout }, use) => {
    await context.addInitScript(([style, view]) => {
      localStorage.setItem('shell:style', style);
      localStorage.setItem('cockpit-compose:layout', view);
    }, [theme, layout]);
    await use();
  }, { auto: true }],
});

/** Scans the demo directory, so the downed stacks are known. Leaves the dialog open. */
export async function scanDemo(page: Page) {
  await openDowned(page);
  await page.getByLabel('Compose directory').fill(DEMO_DIR);
  await page.getByLabel('Compose directory').press('Enter');
  await expect(page.getByRole('dialog').getByText('vaultwarden', { exact: true })).toBeVisible();
}

/** Opens a stack's container list. Only for the default (poweruser) layout. */
export async function expand(page: Page, stack: string) {
  await page.locator(`#toggle-${stack}`).click();
  await expect(page.locator(`#expand-${stack}`).locator('.ct-row').nth(2)).toBeVisible();
}

export function takeShots(shots: Shot[]) {
  for (const shot of shots) {
    test.describe(() => {
      test.use({
        theme: shot.theme ?? 'dark',
        layout: shot.layout ?? 'poweruser',
        colorScheme: shot.theme ?? 'dark',
        ...(shot.size && { viewport: shot.size }),
      });
      test(shot.name, async ({ pluginPage: page }) => {
        await expect(stackRow(page, 'nextcloud')).toBeVisible({ timeout: 20_000 });
        await scanDemo(page);
        await closeDowned(page);
        const target = await shot.steps(page);
        // CPU and memory of the four stacks that run; they load after the rows do.
        // The minimal layout shows neither.
        if (!target && shot.layout !== 'minimal') await expect(page.getByText(/\d[KM]iB$/)).toHaveCount(4, { timeout: 30_000 });
        // No focus ring or hover left over from the steps; time for fades and live values.
        await page.mouse.move(0, 0);
        await page.evaluate(() => {
          const focused = document.activeElement;
          // Not the terminal's textarea: without focus it hides its cursor.
          if (focused instanceof HTMLInputElement || focused instanceof HTMLButtonElement) focused.blur();
        });
        await page.waitForTimeout(1500);
        const file = path.join(OUT, `${shot.name}.png`);
        await (target ?? page).screenshot({ path: file, animations: 'disabled', caret: 'hide' });
      });
    });
  }
}
