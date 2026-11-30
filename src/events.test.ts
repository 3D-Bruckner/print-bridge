// What the log says after the minutes it describes, against Bambuddy and Invoice Ninja in memory.
import { Writable } from "node:stream";
import pino from "pino";
import { afterEach, describe, expect, it } from "vitest";
import type { Runtime } from "./runtime.ts";
import { testRuntime } from "./testing/runtime.ts";
import { fakeServices, type Printer } from "./testing/services.ts";
import { lastOk, tick } from "./tracker.ts";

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

const open = (rt: Runtime) => rt.store.openEvents().map((e) => [e.kind, e.subject, e.text, e.open_key, e.todo]);
const openKinds = (rt: Runtime) => rt.store.openEvents().map((e) => e.kind);

describe("a conversion that makes no draft", () => {
  async function stopped() {
    const { rt, svc } = setup();
    svc.conversion.status = "2";
    const q = svc.quote(AN);
    await tick(rt);
    svc.conversion.status = "1";
    return { rt, svc, inv: svc.invoices.get(q.invoice_id)! };
  }

  it("hangs", async () => {
    const { rt, inv } = await stopped();
    expect(open(rt)).toEqual([
      [
        "not_a_draft",
        inv.number,
        "Kein Entwurf: es wird kein Angebot mehr umgewandelt",
        `not_a_draft:${inv.id}`,
        "Rechnung prüfen. Schon bezahlt, storniert oder gelöscht? Dann Erledigt drücken.",
      ],
    ]);
  });

  it("makes the next quote hang, once, also after a restart, until both are over", async () => {
    const { rt, svc, inv } = await stopped();
    const b = svc.quote(AN2);
    await tick(rt);
    await tick(rt);
    await tick({ ...rt, store: { ...rt.store } }); // a store not seen before: what is told is in memory
    expect(open(rt)[1]).toEqual([
      "held_up",
      AN2,
      "Umwandlung angehalten: eine frühere Umwandlung war kein Entwurf",
      `held_up:${b.id}`,
      "Geht von selbst weiter, wenn jene Rechnung bezahlt, storniert oder gelöscht ist.",
    ]);
    expect(openKinds(rt)).toEqual(["not_a_draft", "held_up"]);
    inv.status_id = "4";
    await tick(rt);
    expect(b.status_id).toBe("4");
    expect(openKinds(rt)).toEqual([]);
  });

  it.each([
    ["converted by hand", { status_id: "4", invoice_id: "h" }],
    ["deleted", { is_deleted: true }],
  ])("lets go of a held-up quote that is %s", async (_, over) => {
    const { rt, svc } = await stopped();
    const b = svc.quote(AN2);
    await tick(rt);
    expect(openKinds(rt)).toEqual(["not_a_draft", "held_up"]);
    Object.assign(b, over);
    await tick(rt);
    expect(openKinds(rt)).toEqual(["not_a_draft"]);
  });

  it("marked done stays done, and changes nothing the bridge does", async () => {
    const run = async (mark: boolean) => {
      const { rt, svc } = await stopped();
      svc.quote(AN2);
      await tick(rt);
      if (mark) for (const e of rt.store.openEvents()) rt.store.markEvent(e.id, true, "2026-11-21T09:00:00.000Z");
      await tick(rt);
      return { open: openKinds(rt), calls: svc.calls.map((c) => [c.method, c.url, c.body]) };
    };
    const [marked, plain] = [await run(true), await run(false)];
    expect(marked.open).toEqual([]);
    expect(plain.open).toEqual(["not_a_draft", "held_up"]);
    expect(marked.calls).toEqual(plain.calls);
  });
});

describe("a minute that fails", () => {
  async function failing(minutes: number) {
    const { rt, svc } = setup();
    svc.failWhen((c) => (c.url.startsWith("https://ntfy.test") ? undefined : new Response(null, { status: 503 })));
    for (let i = 0; i < minutes; i++) await tick(rt);
    return { rt, svc };
  }

  it("opens nothing four times in a row", async () => expect(open((await failing(4)).rt)).toEqual([]));

  it("hangs after the fifth, once, with the error", async () => {
    const { rt } = await failing(7);
    expect(open(rt)).toEqual([["minute", "print-bridge", "Seit 5 Minuten klappt nichts: invoiceninja answered 503", "minute", null]]);
  });

  it("says that a conversion's answer is still missing", async () => {
    const { rt, svc } = setup();
    rt.store.setState("converting", "q1");
    svc.failWhen(() => new Response(null, { status: 503 }));
    for (let i = 0; i < 5; i++) await tick(rt);
    expect(open(rt)[0]![2]).toBe("Seit 5 Minuten klappt nichts: invoiceninja answered 503. Eine Umwandlung ist noch ungeklärt");
  });

  it("is over with the next good minute, and hangs again the next time, marked done or not", async () => {
    const { rt, svc } = await failing(5);
    rt.store.markEvent(rt.store.openEvents()[0]!.id, true, "2026-11-21T09:00:00.000Z");
    await tick(rt);
    expect(open(rt)).toEqual([]);
    svc.failWhen(() => undefined);
    await tick(rt);
    svc.failWhen(() => new Response(null, { status: 503 }));
    for (let i = 0; i < 5; i++) await tick(rt);
    expect(openKinds(rt)).toEqual(["minute"]);
    svc.failWhen(() => undefined);
    await tick(rt);
    expect(openKinds(rt)).toEqual([]);
  });

  it("still pushes when the log can't be written", async () => {
    const { rt, svc } = setup();
    rt.store.addEvent = () => {
      throw new Error("disk full");
    };
    svc.failWhen((c) => (c.url.startsWith("https://ntfy.test") ? undefined : new Response(null, { status: 503 })));
    for (let i = 0; i < 31; i++) await tick(rt);
    expect(svc.pushes.map((p) => p.title)).toEqual(["print-bridge hängt"]);
  });
});

it("forgets an event after 90 days with a good minute, but not one that hangs", async () => {
  const { rt } = setup();
  const at = (days: number) => new Date(Date.parse("2026-11-21T09:00:00.000Z") - days * 86_400_000).toISOString();
  rt.store.addEvent({ kind: "draft", subject: "91", text: "" }, at(91));
  rt.store.addEvent({ kind: "unmatched", subject: "open", text: "", openKey: "print:9" }, at(91));
  rt.store.addEvent({ kind: "draft", subject: "89", text: "" }, at(89));
  await tick(rt);
  expect(rt.store.recentEvents(9).map((e) => e.subject)).toEqual(["89", "open"]);
});

describe("a held-up quote marked done", () => {
  it("hangs again when it was deleted and comes back", async () => {
    const { rt, svc } = setup();
    svc.conversion.status = "2";
    svc.quote(AN);
    await tick(rt);
    const b = svc.quote(AN2);
    await tick(rt);
    const held = () => rt.store.openEvents().filter((e) => e.kind === "held_up");
    rt.store.markEvent(held()[0]!.id, true, "2026-11-21T09:00:00.000Z");
    b.is_deleted = true;
    await tick(rt);
    b.is_deleted = false;
    await tick(rt);
    expect(held()).toHaveLength(1);
  });
});

describe("a log that can't be written", () => {
  const broken = () => {
    throw new Error("disk full");
  };

  it("stops neither the prints nor the push of a held-up quote", async () => {
    const { rt, svc, inv, print } = await job();
    svc.conversion.status = "2";
    svc.quote(AN2);
    await tick(rt);
    svc.quote("3D-AN-2026-0012");
    const add = rt.store.addEvent;
    rt.store.addEvent = (e, at) => (e.kind === "held_up" ? broken() : add(e, at));
    await print(running(`${AN} Vase`));
    expect(inv.custom_value2).toBe("im Druck");
    expect(svc.pushes.map((p) => p.title)).toContain("Umwandlung angehalten: 3D-AN-2026-0012");
  });

  it.each(["pruneEvents", "closeEvents", "openEvents", "standingKeys"] as const)("leaves a good minute good (%s)", async (what) => {
    const { rt, svc } = setup();
    Object.assign(rt.store, { [what]: broken });
    for (let i = 0; i < 31; i++) await tick(rt);
    expect(lastOk(rt)).toBe("2026-11-21T09:00:00.000Z");
    expect(svc.pushes).toEqual([]);
  });
});

describe("what the log says when Invoice Ninja misbehaves", () => {
  it("says that a failed print's job waits again although the answer was lost", async () => {
    const { rt, svc, inv, print } = await job();
    await print(running(`${AN} Vase`));
    svc.pushes.length = 0;
    let lost = false;
    svc.failWhen((c) => {
      if (c.method !== "PUT" || !String(c.body).includes("wartet") || lost) return undefined;
      lost = true;
      Object.assign(inv, JSON.parse(String(c.body)));
      return new Response(null, { status: 504 });
    });
    await print({ ...running(`${AN} Vase`), status: "failed" });
    await tick(rt);
    expect(lost).toBe(true);
    expect(newest(rt)![3]).toBe("Druck abgebrochen; der Auftrag wartet wieder auf seinen Druck");
    expect(svc.pushes.map((p) => p.message)).toEqual([`Der Druck zu ${inv.number} ist abgebrochen; der Auftrag wartet wieder auf seinen Druck.`]);
  });

  it("drops the held-up reason once the earlier invoice is settled, although the conversion is then refused", async () => {
    const { rt, svc } = setup();
    svc.conversion.status = "2";
    const a = svc.quote(AN);
    await tick(rt);
    svc.conversion.status = "1";
    const b = svc.quote(AN2);
    await tick(rt);
    expect(openKinds(rt)).toContain("held_up");
    svc.invoices.get(a.invoice_id)!.status_id = "4";
    svc.failWhen((c) => (c.method === "POST" && c.url.includes("/api/v1/quotes") ? new Response(null, { status: 422 }) : undefined));
    await tick(rt);
    expect(b.status_id).toBe("3");
    expect(openKinds(rt)).toEqual([]);
  });

  it("makes the draft of an invoice without a number", async () => {
    const { rt, svc } = setup();
    const real = rt.fetch;
    rt.fetch = (async (u: string, i?: RequestInit) => {
      const r = await real(u, i);
      if (!String(u).includes("/api/v1/invoices/")) return r;
      const body = (await r.json()) as { data: Record<string, unknown> };
      return Response.json({ data: { ...body.data, number: null } });
    }) as typeof fetch;
    svc.quote(AN);
    await tick(rt);
    await tick(rt);
    expect(kinds(rt)).toEqual(["draft"]);
    expect(rt.store.getState("converting")).toBe("");
  });
});

it("names an invoice without a number, in the log and in the push", async () => {
  const { rt, inv, svc, print } = await job();
  svc.pushes.length = 0;
  inv.number = "";
  await print(running("Vase"));
  expect(newest(rt)![3]).toBe("Privat: keine Nummer, es warteten (ohne Nummer)");
  expect(svc.pushes[0]!.message).toContain("Es warten: (ohne Nummer).");
  await print(running(`${AN} Vase`, "2026-11-21T09:20:00+00:00"));
  expect(newest(rt)![2]).toBe("(ohne Nummer)");
});
