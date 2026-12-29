import { DEMO_DIR, tearDownDemo } from './demo';

export default async function teardown() {
  if (process.env.SCREENSHOTS_KEEP) {
    console.log(`Demo stacks left up in ${DEMO_DIR}; the next run replaces them.`);
    return;
  }
  await tearDownDemo();
}
