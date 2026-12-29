#!/usr/bin/env node
// Takes the pictures in docs/assets/screenshots/ from the running fedora-full test VM.
//
//   npm run screenshots                   README pictures
//   npm run screenshots:wiki              wiki pictures
//   npm run screenshots:wiki -- logs      only pictures whose name matches
//   npm run screenshots -- --keep         leave the demo stacks up afterwards
import { spawnSync } from "node:child_process";

const [set, ...rest] = process.argv.slice(2);
if (!["readme", "wiki"].includes(set)) {
  console.error("Usage: screenshots.mjs readme|wiki [name] [--keep]");
  process.exit(2);
}
const keep = rest.includes("--keep");
const names = rest.filter(arg => arg !== "--keep");

const { status } = spawnSync(
  "npx",
  [
    "--no-install", "playwright", "test", "-c", "screenshots/playwright.config.ts", `${set}.shots.ts`,
    ...(names.length ? ["-g", names.join("|")] : []),
  ],
  { stdio: "inherit", env: { ...process.env, ...(keep && { SCREENSHOTS_KEEP: "1" }) } },
);
process.exit(status ?? 1);
