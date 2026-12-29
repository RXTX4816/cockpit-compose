/// <reference types="vite/client" />
import { describe, it, expect } from "vitest";
import { withBaseTranslations } from "@rxtx4816/cockpit-plugin-base-react/i18n";
import { checkLocales } from "@rxtx4816/cockpit-plugin-base-react/testing/i18n";

type Tree = Record<string, unknown>;

const files = import.meta.glob<Tree>("./locales/*.json", { eager: true, import: "default" });
const own = Object.fromEntries(
  Object.entries(files).map(([path, tree]) => [path.replace(/^.*\/(.+)\.json$/, "$1"), tree]),
);

const sources = import.meta.glob<string>(["../**/*.{ts,tsx}", "!../**/*.test.{ts,tsx}", "!../test/**"], {
  eager: true,
  query: "?raw",
  import: "default",
});

describe("translations", () => {
  it("finds the locales and the source files", () => {
    expect(Object.keys(own).length).toBeGreaterThan(1);
    expect(Object.keys(sources).length).toBeGreaterThan(0);
  });

  // Unfinished translations are only printed: users see the English text until someone translates it.
  it("has no lost placeholders or unknown keys", () => {
    const { errors, warnings } = checkLocales({ locales: withBaseTranslations(own), sources });
    if (warnings.length > 0) console.warn(`Unfinished translations:\n${warnings.join("\n")}`);
    expect(errors).toEqual([]);
  });
});
