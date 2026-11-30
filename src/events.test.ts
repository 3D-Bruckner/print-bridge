// What the log says after the minutes it describes, against Bambuddy and Invoice Ninja in memory.
import { Writable } from "node:stream";
import pino from "pino";
import { afterEach, describe, expect, it } from "vitest";
import type { Runtime } from "./runtime.ts";
import { testRuntime } from "./testing/runtime.ts";
import { fakeServices, type Printer } from "./testing/services.ts";
import { tick } from "./tracker.ts";

const opened: Runtime[] = [];
afterEach(() => {
  for (const rt of opened.splice(0)) rt.store.close();
});

const IDLE: Printer = { status: "idle", task: "", grams: "0", start: "unknown", end: "unknown" };
const AN = "3D-AN-2026-0010";
const AN2 = "3D-AN-2026-0011";
const BY_HAND = "Gehört er zu einem Auftrag, ihn am Entwurf von Hand eintragen.";

function setup() {
  const rt = testRuntime();
  opened.push(rt);
  rt.clock = () => new Date("2026-11-21T09:00:00.000Z");
  return { rt, svc: fakeServices(rt, { ...IDLE }) };
}
const running = (task: string, start = "2026-11-21T09:00:00+00:00"): Printer => ({
  status: "running",
  task,
  grams: "48.6",
  start,
  end: "2026-11-21T11:13:00+00:00",
});
const finished = (task: string, start?: string): Printer => ({ ...running(task, start), status: "finish" });

async function job() {
  const { rt, svc } = setup();
  const q = svc.quote(AN);
  await tick(rt);
  const inv = svc.invoices.get(q.invoice_id)!;
  const print = async (p: Printer) => {
    Object.assign(svc.printer, p);
    await tick(rt);
  };
  return { rt, svc, q, inv, print };
}
const kinds = (rt: Runtime) =>
  rt.store
    .recentEvents(50)
    .map((e) => e.kind)
    .reverse();
const newest = (rt: Runtime) => {
  const e = rt.store.recentEvents(1)[0];
  return e && [e.kind, e.print, e.subject, e.text, e.open_key, e.todo];
};

describe("the log of a job", () => {
  it("has the draft made of a quote", async () => {
    const { rt, inv } = await job();
    expect(newest(rt)).toEqual(["draft", null, inv.number, `Entwurf angelegt aus ${AN}, wartet`, null, null]);
  });

  it("has the start of a print", async () => {
    const { rt, inv, print } = await job();
    await print(running(`${AN} Vase`));
    expect(newest(rt)).toEqual(["started", "1", inv.number, "Druck gestartet", null, null]);
  });

  it("has the start and the end of a part", async () => {
    const { rt, inv, print } = await job();
    await print(running(`${AN} Vase (1/2)`));
    expect(newest(rt)).toEqual(["started", "1", inv.number, "Druck gestartet (Teil 1/2)", null, null]);
    await print(finished(`${AN} Vase (1/2)`));
    expect(newest(rt)).toEqual(["part", "1", inv.number, "Teil 1/2 fertig: 2 h 13 min, 48,6 g", null, null]);
  });

  it("has the end of the print", async () => {
    const { rt, inv, print } = await job();
    await print(finished(`${AN} Vase`));
    expect(newest(rt)).toEqual(["done", "1", inv.number, "Druck fertig, Entwurf bereit zum Prüfen: 2 h 13 min, 48,6 g", null, null]);
  });

  it("has a reprint", async () => {
    const { rt, inv, print } = await job();
    inv.status_id = "2";
    await print(finished(`${AN} Vase`));
    expect(newest(rt)).toEqual(["reprint", "1", inv.number, "Nachdruck, an der Rechnung ändert sich nichts: 2 h 13 min, 48,6 g", null, null]);
  });

  it("has a print attached by guessing", async () => {
    const { rt, inv, print } = await job();
    await print(running(`${AN} Vase`));
    rt.store.updatePrint("1", { assumed: 1 }, "2026-11-21T09:00:00.000Z");
    await print(finished(`${AN} Vase`));
    expect(newest(rt)).toEqual(["done", "1", inv.number, "Gedruckt, bitte prüfen: 2 h 13 min, 48,6 g", null, null]);
  });

  it("has a print that failed", async () => {
    const { rt, inv, print } = await job();
    await print(running(`${AN} Vase`));
    await print({ ...running(`${AN} Vase`), status: "failed" });
    expect(newest(rt)).toEqual(["failed", "1", inv.number, "Druck abgebrochen; der Auftrag wartet wieder auf seinen Druck", null, null]);
  });

  it("has a print whose draft was deleted, and that hangs", async () => {
    const { rt, inv, print } = await job();
    await print(running(`${AN} Vase`));
    inv.is_deleted = true;
    await print(finished(`${AN} Vase`));
    expect(newest(rt)).toEqual([
      "deleted",
      "1",
      inv.number,
      "Druck beendet, aber Angebot oder Entwurf ist gelöscht",
      "print:1",
      "Nichts eingetragen: von Hand prüfen.",
    ]);
  });

  it.each([["private_notes"], ["custom_value2"]])("has nothing twice when the answer to %s was lost", async (field) => {
    const { rt, svc, inv, print } = await job();
    await print(running(`${AN} Vase`));
    let lost = false;
    svc.failWhen((c) => {
      if (c.method !== "PUT" || !String(c.body).includes(field) || lost) return undefined;
      lost = true;
      Object.assign(inv, JSON.parse(String(c.body)));
      return new Response(null, { status: 504 });
    });
    await print(finished(`${AN} Vase`));
    await tick(rt);
    await tick(rt);
    expect(lost).toBe(true);
    expect(kinds(rt)).toEqual(["draft", "started", "done"]);
  });

  it("has the draft once when the conversion's answer was lost", async () => {
    const { rt, svc } = setup();
    svc.quote(AN);
    let calls = 0;
    svc.failWhen((c) => (c.method === "PUT" && String(c.body).includes("wartet") && ++calls === 1 ? new Response(null, { status: 504 }) : undefined));
    await tick(rt);
    await tick(rt);
    await tick(rt);
    expect(kinds(rt)).toEqual(["draft"]);
  });
});

describe("the log of a print without a job", () => {
  it("has the reason, and it hangs", async () => {
    const { rt, print } = await job();
    await print(running("3D-AN-2026-0099 Vase"));
    await tick(rt);
    expect(newest(rt)).toEqual([
      "unmatched",
      "1",
      "3D-AN-2026-0099 Vase",
      "Der Druck nennt 3D-AN-2026-0099, aber dieses Angebot gibt es nicht",
      "print:1",
      BY_HAND,
    ]);
    expect(kinds(rt)).toEqual(["draft", "unmatched"]);
  });

  it("has a private print that hangs while drafts wait", async () => {
    const { rt, inv, print } = await job();
    await print(running("Vase"));
    expect(newest(rt)).toEqual(["private", "1", "Vase", `Privat: keine Nummer, es warteten ${inv.number}`, "print:1", BY_HAND]);
  });

  it("has a private print with nothing waiting, which doesn't hang", async () => {
    const { rt, inv, print } = await job();
    inv.custom_value2 = "fertig";
    await print(running("Vase"));
    expect(newest(rt)).toEqual(["private", "1", "Vase", "Privat: keine Nummer", null, null]);
    expect(rt.store.openEvents()).toEqual([]);
  });

  it.each(["Geheimnis", "3D-AN-2026-0099 Geheimnis", `${AN2} 3D-2026-0001 Geheimnis`])("keeps the name of %s out of pushes and the log", async (name) => {
    const { rt, svc, print } = await job();
    const lines: string[] = [];
    rt.log = pino({ level: "trace" }, new Writable({ write: (c, _, next) => (lines.push(String(c)), next()) }));
    await print(finished(name));
    expect(newest(rt)![2]).toBe(name);
    expect(lines.length).toBeGreaterThan(0);
    expect(JSON.stringify([lines, svc.pushes])).not.toContain("Geheimnis");
  });
});
