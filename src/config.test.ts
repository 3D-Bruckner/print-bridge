import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { configured, loadConfig, VARIABLES } from "./config.ts";
import { TEST_ENV } from "./testing/runtime.ts";

describe("loadConfig", () => {
  it("reads every setting, and waits without the tokens", () => {
    const c = loadConfig(TEST_ENV);
    expect(c).toMatchObject({ bambuddy: { url: "http://bambuddy.test:8000", key: "bb_test" }, dataDir: "/data", port: 8080 });
    expect("3D-AN-2026-0010 Vase".match(c.quotePattern)?.[0]).toBe("3D-AN-2026-0010");
    expect("Vase 3D-RE-2026-10006".match(c.invoicePattern)?.[0]).toBe("3D-RE-2026-10006");
    expect("3D-2026-0010 Vase").not.toMatch(c.quotePattern);
    expect(configured(c)).toBe(true);
    expect(configured(loadConfig({ ...TEST_ENV, PRINT_BAMBUDDY_KEY: "" }))).toBe(false);
  });

  it("closes noticebox cases only with noticebox's URL and token", () => {
    expect(loadConfig(TEST_ENV).noticebox).toBe(null);
    expect(loadConfig({ ...TEST_ENV, PRINT_NOTICEBOX_URL: "https://nb.test/" }).noticebox).toBe(null);
    expect(loadConfig({ ...TEST_ENV, PRINT_NOTICEBOX_URL: "https://nb.test/", PRINT_NOTICEBOX_TOKEN: "t" }).noticebox).toEqual({
      url: "https://nb.test",
      token: "t",
    });
    expect(() => loadConfig({ ...TEST_ENV, PRINT_NOTICEBOX_URL: "nb" })).toThrow(/PRINT_NOTICEBOX_URL/);
  });

  it("names what is wrong", () => {
    expect(() => loadConfig({ ...TEST_ENV, PRINT_BAMBUDDY_URL: "bambuddy", PRINT_INVOICENINJA_URL: "ftp://x" })).toThrow(
      /PRINT_BAMBUDDY_URL.*PRINT_INVOICENINJA_URL/,
    );
    expect(() => loadConfig({ ...TEST_ENV, PRINT_QUOTE_PATTERN: "(" })).toThrow(/PRINT_QUOTE_PATTERN/);
    expect(() => loadConfig({ ...TEST_ENV, PRINT_INVOICE_PATTERN: "(" })).toThrow(/PRINT_INVOICE_PATTERN/);
  });
});

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? sources(p) : p.endsWith(".ts") && !p.endsWith(".test.ts") ? [p] : [];
  });
}

describe("the settings' lists", () => {
  it("envExampleListsEveryVariable", () => {
    const root = join(import.meta.dirname, "..");
    const known = Object.keys(VARIABLES).sort();
    const inEnv = [...new Set([...readFileSync(join(root, ".env.example"), "utf8").matchAll(/^#? ?([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]!))].sort();
    expect(inEnv).toEqual(known);
    for (const f of sources(join(root, "src")))
      for (const m of readFileSync(f, "utf8").matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)) expect(known).toContain(m[1]);
  });
});
