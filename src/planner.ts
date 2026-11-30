// The planner (planner#21): each finished month's completed prints, as Bambuddy archives them, become the 3D Bruckner stream's measured
// grams of PLA and of PETG and print hours per print, pushed to the planner's POST /api/v1/values with its API token. A print counts as
// an order (an order is usually one print). A mixed print's grams are split evenly over its materials: the archive has one total. The
// planner keeps one value per month, so pushing the same month again changes nothing; the job runs every hour and sends the last
// finished month. Without PRINT_PLANNER_URL and PRINT_PLANNER_TOKEN it sends nothing.
import { recentPrints, type Print } from "./bambuddy.ts";
import type { Runtime } from "./runtime.ts";
import { call } from "./serviceerror.ts";

export const PLANNER_EVERY_MS = 60 * 60_000;
const ARCHIVE_LIMIT = 500;

export type MonthStats = { prints: number; gramsPla: number; gramsPetg: number; hours: number };

const monthOf = (iso: string, timeZone: string): string => {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit" }).formatToParts(new Date(iso));
  return `${p.find((x) => x.type === "year")!.value}-${p.find((x) => x.type === "month")!.value}`;
};
const round = (x: number, digits: number) => Math.round(x * 10 ** digits) / 10 ** digits;

/** Averages per completed print that ended in `month` (YYYY-MM, in `timeZone`); null when none did. */
export function monthStats(prints: Print[], month: string, timeZone: string): MonthStats | null {
  const done = prints.filter((p) => p.status === "completed" && p.completedAt && monthOf(p.completedAt, timeZone) === month && p.grams !== null);
  if (done.length === 0) return null;
  let pla = 0;
  let petg = 0;
  let seconds = 0;
  for (const p of done) {
    const materials = p.materials.length > 0 ? p.materials : ["PLA"];
    const share = p.grams! / materials.length;
    for (const m of materials) {
      if (m === "PETG") petg += share;
      else pla += share;
    }
    seconds += p.seconds ?? 0;
  }
  const n = done.length;
  return { prints: n, gramsPla: round(pla / n, 1), gramsPetg: round(petg / n, 1), hours: round(seconds / 3600 / n, 2) };
}

/** Sends the last finished month's values; false when there is no planner or nothing to send. */
export async function pushToPlanner(rt: Runtime): Promise<boolean> {
  const planner = rt.config.planner;
  if (!planner || !rt.config.bambuddy.key) return false;
  const timeZone = process.env.TZ || "Europe/Berlin";
  const now = monthOf(rt.clock().toISOString(), timeZone);
  const [y, m] = now.split("-").map(Number) as [number, number];
  const last = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
  const stats = monthStats(await recentPrints(rt, ARCHIVE_LIMIT), last, timeZone);
  if (!stats) return false;
  const source = `Bambuddy via print-bridge: ${stats.prints} print${stats.prints === 1 ? "" : "s"} completed in ${last}`;
  const value = (key: string, v: number) => ({ stream: planner.stream, key, value: v, fromMonth: last, source });
  const r = await call(rt, "planner", `${planner.url}/api/v1/values`, {
    method: "POST",
    headers: { authorization: `Bearer ${planner.token}`, "content-type": "application/json" },
    body: JSON.stringify({
      values: [value("gramsPlaPerOrder", stats.gramsPla), value("gramsPetgPerOrder", stats.gramsPetg), value("printHoursPerOrder", stats.hours)],
    }),
    timeoutMs: 15_000,
  });
  const refused = ((await r.json()) as { results: { ok: boolean; error?: string }[] }).results.filter((x) => !x.ok);
  if (refused.length > 0) rt.log.warn({ refused: refused.map((x) => x.error) }, "the planner refused values");
  else rt.log.info({ month: last, prints: stats.prints }, "measured values sent to the planner");
  return true;
}
