import { setUpDemo, tearDownDemo } from './demo';

export default async function setup() {
  try {
    await setUpDemo();
  } catch (error) {
    // Playwright skips the teardown when the setup fails.
    await tearDownDemo().catch(() => {});
    throw error;
  }
}
