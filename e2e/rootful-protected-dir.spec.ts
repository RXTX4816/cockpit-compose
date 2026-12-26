import type { Locator, Page } from '@playwright/test';
import { test, expect } from '@rxtx4816/cockpit-plugin-base-react/e2e';
import { loginWithAdminAccess } from './helpers/admin';
import { dismissStartupPodmanPrompt } from './helpers/base';
import { downStack, downedCard, openYamlEditor, stackRow } from './helpers/stacks';
import { sshExec } from './helpers/vm';

/**
 * Regression coverage for #403: rootful Docker with stacks in a directory only root can enter
 * (root:root 0750, files 0640). The engine side of the plugin worked there because it runs with
 * admin rights, but everything that touched the files themselves ran as the logged-in user.
 *
 * One test per feature. Results are checked over SSH as root wherever something is written or
 * deleted, since the UI alone cannot tell "nothing there" from "not allowed to look".
 *
 * Only `fedora-full` has both Docker sockets, so only there does selecting Rootful mean anything.
 */
const ROOT = '/srv/e2e-protected';
const STACK = 'e2e-secured';
const DIR = `${ROOT}/${STACK}`;
const COMPOSE = `${DIR}/docker-compose.yml`;
const SNAPSHOT = `${COMPOSE}.snapshot.1700000000000`;
const IMAGE = 'busybox:1.37';

const COMPOSE_YAML = `services:
  web:
    image: ${IMAGE}
    command: sleep infinity
    init: true
    # original-marker
  ops:
    image: ${IMAGE}
    command: sleep infinity
    init: true
    profiles: [ops]
`;

/** Runs a script as root on the VM. Base64 keeps YAML and quotes intact through both shells. */
function asRoot(vm: string, script: string, timeout = 60_000): Promise<string> {
  return sshExec(vm, `echo ${Buffer.from(script).toString('base64')} | base64 -d | sudo bash -e`, timeout);
}

const rootReads = async (vm: string, path: string) => asRoot(vm, `cat ${path}`);
const rootStat = async (vm: string, path: string) => (await asRoot(vm, `stat -c '%U:%G %a' ${path}`)).trim();
const exists = async (vm: string, path: string) =>
  (await asRoot(vm, `test -e ${path} && echo yes || echo no`)).trim() === 'yes';

async function resetFixture(vm: string) {
  await asRoot(vm, `
    docker ps -aq --filter label=com.docker.compose.project=${STACK} | xargs -r docker rm -f >/dev/null
    rm -rf ${ROOT} && mkdir -p ${DIR}/data
    cat > ${COMPOSE} <<'YAML'
${COMPOSE_YAML}YAML
    sed 's/original-marker/snapshot-marker/' ${COMPOSE} > ${SNAPSHOT}
    printf 'SECRET_KEY=from-root-env\\n' > ${DIR}/.env
    printf 'services:\\n  addon:\\n    image: ${IMAGE}\\n' > ${DIR}/extra.yml
    printf 'precious-data' > ${DIR}/data/db.txt
    find ${ROOT} -type d -exec chmod 0750 {} +
    find ${ROOT} -type f -exec chmod 0640 {} +
    chown -R root:root ${ROOT}
  `);
}

const startStack = (vm: string, flags = '') =>
  asRoot(vm, `cd ${DIR} && docker compose -f ${COMPOSE} ${flags} up -d --quiet-pull 2>&1`, 120_000);

/** Logs in with admin access and selects the rootful Docker engine. */
async function openRootful(page: Page) {
  await loginWithAdminAccess(page);
  await dismissStartupPodmanPrompt(page);
  await page.getByRole('group', { name: 'Socket mode' }).getByRole('button', { name: 'Rootful', exact: true }).click();
  await expect(page.locator('.cc-footer').getByText('Rootful', { exact: true })).toBeVisible({ timeout: 10_000 });
}

async function scan(page: Page, dir: string) {
  const input = page.getByLabel('Compose directory');
  if (!await input.isVisible()) await page.getByRole('button', { name: 'Import', exact: true }).click();
  await input.fill(dir);
  await input.press('Enter');
}

async function moreAction(page: Page, name: string) {
  await stackRow(page, STACK).getByRole('button', { name: `More actions for ${STACK}` }).click();
  await page.getByRole('menuitem', { name, exact: true }).click();
}

async function createBackup(page: Page, options: { subdirs?: boolean; snapshots?: boolean; dest?: string } = {}) {
  await downedCard(page, STACK).getByRole('button', { name: 'Backup' }).click();
  const modal = page.getByRole('dialog', { name: `Backup ${STACK}` });
  await modal.locator('#bm-dest-dir').fill(options.dest ?? ROOT);
  if (options.subdirs) await modal.locator('#bm-subdirs').check();
  if (options.snapshots) await modal.locator('#bm-snapshots').check();
  const path = await modal.locator('#bm-preview').inputValue();
  await modal.getByRole('button', { name: 'Create backup' }).click();
  await expect(modal.getByText('Backup created', { exact: false })).toBeVisible({ timeout: 15_000 });
  await expect(modal.getByText('Some files were skipped', { exact: false })).toHaveCount(0);
  await modal.getByRole('contentinfo').getByRole('button', { name: 'Close' }).click();
  return path;
}

/** Puts a full archive of the stack in ROOT without going through the UI. */
async function seedArchive(vm: string) {
  const path = `${ROOT}/${STACK}-seed.bak.tar.gz`;
  await asRoot(vm, `tar -czf ${path} -C ${ROOT} ${STACK} && chmod 0600 ${path}`);
  return path;
}

async function openRestore(page: Page, archive: string): Promise<Locator> {
  await page.getByRole('button', { name: 'Restore', exact: true }).click();
  const modal = page.getByRole('dialog', { name: 'Restore stack from backup' });
  await modal.locator('#rm-scan-dir').fill(ROOT);
  await modal.getByRole('button', { name: 'Rescan' }).click();
  await modal.getByRole('radio', { name: archive.split('/').pop()! }).check({ timeout: 10_000 });
  await expect(modal.locator('#rm-new-name')).toBeVisible({ timeout: 10_000 });
  await modal.locator('#rm-target-dir').fill(ROOT);
  return modal;
}

test.beforeEach(async ({ page: _page }, testInfo) => {
  test.skip(testInfo.project.name !== 'fedora-full', 'needs a VM with both Docker sockets, so that Rootful is a real choice');
  test.setTimeout(150_000);
  await resetFixture(testInfo.project.name);
});

test.afterAll(async ({ browserName: _browserName }, testInfo) => {
  if (testInfo.project.name !== 'fedora-full') return;
  await asRoot(testInfo.project.name, `
    docker ps -aq --filter label=com.docker.compose.project=${STACK} | xargs -r docker rm -f >/dev/null
    rm -rf ${ROOT} /home/test/e2e-own`).catch(() => {});
});

test.describe('running stack', () => {
  test.beforeEach(async ({ page }, testInfo) => {
    await startStack(testInfo.project.name);
    await openRootful(page);
    await expect(stackRow(page, STACK)).toBeVisible({ timeout: 15_000 });
  });

  test('expanded row lists the services', async ({ page }) => {
    await page.locator(`#toggle-${STACK}`).click();
    await expect(page.locator(`#expand-${STACK}`).locator('.ct-row', { hasText: 'web' })).toBeVisible({ timeout: 10_000 });
  });

  test('YAML editor reads and saves, and the file stays root-only', async ({ page }, testInfo) => {
    const vm = testInfo.project.name;
    await openYamlEditor(page, STACK);
    const modal = page.getByRole('dialog');
    await expect(modal.locator('.cm-content')).toContainText('original-marker', { timeout: 10_000 });

    await modal.getByRole('button', { name: 'Edit' }).click();
    await modal.locator('.cm-content').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('# edited-marker');
    await modal.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(modal.getByRole('button', { name: 'Edit' })).toBeVisible({ timeout: 10_000 });

    const saved = await rootReads(vm, COMPOSE);
    expect(saved).toContain('original-marker');
    expect(saved).toContain('edited-marker');
    expect(await rootStat(vm, COMPOSE)).toBe('root:root 640');
    const modes = await asRoot(vm, `stat -c '%U:%G %a' ${COMPOSE}.snapshot.*`);
    expect([...new Set(modes.trim().split('\n'))]).toEqual(['root:root 640']);
    // The save left the previous content behind as a second snapshot, and the dialog sees it.
    await expect(modal.getByRole('button', { name: 'History (2)' })).toBeVisible({ timeout: 10_000 });
  });

  test('snapshots are listed, restored and deleted', async ({ page }, testInfo) => {
    const vm = testInfo.project.name;
    await openYamlEditor(page, STACK);
    const modal = page.getByRole('dialog', { name: `Compose file — ${STACK}` });
    await modal.getByRole('button', { name: 'History (1)' }).click({ timeout: 10_000 });
    await modal.getByRole('button', { name: 'Restore', exact: true }).click();
    await expect(modal.locator('.cm-content')).toContainText('snapshot-marker', { timeout: 10_000 });
    await modal.getByRole('button', { name: 'Cancel', exact: true }).click();

    await modal.getByRole('button', { name: 'History (1)' }).click();
    await modal.getByRole('button', { name: 'Delete', exact: true }).click();
    const confirm = page.getByRole('dialog', { name: 'Delete snapshot confirmation' });
    await confirm.getByRole('button', { name: 'Delete snapshot' }).click();
    await expect(confirm).toHaveCount(0, { timeout: 10_000 });
    expect(await exists(vm, SNAPSHOT)).toBe(false);
    expect(await exists(vm, COMPOSE)).toBe(true);
  });

  test('an existing file can be imported and deleted', async ({ page }, testInfo) => {
    const vm = testInfo.project.name;
    await openYamlEditor(page, STACK);
    const modal = page.getByRole('dialog').filter({ hasText: `${STACK} — compose file` });
    await modal.getByRole('button', { name: 'Import', exact: true }).click();
    const importModal = page.getByRole('dialog').filter({ hasText: 'Import existing file' });
    await expect(importModal.locator(`#ym-import-file option[value="${DIR}/extra.yml"]`)).toHaveCount(1, { timeout: 10_000 });
    await importModal.getByRole('button', { name: 'Import', exact: true }).click();
    await expect(modal.locator('.cm-content')).toContainText('addon', { timeout: 10_000 });

    await modal.locator('.ym-delete-file-btn').click();
    const confirm = page.getByRole('dialog').filter({ hasText: 'Delete extra.yml?' });
    await confirm.getByRole('button', { name: 'Delete file', exact: true }).click();
    await expect(confirm).toHaveCount(0, { timeout: 10_000 });
    expect(await exists(vm, `${DIR}/extra.yml`)).toBe(false);
    expect(await exists(vm, COMPOSE)).toBe(true);
  });

  test('env editor finds, reads and saves the file, which stays root-only', async ({ page }, testInfo) => {
    const vm = testInfo.project.name;
    await openYamlEditor(page, STACK);
    await page.getByRole('button', { name: 'Env file' }).click();
    const modal = page.getByRole('dialog', { name: `Env file — ${STACK}` });
    await expect(modal.locator('tr.env-row-entry').first().getByLabel('Variable value'))
      .toHaveValue('from-root-env', { timeout: 10_000 });
    await modal.locator('tr.env-row-entry').first().getByLabel('Variable value').fill('changed-in-ui');
    await modal.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(modal).toHaveCount(0, { timeout: 10_000 });
    expect(await rootReads(vm, `${DIR}/.env`)).toContain('SECRET_KEY=changed-in-ui');
    expect(await rootStat(vm, `${DIR}/.env`)).toBe('root:root 640');
  });

  test('env editor creates a missing file readable by root only', async ({ page }, testInfo) => {
    const vm = testInfo.project.name;
    await asRoot(vm, `rm -f ${DIR}/.env`);
    await openYamlEditor(page, STACK);
    await page.getByRole('button', { name: 'Env file' }).click();
    const modal = page.getByRole('dialog', { name: `Env file — ${STACK}` });
    await modal.getByRole('button', { name: 'Raw', exact: true }).click();
    await modal.locator('.cm-content').click();
    await page.keyboard.type('SECRET_KEY=brand-new');
    await modal.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(modal).toHaveCount(0, { timeout: 10_000 });
    expect(await rootReads(vm, `${DIR}/.env`)).toContain('SECRET_KEY=brand-new');
    expect(await rootStat(vm, `${DIR}/.env`)).toBe('root:root 600');
  });

  test('Scale offers the services', async ({ page }) => {
    await moreAction(page, 'Scale');
    await expect(page.getByRole('dialog', { name: 'Scale services modal' })
      .getByRole('button', { name: 'Increase replicas for web' })).toBeVisible({ timeout: 10_000 });
  });

  test('Shell offers the services', async ({ page }) => {
    await stackRow(page, STACK).getByRole('button', { name: 'Shell' }).click();
    await expect(page.getByRole('dialog', { name: new RegExp(`Shell — ${STACK}`) })
      .locator('#em2-service option[value="web"]')).toBeAttached({ timeout: 10_000 });
  });

  test('Logs offers the services', async ({ page }) => {
    await stackRow(page, STACK).getByRole('button', { name: 'View logs' }).click();
    await expect(page.getByRole('dialog', { name: new RegExp(`Logs — ${STACK}`) })
      .locator('select.lm-select option[value="web"]')).toBeAttached({ timeout: 10_000 });
  });

  test('Run offers the services', async ({ page }) => {
    await moreAction(page, 'Run');
    await expect(page.getByRole('dialog', { name: new RegExp(`Run — ${STACK}`) })
      .locator('#rm-service option[value="web"]')).toBeAttached({ timeout: 10_000 });
  });

  test('Pull names the images it will replace', async ({ page }) => {
    await stackRow(page, STACK).getByRole('button', { name: 'Pull latest images', exact: true }).click();
    await expect(page.getByRole('dialog', { name: new RegExp(`Confirm pull — ${STACK}`) })
      .getByText(IMAGE).first()).toBeVisible({ timeout: 10_000 });
  });
});

test('Down also removes containers of profile services', async ({ page }, testInfo) => {
  const vm = testInfo.project.name;
  await startStack(vm, '--profile ops');
  await openRootful(page);
  await downStack(page, STACK);
  expect((await asRoot(vm, `docker ps -aq --filter label=com.docker.compose.project=${STACK}`)).trim()).toBe('');
});

test('scan finds a stopped stack under its declared name, and Up offers its profiles', async ({ page }, testInfo) => {
  const vm = testInfo.project.name;
  await asRoot(vm, `mkdir -m 0750 ${ROOT}/folder-name && cp -p ${COMPOSE} ${ROOT}/folder-name/ && printf 'COMPOSE_PROJECT_NAME=named-by-env\\n' > ${ROOT}/folder-name/.env`);
  await openRootful(page);
  await scan(page, ROOT);
  await expect(page.locator(`#dss-name-${STACK}`)).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('#dss-name-named-by-env')).toBeVisible();

  await downedCard(page, STACK).getByRole('button', { name: 'Up', exact: true }).click();
  const confirm = page.getByRole('dialog', { name: new RegExp(`Confirm up.*${STACK}`) });
  await expect(confirm.getByRole('checkbox', { name: 'ops' })).toBeVisible({ timeout: 10_000 });
  await expect(confirm.getByText(IMAGE).first()).toBeVisible();
});

test('Create Stack refuses a name whose folder already holds a stack', async ({ page }, testInfo) => {
  const vm = testInfo.project.name;
  const before = await rootReads(vm, COMPOSE);
  await openRootful(page);
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  const modal = page.getByRole('dialog', { name: 'Create new compose stack' });
  await modal.locator('#csm-name').fill(STACK);
  await modal.locator('#csm-dir').fill(ROOT);
  await modal.getByRole('button', { name: 'Manual' }).click();
  await modal.getByRole('button', { name: 'Next' }).click();

  // Unfixed, the dialog moves on and Create replaces the live compose file, so follow it
  // through: the content on disk is what matters, the message only explains it.
  const refused = modal.getByText(`Directory ${DIR} already exists and is not empty`, { exact: false });
  const create = modal.getByRole('button', { name: 'Create', exact: true });
  await expect(refused.or(create).first()).toBeVisible({ timeout: 10_000 });
  if (await create.isVisible()) {
    await create.click();
    await page.getByRole('button', { name: 'Create Anyway' }).click({ timeout: 3_000 }).catch(() => {});
    await expect(modal).toHaveCount(0, { timeout: 10_000 });
  }
  expect(await rootReads(vm, COMPOSE)).toBe(before);
  await expect(refused).toBeVisible();
});

test.describe('backup', () => {
  test('is complete, readable by root only, and leaves nothing else behind', async ({ page }, testInfo) => {
    const vm = testInfo.project.name;
    await openRootful(page);
    await scan(page, ROOT);
    const archive = await createBackup(page, { subdirs: true, snapshots: true });

    expect(await rootStat(vm, archive)).toBe('root:root 600');
    const members = await asRoot(vm, `tar -tzf ${archive}`);
    for (const f of ['docker-compose.yml', '.env', 'extra.yml', 'data/db.txt', SNAPSHOT.split('/').pop()!]) {
      expect(members).toContain(`${STACK}/${f}\n`);
    }
    // Byte-for-byte what is on disk, and no temporary folder next to it.
    await asRoot(vm, `tar -dzf ${archive} -C ${ROOT}`);
    expect((await asRoot(vm, `ls -A ${ROOT}`)).trim().split('\n').sort())
      .toEqual([STACK, archive.split('/').pop()!].sort());
  });

  test('leaves out subdirectories and snapshots unless asked', async ({ page }, testInfo) => {
    const vm = testInfo.project.name;
    await openRootful(page);
    await scan(page, ROOT);
    const archive = await createBackup(page);
    const members = (await asRoot(vm, `tar -tzf ${archive}`)).trim().split('\n').sort();
    expect(members).toEqual([`${STACK}/`, `${STACK}/.env`, `${STACK}/docker-compose.yml`, `${STACK}/extra.yml`]);
  });

  test('of a stack in your own folder includes root-owned data and stays yours', async ({ page }, testInfo) => {
    const vm = testInfo.project.name;
    const own = '/home/test/e2e-own';
    await asRoot(vm, `
      rm -rf ${own} && mkdir -p ${own} && cp -r ${DIR} ${own}/ && chown -R test:test ${own}
      chmod -R u+rwX ${own} && chown -R root:root ${own}/${STACK}/data && chmod 0700 ${own}/${STACK}/data`);
    await openRootful(page);
    await scan(page, own);
    const archive = await createBackup(page, { subdirs: true, dest: own });
    expect(await rootStat(vm, archive)).toBe('test:test 600');
    expect(await asRoot(vm, `tar -tzf ${archive}`)).toContain(`${STACK}/data/db.txt`);
  });

  test('can be deleted from the Restore dialog', async ({ page }, testInfo) => {
    const vm = testInfo.project.name;
    const archive = await seedArchive(vm);
    await openRootful(page);
    const modal = await openRestore(page, archive);
    await modal.getByRole('button', { name: 'Delete backup' }).click();
    await page.getByRole('dialog', { name: 'Delete this backup?' }).getByRole('button', { name: 'Delete', exact: true }).click();
    const confirm = page.getByRole('dialog', { name: 'This action is irreversible' });
    await confirm.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(confirm).toHaveCount(0, { timeout: 10_000 });
    expect(await exists(vm, archive)).toBe(false);
    expect(await exists(vm, COMPOSE)).toBe(true);
  });
});

test.describe('restore', () => {
  const restoreButton = (modal: Locator) => modal.getByRole('button', { name: 'Restore', exact: true });

  test('under a new name recreates every file with its owner and mode', async ({ page }, testInfo) => {
    const vm = testInfo.project.name;
    const archive = await seedArchive(vm);
    await openRootful(page);
    const modal = await openRestore(page, archive);
    await modal.locator('#rm-new-name').fill('e2e-restored');
    await restoreButton(modal).click();
    await expect(modal).toHaveCount(0, { timeout: 15_000 });

    const target = `${ROOT}/e2e-restored`;
    await asRoot(vm, `diff -r ${DIR} ${target}`);
    expect(await rootStat(vm, target)).toBe('root:root 750');
    expect(await rootStat(vm, `${target}/.env`)).toBe('root:root 640');
    // The temporary extraction folder held the secrets too, so it has to be gone.
    expect((await asRoot(vm, `find /tmp /var/tmp -name db.txt 2>/dev/null || true`)).trim()).toBe('');
  });

  test('over another existing folder needs the overwrite confirmation, then replaces it', async ({ page }, testInfo) => {
    const vm = testInfo.project.name;
    const archive = await seedArchive(vm);
    const target = `${ROOT}/e2e-other`;
    await asRoot(vm, `mkdir -m 0750 ${target} && printf 'other-stack' > ${target}/docker-compose.yml`);
    await openRootful(page);
    const modal = await openRestore(page, archive);
    await modal.locator('#rm-new-name').fill('e2e-other');
    await expect(modal.getByText(`Directory ${target} already exists`, { exact: false })).toBeVisible({ timeout: 10_000 });
    await expect(restoreButton(modal)).toBeDisabled();
    expect(await rootReads(vm, `${target}/docker-compose.yml`)).toBe('other-stack');

    await modal.locator('#rm-target-confirm').check();
    await restoreButton(modal).click();
    await expect(modal).toHaveCount(0, { timeout: 15_000 });
    await asRoot(vm, `diff -r ${DIR} ${target}`);
    expect((await asRoot(vm, `ls -A ${ROOT} | grep displaced || true`)).trim()).toBe('');
  });

  test('over the original folder needs the overwrite confirmation, then keeps files the backup lacks', async ({ page }, testInfo) => {
    const vm = testInfo.project.name;
    const archive = await seedArchive(vm);
    await asRoot(vm, `printf 'newer' > ${COMPOSE} && printf 'added-later' > ${DIR}/data/later.txt`);
    await openRootful(page);
    const modal = await openRestore(page, archive);
    await modal.locator('#rm-new-name').fill(STACK);
    await expect(modal.getByText(`Directory ${DIR} already exists`, { exact: false })).toBeVisible({ timeout: 10_000 });
    await expect(restoreButton(modal)).toBeDisabled();
    expect(await rootReads(vm, COMPOSE)).toBe('newer');

    await modal.locator('#rm-target-confirm').check();
    await restoreButton(modal).click();
    await expect(modal).toHaveCount(0, { timeout: 15_000 });
    expect(await rootReads(vm, COMPOSE)).toBe(COMPOSE_YAML);
    expect(await rootReads(vm, `${DIR}/data/later.txt`)).toBe('added-later');
  });
});

test('editing a stack in your own folder does not make its files root\'s', async ({ page }, testInfo) => {
  const vm = testInfo.project.name;
  const own = '/home/test/e2e-own';
  await asRoot(vm, `rm -rf ${own} && mkdir -p ${own} && cp -r ${DIR} ${own}/ && chown -R test:test ${own}`);
  await openRootful(page);
  await scan(page, own);
  // openYamlEditor picks card or row by what is on the page right now, so let the scan finish.
  await expect(downedCard(page, STACK)).toBeVisible({ timeout: 15_000 });
  await openYamlEditor(page, STACK);
  await page.getByRole('button', { name: 'Env file' }).click();
  const modal = page.getByRole('dialog', { name: `Env file — ${STACK}` });
  await modal.locator('tr.env-row-entry').first().getByLabel('Variable value').fill('mine');
  await modal.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(modal).toHaveCount(0, { timeout: 10_000 });
  expect(await rootReads(vm, `${own}/${STACK}/.env`)).toContain('SECRET_KEY=mine');
  expect(await rootStat(vm, `${own}/${STACK}/.env`)).toBe('test:test 640');
});
