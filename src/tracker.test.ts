// The print-bridge's minute against Bambuddy and Invoice Ninja in memory (testing/services.ts).
import { afterEach, describe, expect, it } from "vitest";
import { lastOk, tick } from "./tracker.ts";
import { testRuntime } from "./testing/runtime.ts";
import { fakeServices, NOTICEBOX_URL, type FakeQuote, type Printer } from "./testing/services.ts";
import type { Runtime } from "./runtime.ts";

const opened: Runtime[] = [];
afterEach(() => {
  for (const rt of opened.splice(0)) rt.store.close();
});

const IDLE: Printer = { status: "idle", task: "", grams: "0", start: "unknown", end: "unknown" };
const OFF: Printer = { status: "unavailable", task: "unavailable", grams: "unavailable", start: "unavailable", end: "unavailable" };
const AN = "3D-AN-2026-0010";
const AN2 = "3D-AN-2026-0011";

function setup(printer: Printer = IDLE, env: Record<string, string> = {}) {
  const rt = testRuntime(env);
  opened.push(rt);
  rt.clock = () => new Date("2026-11-21T09:00:00.000Z");
  const svc = fakeServices(rt, { ...printer });
  return { rt, svc };
}
type Svc = ReturnType<typeof setup>["svc"];

/** The printer starts `task` at 10:00 Berlin time, then finishes it at 12:13 with 48.6 g. */
const running = (task: string, start = "2026-11-21T09:00:00+00:00"): Printer => ({
  status: "running",
  task,
  grams: "48.6",
  start,
  end: "2026-11-21T11:13:00+00:00",
});
const finished = (task: string, start = "2026-11-21T09:00:00+00:00"): Printer => ({ ...running(task, start), status: "finish" });
const T1 = "2026-11-21T09:10:00+00:00";
const T2 = "2026-11-21T09:20:00+00:00";

const firstTick = (rt: Runtime) => tick(rt); // the first start acts on no print it finds
const writes = (svc: Svc) => svc.calls.filter((c) => c.method === "PUT" || (c.method === "POST" && !c.url.startsWith("https://ntfy.test")));
const draftOf = (svc: Svc, q: FakeQuote) => svc.invoices.get(q.invoice_id)!;
const titles = (svc: Svc) => svc.pushes.map((p) => p.title);

/** An approved quote that the bridge made a draft of; the pushes so far are dropped. */
async function job(number = AN) {
  const { rt, svc } = setup();
  const q = svc.quote(number);
  await firstTick(rt);
  svc.pushes.length = 0;
  svc.priorities.length = 0;
  return { rt, svc, q, inv: draftOf(svc, q) };
}

describe("an approved quote", () => {
  it("becomes a draft that waits, with one push naming both numbers", async () => {
    const { rt, svc } = setup();
    const q = svc.quote(AN);
    await firstTick(rt);
    await tick(rt);
    const inv = draftOf(svc, q);
    expect([q.status_id, inv.status_id, inv.custom_value2]).toEqual(["4", "1", "wartet"]);
    expect(svc.pushes).toEqual([
      {
        title: `Auftrag: ${inv.number}`,
        message: `${AN} ist angenommen, der Rechnungsentwurf ${inv.number} ist angelegt. Zum Drucken eine der beiden Nummern in den Namen.`,
      },
    ]);
  });

  it.each([
    ["a draft", { status_id: "1" }],
    ["sent", { status_id: "2" }],
    ["converted by hand", { status_id: "4" }],
    ["deleted", { is_deleted: true }],
  ])("is the only one converted: one that is %s isn't", async (_, over) => {
    const { rt, svc } = setup();
    svc.quote(AN, over);
    await firstTick(rt);
    expect(writes(svc)).toEqual([]);
    expect(svc.pushes).toEqual([]);
  });

  it("is converted although another is refused, and the minute counts as failed", async () => {
    const { rt, svc } = setup();
    const a = svc.quote(AN);
    const b = svc.quote(AN2);
    svc.failWhen((c) => (c.method === "POST" && String(c.body).includes(`"${a.id}"`) ? new Response(null, { status: 422 }) : undefined));
    await firstTick(rt);
    expect([a.status_id, b.status_id]).toEqual(["3", "4"]);
    expect(lastOk(rt)).toBe(null);
  });

  it("does nothing while the printer is off, but is converted", async () => {
    const { rt, svc } = setup(OFF);
    const q = svc.quote(AN);
    await firstTick(rt);
    expect(q.status_id).toBe("4");
  });
});

describe("a print", () => {
  it.each(["quote", "invoice", "both"])("finds its draft by the number of the %s: im Druck, the note, fertig, one push", async (by) => {
    const { rt, svc, q, inv } = await job();
    const before = q.private_notes;
    const name = `${{ quote: AN, invoice: inv.number, both: `${AN} ${inv.number}` }[by]} Vase`;
    Object.assign(svc.printer, running(name));
    await tick(rt);
    expect(inv.custom_value2).toBe("im Druck");
    Object.assign(svc.printer, finished(name));
    await tick(rt);
    await tick(rt);
    expect([inv.custom_value2, inv.status_id]).toEqual(["fertig", "1"]);
    expect(inv.private_notes).toBe(`${before}\nGedruckt am 21.11.2026: 2 h 13 min, 48,6 g`);
    expect(q.private_notes).toBe(before);
    expect(svc.pushes).toEqual([
      { title: `Fertig: ${inv.number}`, message: "Gedruckt (2 h 13 min, 48,6 g). Der Rechnungsentwurf ist bereit: prüfen und senden." },
    ]);
  });

  it("finds the draft in the same minute its quote was approved", async () => {
    const { rt, svc } = setup();
    await firstTick(rt);
    const q = svc.quote(AN);
    Object.assign(svc.printer, running(`${AN} Vase`));
    await tick(rt);
    expect(draftOf(svc, q).custom_value2).toBe("im Druck");
  });

  it("finds a draft Marcel made of the quote by hand, and one without a Druckstatus", async () => {
    const { rt, svc } = setup();
    const q = svc.quote(AN, { status_id: "4", invoice_id: "hand" });
    svc.invoices.set("hand", { id: "hand", number: "3D-RE-2026-0009", status_id: "1", custom_value2: "", private_notes: "", quote: q.id });
    await firstTick(rt);
    Object.assign(svc.printer, running("3D-RE-2026-0009 Vase"));
    await tick(rt);
    expect(draftOf(svc, q).custom_value2).toBe("im Druck");
  });

  it("is finished although it was never seen running (the bridge was down)", async () => {
    const { rt, svc, inv } = await job();
    Object.assign(svc.printer, finished(`${AN} Vase`));
    await tick(rt);
    expect(inv.custom_value2).toBe("fertig");
  });

  it("is left alone when the first start finds it", async () => {
    const { rt, svc } = setup(finished(`${AN} Vase`));
    const q = svc.quote(AN);
    await firstTick(rt);
    await tick(rt);
    expect(draftOf(svc, q).custom_value2).toBe("wartet");
  });

  it("is left alone when it ended before a first start with the printer off", async () => {
    const { rt, svc } = setup(OFF);
    const q = svc.quote(AN);
    await firstTick(rt);
    Object.assign(svc.printer, finished(`${AN} Vase`, "2026-11-20T09:00:00+00:00"));
    await tick(rt);
    expect(draftOf(svc, q).custom_value2).toBe("wartet");
  });

  it("in parts is fertig only with the last, whichever of the two numbers the parts have", async () => {
    const { rt, svc, inv } = await job();
    Object.assign(svc.printer, finished(`${AN} Vase (1/2)`, T1));
    await tick(rt);
    expect(inv.custom_value2).toBe("im Druck");
    expect(titles(svc)).toEqual([`Teil 1/2 fertig: ${inv.number}`]);
    Object.assign(svc.printer, finished(`${inv.number} Vase (2/2)`, T2));
    await tick(rt);
    expect(inv.custom_value2).toBe("fertig");
    expect(inv.private_notes.match(/Gedruckt am/g)).toHaveLength(2);
  });

  it("counts a reprinted part once", async () => {
    const { rt, svc, inv } = await job();
    for (const [part, start] of [
      ["1/3", T1],
      ["2/3", T2],
      ["2/3", "2026-11-21T09:30:00+00:00"],
    ]) {
      Object.assign(svc.printer, finished(`${AN} Vase (${part})`, start));
      await tick(rt);
    }
    expect(inv.custom_value2).toBe("im Druck");
    Object.assign(svc.printer, finished(`${AN} Vase (3/3)`, "2026-11-21T09:40:00+00:00"));
    await tick(rt);
    expect(inv.custom_value2).toBe("fertig");
  });

  it("that fails puts its draft back to waiting, with a push that names no file", async () => {
    const { rt, svc, inv } = await job();
    Object.assign(svc.printer, running(`${AN} Vase`));
    await tick(rt);
    Object.assign(svc.printer, { ...running(`${AN} Vase`), status: "failed" });
    await tick(rt);
    expect(inv.custom_value2).toBe("wartet");
    expect(titles(svc)).toEqual([`Druck fehlgeschlagen: ${inv.number}`]);
    expect(svc.pushes[0]!.message).not.toContain("Vase");
  });

  it.each([
    ["is fertig", { custom_value2: "fertig" }],
    ["was sent", { status_id: "2" }],
    ["is verschickt", { custom_value2: "verschickt" }],
  ])("is a reprint when the invoice %s: one push, nothing written", async (_, over) => {
    const { rt, svc, inv } = await job();
    Object.assign(inv, over);
    const n = writes(svc).length;
    for (const [i, name] of [AN, inv.number].entries()) {
      Object.assign(svc.printer, running(`${name} Vase`, i ? T2 : T1));
      await tick(rt);
      Object.assign(svc.printer, finished(`${name} Vase`, i ? T2 : T1));
      await tick(rt);
    }
    expect(writes(svc)).toHaveLength(n);
    expect(svc.pushes).toEqual(
      Array(2)
        .fill({
          title: `Nachdruck: ${inv.number}`,
          message: "Gedruckt (2 h 13 min, 48,6 g). An der Rechnung ändert sich nichts: gedruckt ist sie schon, oder sie ist kein Entwurf mehr.",
        })
        .map((p, i) =>
          i ? { ...p, message: p.message.replace("2 h 13 min", "1 h 53 min") } : { ...p, message: p.message.replace("2 h 13 min", "2 h 3 min") },
        ),
    );
  });

  it("of an invoice sent while it printed writes nothing to it, and says so", async () => {
    const { rt, svc, inv } = await job();
    Object.assign(svc.printer, running(`${AN} Vase`));
    await tick(rt);
    inv.status_id = "2";
    const n = writes(svc).length;
    Object.assign(svc.printer, finished(`${AN} Vase`));
    await tick(rt);
    expect(writes(svc)).toHaveLength(n);
    expect(titles(svc)).toEqual([`Nachdruck: ${inv.number}`]);
  });

  it.each([
    ["quote", "finish"],
    ["quote", "failed"],
    ["invoice", "finish"],
    ["invoice", "failed"],
  ])("whose %s was deleted while it ran (%s) is closed with one push and nothing written", async (what, status) => {
    const { rt, svc, q, inv } = await job();
    Object.assign(svc.printer, running(`${AN} Vase`));
    await tick(rt);
    (what === "quote" ? q : inv).is_deleted = true;
    const n = writes(svc).length;
    Object.assign(svc.printer, { ...finished(`${AN} Vase`), status });
    await tick(rt);
    await tick(rt);
    expect(writes(svc)).toHaveLength(n);
    expect(titles(svc)).toEqual([`Auftrag gelöscht: ${inv.number}`]);
    expect(rt.store.print("1")!.state).toBe("unmatched");
  });

  it("is tried again when Invoice Ninja is down, without writing anything twice", async () => {
    const { rt, svc, inv } = await job();
    Object.assign(svc.printer, finished(`${AN} Vase`));
    svc.failWhen((c) => (c.method === "PUT" && String(c.body).includes("fertig") ? new Response(null, { status: 503 }) : undefined));
    await tick(rt);
    svc.failWhen(() => undefined);
    await tick(rt);
    expect(inv.custom_value2).toBe("fertig");
    expect(inv.private_notes.match(/Gedruckt am/g)).toHaveLength(1);
    expect(titles(svc)).toEqual([`Fertig: ${inv.number}`]);
  });

  it.each(["private_notes", "custom_value2"])("writes %s once even when the answer was lost", async (field) => {
    const { rt, svc, inv } = await job();
    Object.assign(svc.printer, running(`${AN} Vase`));
    await tick(rt);
    Object.assign(svc.printer, finished(`${AN} Vase`));
    let lost = false;
    svc.failWhen((c) => {
      if (c.method !== "PUT" || !String(c.body).includes(field) || lost) return undefined;
      lost = true;
      Object.assign(inv, JSON.parse(String(c.body)));
      return new Response(null, { status: 504 });
    });
    await tick(rt);
    await tick(rt);
    expect(inv.private_notes.match(/Gedruckt am/g)).toHaveLength(1);
    expect(inv.custom_value2).toBe("fertig");
    expect(titles(svc)).toEqual([`Fertig: ${inv.number}`]);
  });

  it("an older version attached by guessing is never marked as printed", async () => {
    const { rt, svc, q, inv } = await job();
    rt.store.insertPrint(
      { start: "1", task: "Vase", quote_id: q.id, quote_number: q.number, part: null, parts: null, state: "running", assumed: 1 },
      rt.clock().toISOString(),
    );
    Object.assign(svc.printer, finished("Vase"));
    const n = writes(svc).length;
    await tick(rt);
    expect(writes(svc)).toHaveLength(n);
    expect(titles(svc)).toEqual([`Gedruckt, bitte prüfen: ${inv.number}`]);
  });
});

describe("a print that fits no job", () => {
  /** Prints `name` next to a waiting job and returns its push; nothing may be written. */
  async function refusedPush(name: string, prepare: (s: Svc) => void = () => undefined) {
    const { rt, svc, inv } = await job();
    prepare(svc);
    const n = writes(svc).length;
    Object.assign(svc.printer, running(name));
    await tick(rt);
    await tick(rt);
    Object.assign(svc.printer, finished(name));
    await tick(rt);
    expect(writes(svc)).toHaveLength(n);
    expect(inv.custom_value2).toBe("wartet");
    expect(rt.store.print("1")!.state).toBe("unmatched");
    expect(svc.priorities).toEqual([4]);
    expect(titles(svc)).toEqual(["Druck ohne Auftrag"]);
    return svc.pushes[0]!.message;
  }

  it("names a quote that doesn't exist", async () =>
    expect(await refusedPush("3D-AN-2026-0099 Vase")).toBe("Der Druck nennt 3D-AN-2026-0099, aber dieses Angebot gibt es nicht; nichts eingetragen."));
  it("names a quote that isn't approved", async () =>
    expect(await refusedPush(`${AN2} Muster`, (s) => void s.quote(AN2, { status_id: "2" }))).toContain("noch nicht angenommen"));
  it("names a deleted quote", async () => expect(await refusedPush(`${AN2} Vase`, (s) => void s.quote(AN2, { is_deleted: true }))).toContain("gelöscht"));
  it("names an invoice that doesn't exist", async () => expect(await refusedPush("3D-RE-2026-0099 Vase")).toContain("diese Rechnung gibt es nicht"));
  it("names a deleted invoice", async () =>
    expect(
      await refusedPush("3D-RE-2026-0098 Vase", (s) => {
        s.quote(AN2, { status_id: "4", invoice_id: "d" });
        s.invoices.set("d", { id: "d", number: "3D-RE-2026-0098", status_id: "1", custom_value2: "", private_notes: "", quote: "", is_deleted: true });
      }),
    ).toContain("gelöscht"));
  it("names an invoice that isn't from a quote", async () =>
    expect(
      await refusedPush("3D-RE-2026-0097 Vase", (s) =>
        s.invoices.set("h", { id: "h", number: "3D-RE-2026-0097", status_id: "1", custom_value2: "", private_notes: "", quote: "" }),
      ),
    ).toContain("nicht aus einem Angebot"));
  it("names an invoice whose quote is deleted", async () =>
    expect(
      await refusedPush("3D-RE-2026-0097 Vase", (s) => {
        s.quote(AN2, { status_id: "4", invoice_id: "h", is_deleted: true });
        s.invoices.set("h", { id: "h", number: "3D-RE-2026-0097", status_id: "1", custom_value2: "", private_notes: "", quote: "" });
      }),
    ).toContain("nicht aus einem Angebot"));
  it("has the old format, which a quote and an invoice share", async () =>
    expect(await refusedPush("3D-2026-0010 Vase", (s) => void s.quote("3D-2026-0010", { status_id: "4" }))).toContain("altes Format"));
  it("has the old format next to a new number", async () => expect(await refusedPush(`${AN} 3D-2026-0010 Vase`)).toContain("altes Format"));
  it("has the numbers of two orders", async () => {
    expect(
      await refusedPush(`${AN} 3D-RE-2026-0096 Vase`, (s) => {
        s.quote(AN2, { status_id: "4", invoice_id: "x" });
        s.invoices.set("x", { id: "x", number: "3D-RE-2026-0096", status_id: "1", custom_value2: "", private_notes: "", quote: "" });
      }),
    ).toContain("verschiedene Aufträge");
  });
  it("has two quote numbers", async () =>
    expect(
      await refusedPush(`${AN} ${AN2} Vase`, (s) => {
        s.quote(AN2, { status_id: "4", invoice_id: "x" });
        s.invoices.set("x", { id: "x", number: "3D-RE-2026-0096", status_id: "1", custom_value2: "", private_notes: "", quote: "" });
      }),
    ).toContain("verschiedene Aufträge"));
  it("has one number that is wrong next to a right one", async () => expect(await refusedPush(`${AN} 3D-RE-2026-0099 Vase`)).toContain("gibt es nicht"));
  it("has a part suffix that can't be", async () => expect(await refusedPush(`${AN} Vase (3/2)`)).toContain("Teil-Zusatz"));

  it("matches the quote that isn't deleted when two have the number", async () => {
    const { rt, svc } = setup();
    svc.quote(AN, { is_deleted: true });
    const q = svc.quote(AN);
    await firstTick(rt);
    Object.assign(svc.printer, running(`${AN} Vase`));
    await tick(rt);
    expect(draftOf(svc, q).custom_value2).toBe("im Druck");
  });
});

describe("a print without a number", () => {
  it("sends nothing while no draft waits, but is recorded", async () => {
    const { rt, svc, inv } = await job();
    inv.custom_value2 = "fertig";
    Object.assign(svc.printer, running("Vase"));
    await tick(rt);
    Object.assign(svc.printer, finished("Vase"));
    await tick(rt);
    expect(svc.pushes).toEqual([]);
    expect(rt.store.print("1")!.state).toBe("unmatched");
  });

  it("is attached to nothing while a draft waits, and says so once, quietly", async () => {
    const { rt, svc, inv } = await job();
    Object.assign(svc.printer, running("Vase"));
    await tick(rt);
    await tick(rt);
    Object.assign(svc.printer, finished("Vase"));
    await tick(rt);
    expect([inv.custom_value2, inv.private_notes]).toEqual(["wartet", expect.not.stringContaining("Gedruckt")]);
    expect(svc.pushes).toEqual([{ title: "Druck ohne Nummer", message: `Es warten: ${inv.number}. Gehört er dazu, ihn in Invoice Ninja von Hand eintragen.` }]);
    expect(svc.priorities).toEqual([2]);
  });
});

describe("a conversion that makes no draft", () => {
  async function convertedAs(status: string) {
    const { rt, svc } = setup();
    svc.conversion.status = status;
    const q = svc.quote(AN);
    await firstTick(rt);
    return { rt, svc, q, inv: draftOf(svc, q) };
  }
  const invoiceWrites = (svc: Svc) => svc.calls.filter((c) => c.method === "PUT");

  it("is written to not at all, and pushed once, urgently", async () => {
    const { rt, svc, inv } = await convertedAs("2");
    await tick(rt);
    expect(invoiceWrites(svc)).toEqual([]);
    expect(svc.pushes).toEqual([
      {
        title: `Rechnung ${inv.number} ist kein Entwurf`,
        message: `Invoice Ninja hat aus ${AN} keinen Entwurf gemacht. An der Rechnung ist nichts eingetragen, und es wird kein Angebot mehr umgewandelt, bis sie bezahlt, storniert oder gelöscht ist.`,
      },
    ]);
    expect(svc.priorities).toEqual([5]);
  });

  it.each([
    ["deleted", { is_deleted: true }],
    ["cancelled", { status_id: "5" }],
    ["paid", { status_id: "4" }],
  ])("holds up every other conversion until it is %s", async (_, dealt) => {
    const { rt, svc, inv } = await convertedAs("2");
    svc.conversion.status = "1";
    const b = svc.quote(AN2);
    await tick(rt);
    await tick(rt);
    expect(b.status_id).toBe("3");
    expect(titles(svc).slice(1)).toEqual([`Umwandlung angehalten: ${AN2}`]);
    Object.assign(inv, dealt);
    await tick(rt);
    expect(b.status_id).toBe("4");
  });

  it("holds up nothing once it doesn't exist any more", async () => {
    const { rt, svc, inv } = await convertedAs("2");
    svc.conversion.status = "1";
    svc.invoices.delete(inv.id);
    const b = svc.quote(AN2);
    await tick(rt);
    expect(b.status_id).toBe("4");
  });

  it("stops the rest of the same minute's conversions", async () => {
    const { rt, svc } = setup();
    svc.conversion.status = "2";
    const a = svc.quote(AN);
    const b = svc.quote(AN2);
    await firstTick(rt);
    expect([a.status_id, b.status_id]).toEqual(["4", "3"]);
  });

  it("keeps a print of a quote that waits for it, and attaches it afterwards", async () => {
    const { rt, svc, inv } = await convertedAs("2");
    svc.conversion.status = "1";
    const b = svc.quote(AN2);
    Object.assign(svc.printer, finished(`${AN2} Vase`));
    await tick(rt);
    expect(rt.store.print("1")).toBeUndefined();
    inv.status_id = "5";
    await tick(rt);
    expect(draftOf(svc, b).custom_value2).toBe("fertig");
  });

  it.each([
    ["1", "Auftrag:"],
    ["2", "ist kein Entwurf"],
  ])("is noticed even when the conversion's answer was lost (status %s)", async (status, title) => {
    const { rt, svc } = setup();
    svc.conversion.status = status;
    const q = svc.quote(AN);
    svc.failWhen((c) => (c.url.includes("/invoices/") ? new Response(null, { status: 503 }) : undefined));
    await firstTick(rt);
    expect(q.status_id).toBe("4");
    svc.failWhen(() => undefined);
    await tick(rt);
    expect(titles(svc)).toEqual([expect.stringContaining(title)]);
    expect(draftOf(svc, q).custom_value2).toBe(status === "1" ? "wartet" : "");
  });
});

const NOTICEBOX = { PRINT_NOTICEBOX_URL: NOTICEBOX_URL, PRINT_NOTICEBOX_TOKEN: "nb_test" };
const toNoticebox = (svc: Svc) => svc.calls.filter((c) => c.url.startsWith(NOTICEBOX_URL));
const caseOf = (svc: Svc, q: FakeQuote) => svc.submissions.get(`s-${q.id}`)!;
const kinds = (rt: Runtime) => rt.store.recentEvents(50).map((e) => e.kind);

describe("an approved quote's noticebox case", () => {
  it("is closed as angenommen when its draft is made, once, with the quote's number", async () => {
    const { rt, svc } = setup(IDLE, NOTICEBOX);
    const q = svc.quote(AN);
    await firstTick(rt);
    expect(caseOf(svc, q).state).toBe("angenommen");
    expect(svc.decisions).toEqual([{ id: `s-${q.id}`, to: "angenommen", reason: `Angebot ${AN} in Invoice Ninja angenommen.` }]);
    expect(kinds(rt)).toContain("case_closed");
    await tick(rt);
    await tick(rt);
    expect(svc.decisions).toHaveLength(1);
    expect(toNoticebox(svc)).toHaveLength(2);
  });

  it("is left alone, and the bridge works as before, without the token", async () => {
    const { rt, svc } = setup(IDLE, { ...NOTICEBOX, PRINT_NOTICEBOX_TOKEN: "" });
    const q = svc.quote(AN);
    await firstTick(rt);
    expect(draftOf(svc, q).custom_value2).toBe("wartet");
    expect(toNoticebox(svc)).toEqual([]);
    expect(caseOf(svc, q).state).toBe("angebot");
    expect(rt.store.pendingCases()).toEqual([]);
  });

  it.each([
    ["has no such line", "Angefragt per E-Mail"],
    ["names another noticebox", "Request from noticebox: https://other.test/forms/3dbruckner-order/submissions/s1"],
    ["names no submission", `Request from noticebox: ${NOTICEBOX_URL}/forms/3dbruckner-order`],
    ["has it below the first line", `Angefragt per E-Mail\nRequest from noticebox: ${NOTICEBOX_URL}/forms/f/submissions/s1`],
  ])("is skipped when the quote's notes %s", async (_, notes) => {
    const { rt, svc } = setup(IDLE, NOTICEBOX);
    const q = svc.quote(AN, { private_notes: notes });
    await firstTick(rt);
    expect(draftOf(svc, q).custom_value2).toBe("wartet");
    expect(toNoticebox(svc)).toEqual([]);
    expect(kinds(rt)).toContain("case_skipped");
    expect(lastOk(rt)).not.toBe(null);
  });

  it.each(["angenommen", "abgelehnt", "spam"])("is skipped when it is closed already (%s)", async (state) => {
    const { rt, svc } = setup(IDLE, NOTICEBOX);
    const q = svc.quote(AN);
    Object.assign(caseOf(svc, q), { state, closed_at: "2026-11-20T10:00:00.000Z" });
    await firstTick(rt);
    expect(svc.decisions).toEqual([]);
    expect(caseOf(svc, q).state).toBe(state);
    expect(kinds(rt)).toContain("case_skipped");
    expect(rt.store.pendingCases()).toEqual([]);
  });

  it("is skipped when it doesn't exist", async () => {
    const { rt, svc } = setup(IDLE, NOTICEBOX);
    const q = svc.quote(AN);
    svc.submissions.delete(`s-${q.id}`);
    await firstTick(rt);
    expect(svc.decisions).toEqual([]);
    expect(rt.store.pendingCases()).toEqual([]);
    expect(rt.store.openEvents()).toEqual([]);
    expect(lastOk(rt)).not.toBe(null);
  });

  it("hangs for Marcel when noticebox refuses the decision, and isn't tried again", async () => {
    const { rt, svc } = setup(IDLE, NOTICEBOX);
    const q = svc.quote(AN);
    svc.failWhen((c) => (c.url.endsWith("/decisions") ? Response.json({ error: "invalid_input" }, { status: 400 }) : undefined));
    await firstTick(rt);
    await tick(rt);
    expect(caseOf(svc, q).state).toBe("angebot");
    expect(toNoticebox(svc).filter((c) => c.method === "POST")).toHaveLength(1);
    expect(rt.store.openEvents().map((e) => [e.kind, e.subject])).toEqual([["case_refused", AN]]);
    expect(lastOk(rt)).not.toBe(null);
  });

  it.each([null, 401, 503])("is tried again while noticebox is away (%s), the draft made anyway, and decided once", async (status) => {
    const { rt, svc } = setup(IDLE, NOTICEBOX);
    const q = svc.quote(AN);
    svc.failWhen((c) => {
      if (!c.url.startsWith(NOTICEBOX_URL)) return undefined;
      if (status === null) throw new TypeError("fetch failed");
      return new Response(null, { status });
    });
    await firstTick(rt);
    expect(draftOf(svc, q).custom_value2).toBe("wartet");
    expect(lastOk(rt)).toBe(null);
    svc.failWhen(() => undefined);
    await tick(rt);
    await tick(rt);
    expect(svc.decisions).toHaveLength(1);
    expect(caseOf(svc, q).state).toBe("angenommen");
    expect(lastOk(rt)).not.toBe(null);
  });

  it("is decided once when the decision's answer was lost", async () => {
    const { rt, svc } = setup(IDLE, NOTICEBOX);
    const q = svc.quote(AN);
    let lost = true;
    const inner = rt.fetch;
    rt.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const r = await inner(input, init);
      if (lost && String(input).endsWith("/decisions")) {
        lost = false;
        throw new TypeError("fetch failed");
      }
      return r;
    }) as typeof fetch;
    await firstTick(rt);
    await tick(rt);
    expect(svc.decisions).toHaveLength(1);
    expect(caseOf(svc, q).state).toBe("angenommen");
    expect(rt.store.pendingCases()).toEqual([]);
  });

  it("doesn't hold up the prints when noticebox is away", async () => {
    const { rt, svc } = setup(IDLE, NOTICEBOX);
    const q = svc.quote(AN);
    svc.failWhen((c) => (c.url.startsWith(NOTICEBOX_URL) ? new Response(null, { status: 503 }) : undefined));
    await firstTick(rt);
    Object.assign(svc.printer, running(`${AN} Vase`));
    await tick(rt);
    expect(draftOf(svc, q).custom_value2).toBe("im Druck");
  });
});

describe("trouble", () => {
  it("goes on when the quote of a lost conversion doesn't exist any more", async () => {
    const { rt, svc } = setup();
    rt.store.setState("converting", "gone");
    const q = svc.quote(AN);
    await firstTick(rt);
    expect(q.status_id).toBe("4");
    expect(lastOk(rt)).not.toBe(null);
  });

  it("waits without its tokens", async () => {
    const { rt, svc } = setup(IDLE, { PRINT_BAMBUDDY_KEY: "", PRINT_INVOICENINJA_TOKEN: "" });
    await tick(rt);
    expect(svc.calls).toEqual([]);
  });

  it("goes on with the other prints when one is refused, and still counts the minute as failed", async () => {
    const { rt, svc } = setup();
    const a = svc.quote(AN);
    const b = svc.quote(AN2);
    await firstTick(rt);
    const ok = lastOk(rt);
    rt.clock = () => new Date("2026-11-21T12:00:00.000Z");
    svc.failWhen((c) => (c.method === "PUT" && c.url.endsWith(`/invoices/${a.invoice_id}`) ? new Response(null, { status: 400 }) : undefined));
    Object.assign(svc.printer, finished(`${AN} Vase`, T1));
    await tick(rt);
    Object.assign(svc.printer, finished(`${AN2} Vase`, T2));
    await tick(rt);
    expect([draftOf(svc, a).custom_value2, draftOf(svc, b).custom_value2]).toEqual(["wartet", "fertig"]);
    expect(lastOk(rt)).toBe(ok);
  });

  it.each([401, 403, 429, 503])("stops at the first print when Invoice Ninja answers %s, which every print would get", async (status) => {
    const { rt, svc } = setup();
    const a = svc.quote(AN);
    svc.quote(AN2);
    await firstTick(rt);
    for (const [n, t] of [
      [AN, T1],
      [AN2, T2],
    ] as const) {
      Object.assign(svc.printer, running(`${n} Vase`, t));
      await tick(rt);
    }
    Object.assign(svc.printer, finished(`${AN} Vase`, T1));
    svc.archives.forEach((x) => Object.assign(x, { status: "completed", completed_at: "2026-11-21T11:13:00+00:00" }));
    const before = svc.calls.length;
    svc.failWhen((c) => (/\/quotes\/q\d/.test(c.url) ? new Response(null, { status }) : undefined));
    await tick(rt);
    const asked = svc.calls.slice(before).filter((c) => /\/quotes\/q\d/.test(c.url));
    expect(asked.map((c) => c.url.split("/").pop())).toEqual([a.id]);
  });

  it("is pushed once when it has lasted half an hour", async () => {
    const { rt, svc } = setup();
    svc.failWhen((c) => (c.url.startsWith("https://ntfy.test") ? undefined : new Response(null, { status: 401 })));
    for (let i = 0; i < 32; i++) await tick(rt);
    expect(titles(svc)).toEqual(["print-bridge hängt"]);
    expect(svc.pushes[0]!.message).toBe("Seit 30 Minuten klappt nichts: invoiceninja answered 401. Ein Schlüssel falsch oder ein Dienst aus?");
  });

  it("is pushed for a wrong Bambuddy key too", async () => {
    const { rt, svc } = setup(IDLE, { PRINT_BAMBUDDY_KEY: "bb_wrong" });
    for (let i = 0; i < 32; i++) await tick(rt);
    expect(svc.pushes[0]?.message).toContain("bambuddy answered 401");
  });
});
