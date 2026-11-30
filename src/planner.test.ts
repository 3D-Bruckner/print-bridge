import { describe, expect, it } from "vitest";
import type { Print } from "./bambuddy.ts";
import { monthStats, pushToPlanner } from "./planner.ts";
import { fakeFetch } from "./testing/fetch.ts";
import { testRuntime } from "./testing/runtime.ts";

const print = (over: Partial<Print>): Print => ({
  id: "1",
  name: "x",
  status: "completed",
  startedAt: "2026-10-10T08:00:00Z",
  completedAt: "2026-10-10T13:00:00Z",
  seconds: 5 * 3600,
  grams: 100,
  materials: ["PLA"],
  ...over,
});

describe("a month's prints", () => {
  it("average grams per material and hours per completed print; a mixed print splits its grams evenly", () => {
    const prints = [
      print({ grams: 100, seconds: 4 * 3600 }),
      print({ id: "2", grams: 60, materials: ["PLA", "PETG"], seconds: 2 * 3600 }),
      print({ id: "3", status: "failed", grams: 500 }),
      print({ id: "4", completedAt: "2026-11-02T10:00:00Z", grams: 999 }),
    ];
    expect(monthStats(prints, "2026-10", "Europe/Berlin")).toEqual({ prints: 2, gramsPla: 65, gramsPetg: 15, hours: 3 });
    expect(monthStats(prints, "2026-09", "Europe/Berlin")).toBeNull();
  });
});

describe("the push to the planner", () => {
  const archive = [
    { id: 1, status: "completed", completed_at: "2026-10-10T13:00:00Z", actual_time_seconds: 18000, filament_used_grams: 112, filament_type: "PLA" },
  ];
  it("sends the last finished month's values with the token, and nothing without a planner", async () => {
    const rt = testRuntime({ PRINT_PLANNER_URL: "https://planner.test", PRINT_PLANNER_TOKEN: "pla_test" });
    rt.clock = () => new Date("2026-11-15T10:00:00Z");
    const f = fakeFetch((c) =>
      c.url.startsWith("https://planner.test") ? Response.json({ results: [{ ok: true }, { ok: true }, { ok: true }] }) : Response.json(archive),
    );
    rt.fetch = f.fetch;
    expect(await pushToPlanner(rt)).toBe(true);
    const sent = f.calls.find((c) => c.url === "https://planner.test/api/v1/values")!;
    expect(sent.headers.authorization).toBe("Bearer pla_test");
    const body = JSON.parse(String(sent.body));
    expect(body.values).toEqual([
      expect.objectContaining({ stream: "3d-bruckner", key: "gramsPlaPerOrder", value: 112, fromMonth: "2026-10" }),
      expect.objectContaining({ key: "gramsPetgPerOrder", value: 0 }),
      expect.objectContaining({ key: "printHoursPerOrder", value: 5 }),
    ]);
    expect(body.values[0].source).toContain("1 print");

    const off = testRuntime();
    off.fetch = fakeFetch(() => Response.json(archive)).fetch;
    expect(await pushToPlanner(off)).toBe(false);
  });
});
