import type { Page } from '@playwright/test';
import { test, expect } from '@rxtx4816/cockpit-plugin-base-react/e2e';
import { loginWithAdminAccess } from './helpers/admin';
import { dismissStartupPodmanPrompt } from './helpers/base';
import { switchRuntime } from './helpers/runtime';
import { stackRow } from './helpers/stacks';
import { sshExec } from './helpers/vm';

/**
 * Found alongside #403: Prune listed what the rootful engine holds but deleted as the logged-in
 * user. On Podman, where each user has a separate store, that means the preview showed one
 * store and the deletion hit the other one: rootful kept everything, and same-named resources
 * of the user's own rootless Podman were removed instead.
 *
 * So every resource here exists twice, once per store, and each test checks both sides.
 * Docker cannot show this on the test VM, because the test user is in the `docker` group.
 */
const PROJECT = 'e2e-twin';
const IMAGE = 'localhost/e2e-twin-image';
const BASE_IMAGE = 'docker.io/library/busybox:1.37';
const LABEL = `com.docker.compose.project=${PROJECT}`;

type Store = 'rootful' | 'rootless';
const podman = (vm: string, store: Store, script: string, timeout = 60_000) =>
  sshExec(vm, script.replaceAll('PODMAN', store === 'rootful' ? 'sudo podman' : 'podman'), timeout);

async function cleanup(vm: string, store: Store) {
  await podman(vm, store, `
    PODMAN ps -aq --filter label=${LABEL} | xargs -r -n1 PODMAN rm -f -t 0 >/dev/null
    PODMAN volume rm -f ${PROJECT}_data >/dev/null 2>&1
    PODMAN network rm -f ${PROJECT}_net >/dev/null 2>&1
    PODMAN rmi ${IMAGE}:old ${IMAGE}:current >/dev/null 2>&1
    true`);
}

/** One exited container, one unused volume and network, one unused image tag. */
async function seed(vm: string, store: Store) {
  await cleanup(vm, store);
  await podman(vm, store, `set -e
    PODMAN image exists ${BASE_IMAGE} || PODMAN pull -q ${BASE_IMAGE} >/dev/null
    PODMAN tag ${BASE_IMAGE} ${IMAGE}:old
    PODMAN tag ${BASE_IMAGE} ${IMAGE}:current
    PODMAN volume create --label ${LABEL} ${PROJECT}_data >/dev/null
    PODMAN network create --label ${LABEL} ${PROJECT}_net >/dev/null
    PODMAN run --name ${PROJECT}-web-1 --label ${LABEL} --label com.docker.compose.service=web ${IMAGE}:current true`, 120_000);
}

async function inventory(vm: string, store: Store) {
  const out = await podman(vm, store, `
    PODMAN ps -a --filter label=${LABEL} --format 'container {{.Names}}'
    PODMAN volume ls --filter label=${LABEL} --format 'volume {{.Name}}'
    PODMAN network ls --filter label=${LABEL} --format 'network {{.Name}}'
    PODMAN images --format 'image {{.Repository}}:{{.Tag}}' | grep ${IMAGE} || true`);
  return out.trim().split('\n').filter(Boolean).sort();
}

const FULL = [
  `container ${PROJECT}-web-1`,
  `image ${IMAGE}:current`,
  `image ${IMAGE}:old`,
  `network ${PROJECT}_net`,
  `volume ${PROJECT}_data`,
];

async function openRootfulPodman(page: Page) {
  await loginWithAdminAccess(page);
  await dismissStartupPodmanPrompt(page);
  await switchRuntime(page, 'podman');
  // Until detection finishes, the Socket mode buttons still belong to Docker.
  await expect(page.getByRole('button', { name: 'Podman', exact: true })).toHaveAttribute('aria-pressed', 'true', { timeout: 15_000 });
  await page.getByRole('group', { name: 'Socket mode' }).getByRole('button', { name: 'Rootful', exact: true }).click();
  await expect(page.locator('.cc-footer').getByText('Rootful', { exact: true })).toBeVisible({ timeout: 10_000 });
}

test.beforeEach(async ({ page: _page }, testInfo) => {
  const vm = testInfo.project.name;
  test.skip(vm !== 'fedora-full', 'needs a VM with both Podman sockets');
  test.setTimeout(240_000);
  await seed(vm, 'rootful');
  await seed(vm, 'rootless');
  expect(await inventory(vm, 'rootful')).toEqual(FULL);
  expect(await inventory(vm, 'rootless')).toEqual(FULL);
});

test.afterEach(async ({ page: _page }, testInfo) => {
  if (testInfo.project.name !== 'fedora-full') return;
  await cleanup(testInfo.project.name, 'rootful');
  await cleanup(testInfo.project.name, 'rootless');
});

test('per-stack Prune in rootful mode removes from the rootful store only', async ({ page }, testInfo) => {
  const vm = testInfo.project.name;
  await openRootfulPodman(page);
  const row = stackRow(page, PROJECT);
  await expect(row).toBeVisible({ timeout: 20_000 });
  await row.getByRole('button', { name: `More actions for ${PROJECT}` }).click();
  await page.getByRole('menuitem', { name: 'Prune' }).click();

  const select = page.getByRole('dialog', { name: `Prune resources — ${PROJECT}` });
  for (const id of ['images', 'containers', 'volumes', 'networks']) await select.locator(`#prune-${id}`).check();
  await select.getByRole('button', { name: 'Preview' }).click();
  const preview = page.getByRole('dialog', { name: `Confirm prune — ${PROJECT}` });
  await expect(preview.getByText(`${IMAGE}:old`, { exact: false })).toBeVisible({ timeout: 15_000 });
  await preview.getByRole('button', { name: 'Prune selected' }).click();

  // The rootless store first: that is where unrelated data would be lost.
  await expect.poll(() => inventory(vm, 'rootful'), { timeout: 20_000 }).not.toContain(`image ${IMAGE}:old`).catch(() => {});
  expect(await inventory(vm, 'rootless')).toEqual(FULL);
  const left = await inventory(vm, 'rootful');
  expect(left).not.toContain(`container ${PROJECT}-web-1`);
  expect(left).not.toContain(`image ${IMAGE}:old`);
  expect(left).not.toContain(`network ${PROJECT}_net`);
  expect(left).not.toContain(`volume ${PROJECT}_data`);
  await expect(preview).toHaveCount(0);
});

test('Prune images in rootful mode removes from the rootful store only', async ({ page }, testInfo) => {
  const vm = testInfo.project.name;
  for (const store of ['rootful', 'rootless'] as const) await podman(vm, store, `PODMAN rm -f -t 0 ${PROJECT}-web-1 >/dev/null`);
  await openRootfulPodman(page);
  await page.getByRole('button', { name: 'Prune images', exact: true }).first().click();
  const modal = page.getByRole('dialog', { name: 'Prune unused images (all stacks)' });
  await expect(modal.getByText(IMAGE, { exact: false }).first()).toBeVisible({ timeout: 20_000 });
  await modal.locator('#prune-global-confirm').check();
  await modal.getByRole('button', { name: 'Prune', exact: true }).click();
  await expect(modal.getByText('Done', { exact: false })).toBeVisible({ timeout: 60_000 });

  expect(await inventory(vm, 'rootless')).toContain(`image ${IMAGE}:old`);
  const left = await inventory(vm, 'rootful');
  expect(left).not.toContain(`image ${IMAGE}:old`);
  expect(left).not.toContain(`image ${IMAGE}:current`);
});
