// The print-bridge's minute against Bambuddy and Invoice Ninja in memory (testing/services.ts).
import { afterEach, describe, expect, it } from "vitest";
import { lastOk, tick } from "./tracker.ts";
import { testRuntime } from "./testing/runtime.ts";
import { fakeServices, type Printer } from "./testing/services.ts";
import type { Runtime } from "./runtime.ts";

const opened: Runtime[] = [];
afterEach(() => {
  for (const rt of opened.splice(0)) rt.store.close();
});

const IDLE: Printer = { status: "idle", task: "", grams: "0", start: "unknown", end: "unknown" };

function setup(printer: Printer = IDLE, env: Record<string, string> = {}) {
  const rt = testRuntime(env);
  opened.push(rt);
  rt.clock = () => new Date("2026-11-21T09:00:00.000Z");
  const svc = fakeServices(rt, { ...printer });
  return { rt, svc };
}

/** The printer starts `task` at 10:00 Berlin time, then finishes it at 12:13 with 48.6 g. */
const running = (task: string, start = "2026-11-21T09:00:00+00:00"): Printer => ({
  status: "running",
  task,
  grams: "48.6",
  start,
  end: "2026-11-21T11:13:00+00:00",
});
const finished = (task: string, start = "2026-11-21T09:00:00+00:00"): Printer => ({ ...running(task, start), status: "finish" });

async function firstTick(rt: Runtime) {
  await tick(rt); // the first start records what it finds and does nothing else
}

describe("the minute", () => {
  it("marks an approved quote without a Druckstatus as waiting, and leaves the others", async () => {
    const { rt, svc } = setup();
    const a = svc.quote("3D-2026-0010");
    const b = svc.quote("3D-2026-0011", { custom_value2: "fertig" });
    const draft = svc.quote("3D-2026-0012", { status_id: "1" });
    await firstTick(rt);
    expect([a.custom_value2, b.custom_value2, draft.custom_value2]).toEqual(["wartet", "fertig", ""]);
  });

  it("takes a print through to the invoice draft: im Druck, the note, fertig, the invoice, one push", async () => {
    const { rt, svc } = setup();
    const q = svc.quote("3D-2026-0010");
    await firstTick(rt);
    Object.assign(svc.printer, running("3D-2026-0010 Vase"));
    await tick(rt);
    expect(q.custom_value2).toBe("im Druck");
    Object.assign(svc.printer, finished("3D-2026-0010 Vase"));
    await tick(rt);
    expect(q.private_notes).toBe("Request from noticebox: https://inbox.test/x\nGedruckt am 21.11.2026: 2 h 13 min, 48,6 g");
    expect(q.status_id).toBe("4");
    const inv = svc.invoices.get(q.invoice_id)!;
    expect(inv).toMatchObject({ status_id: "1", custom_value2: "fertig" });
    expect(svc.pushes).toEqual([
      { title: "Fertig: 3D-2026-0010", message: `Gedruckt (2 h 13 min, 48,6 g). Rechnungsentwurf ${inv.number} ist angelegt: prüfen und senden.` },
    ]);
    await tick(rt);
    expect(svc.pushes).toHaveLength(1);
    expect(q.private_notes.match(/Gedruckt am/g)).toHaveLength(1);
  });

  it("does nothing with the print it finds at its first start", async () => {
    const { rt, svc } = setup(finished("3D-2026-0010 Vase"));
    const q = svc.quote("3D-2026-0010", { custom_value2: "im Druck" });
    await firstTick(rt);
    await tick(rt);
    expect([q.status_id, q.custom_value2, svc.pushes.length]).toEqual(["3", "im Druck", 0]);
  });

  it("sends nothing for a print without a number while no quote waits, but records it", async () => {
    const { rt, svc } = setup();
    svc.quote("3D-2026-0010", { custom_value2: "fertig" });
    await firstTick(rt);
    Object.assign(svc.printer, running("Vase"));
    await tick(rt);
    Object.assign(svc.printer, finished("Vase"));
    await tick(rt);
    expect(svc.pushes).toEqual([]);
    expect(rt.store.print("1")!.state).toBe("unmatched");
  });

  it.each([[["3D-2026-0010"]], [["3D-2026-0010", "3D-2026-0011"]]])(
    "assigns nothing to a print without a number while %j wait, and says so once, quietly",
    async (numbers) => {
      const { rt, svc } = setup();
      const quotes = numbers.map((n) => svc.quote(n));
      await firstTick(rt);
      Object.assign(svc.printer, running("Vase"));
      await tick(rt);
      await tick(rt);
      Object.assign(svc.printer, finished("Vase"));
      await tick(rt);
      for (const q of quotes) expect(q.private_notes).not.toContain("Gedruckt");
      expect(quotes.map((q) => [q.custom_value2, q.status_id])).toEqual(quotes.map(() => ["wartet", "3"]));
      expect(svc.pushes).toEqual([
        { title: "Druck ohne Angebotsnummer", message: `Es warten: ${numbers.join(", ")}. Gehört er dazu, ihn in Invoice Ninja von Hand eintragen.` },
      ]);
      expect(svc.priorities).toEqual([2]);
    },
  );

  it("never converts for a print an older version attached by guessing", async () => {
    const { rt, svc } = setup();
    const q = svc.quote("3D-2026-0010", { custom_value2: "im Druck" });
    await firstTick(rt);
    rt.store.insertPrint(
      { start: "1", task: "Vase", quote_id: q.id, quote_number: q.number, part: null, parts: null, state: "running", assumed: 1 },
      rt.clock().toISOString(),
    );
    Object.assign(svc.printer, finished("Vase"));
    await tick(rt);
    expect(q.status_id).toBe("3");
    expect(svc.pushes.map((p) => p.title)).toEqual(["Gedruckt, bitte prüfen: 3D-2026-0010"]);
  });

  it("still pushes loudly for a number or part suffix that is wrong", async () => {
    const { rt, svc } = setup();
    svc.quote("3D-2026-0010", { status_id: "2" });
    await firstTick(rt);
    for (const [task, start] of [
      ["3D-2026-0099 Vase", "2026-11-21T09:10:00+00:00"],
      ["3D-2026-0010 Vase", "2026-11-21T09:20:00+00:00"],
      ["Vase (3/2)", "2026-11-21T09:30:00+00:00"],
    ]) {
      Object.assign(svc.printer, finished(task!, start));
      await tick(rt);
    }
    expect(svc.pushes.map((p) => p.title)).toEqual(Array(3).fill("Druck ohne Angebot"));
    expect(svc.priorities).toEqual([4, 4, 4]);
  });

  it("converts only after the last part of a print in parts", async () => {
    const { rt, svc } = setup();
    const q = svc.quote("3D-2026-0010");
    await firstTick(rt);
    Object.assign(svc.printer, finished("3D-2026-0010 Vase (1/2)", "2026-11-21T09:30:00+00:00"));
    await tick(rt);
    expect([q.status_id, q.custom_value2]).toEqual(["3", "im Druck"]);
    expect(svc.pushes.map((p) => p.title)).toEqual(["Teil 1/2 fertig: 3D-2026-0010"]);
    Object.assign(svc.printer, finished("3D-2026-0010 Vase (2/2)"));
    await tick(rt);
    expect([q.status_id, q.custom_value2]).toEqual(["4", "fertig"]);
    expect(q.private_notes.match(/Gedruckt am/g)).toHaveLength(2);
  });

  it("puts a failed print's quote back to waiting, with a push", async () => {
    const { rt, svc } = setup();
    const q = svc.quote("3D-2026-0010");
    await firstTick(rt);
    Object.assign(svc.printer, running("3D-2026-0010 Vase"));
    await tick(rt);
    Object.assign(svc.printer, { ...running("3D-2026-0010 Vase"), status: "failed" });
    await tick(rt);
    expect([q.custom_value2, q.status_id]).toEqual(["wartet", "3"]);
    expect(svc.pushes.map((p) => p.title)).toEqual(["Druck fehlgeschlagen: 3D-2026-0010"]);
    expect(svc.pushes[0]!.message).not.toContain("Vase");
  });

  it("finishes a print it never saw running (the bridge was down)", async () => {
    const { rt, svc } = setup();
    const q = svc.quote("3D-2026-0010");
    await firstTick(rt);
    Object.assign(svc.printer, finished("3D-2026-0010 Vase"));
    await tick(rt);
    expect(q.status_id).toBe("4");
  });

  it("does nothing while the printer is off", async () => {
    const { rt, svc } = setup({ status: "unavailable", task: "unavailable", grams: "unavailable", start: "unavailable", end: "unavailable" });
    svc.quote("3D-2026-0010");
    await firstTick(rt);
    await tick(rt);
    expect(svc.pushes).toEqual([]);
  });

  it("tries again next minute when Invoice Ninja is down, without writing anything twice", async () => {
    const { rt, svc } = setup();
    const q = svc.quote("3D-2026-0010");
    await firstTick(rt);
    Object.assign(svc.printer, finished("3D-2026-0010 Vase"));
    svc.failWhen((c) => (c.url.endsWith("/quotes/bulk") ? new Response(null, { status: 503 }) : undefined));
    await tick(rt);
    expect(q.status_id).toBe("3");
    svc.failWhen(() => undefined);
    await tick(rt);
    expect(q.status_id).toBe("4");
    expect(q.private_notes.match(/Gedruckt am/g)).toHaveLength(1);
    expect(svc.pushes.map((p) => p.title)).toEqual(["Fertig: 3D-2026-0010"]);
  });

  it("waits without its tokens", async () => {
    const { rt, svc } = setup(IDLE, { PRINT_BAMBUDDY_KEY: "", PRINT_INVOICENINJA_TOKEN: "" });
    await tick(rt);
    expect(svc.calls).toEqual([]);
  });
  it("leaves an old finished print alone after a first start while the printer was off", async () => {
    const { rt, svc } = setup({ status: "unavailable", task: "unavailable", grams: "unavailable", start: "unavailable", end: "unavailable" });
    const q = svc.quote("3D-2026-0010");
    await firstTick(rt); // the printer is off: the bridge isn't started on anything yet
    rt.clock = () => new Date("2026-11-21T12:00:00.000Z");
    Object.assign(svc.printer, finished("3D-2026-0010 Vase", "2026-11-20T15:00:00+00:00")); // morning: yesterday's print
    await tick(rt);
    await tick(rt);
    expect([q.status_id, q.custom_value2, svc.pushes.length]).toEqual(["3", "wartet", 0]);
  });

  it("matches by number only an approved quote, and says so for another", async () => {
    const { rt, svc } = setup();
    const sent = svc.quote("3D-2026-0010", { status_id: "2" });
    await firstTick(rt);
    Object.assign(svc.printer, finished("3D-2026-0010 Muster"));
    await tick(rt);
    expect([sent.status_id, sent.custom_value2]).toEqual(["2", ""]);
    expect(svc.pushes).toEqual([
      { title: "Druck ohne Angebot", message: "Der Druck nennt 3D-2026-0010, aber das Angebot ist noch nicht angenommen; nichts eingetragen." },
    ]);
  });

  it("notes a reprint of a converted quote without touching its Druckstatus or invoice", async () => {
    const { rt, svc } = setup();
    const q = svc.quote("3D-2026-0010");
    await firstTick(rt);
    Object.assign(svc.printer, finished("3D-2026-0010 Vase"));
    await tick(rt);
    const inv = svc.invoices.get(q.invoice_id)!;
    inv.custom_value2 = "verschickt";
    q.custom_value2 = "verschickt";
    Object.assign(svc.printer, finished("3D-2026-0010 Vase", "2026-11-21T12:00:00+00:00"));
    await tick(rt);
    expect([q.custom_value2, inv.custom_value2, svc.invoices.size]).toEqual(["verschickt", "verschickt", 1]);
    expect(q.private_notes.match(/Gedruckt am/g)).toHaveLength(2);
    expect(svc.pushes.at(-1)).toEqual({
      title: "Nachdruck: 3D-2026-0010",
      message: `Gedruckt (48,6 g) und notiert; die Rechnung ${inv.number} gibt es schon, an ihr ändert sich nichts.`,
    });
  });

  it("counts a reprinted part once", async () => {
    const { rt, svc } = setup();
    const q = svc.quote("3D-2026-0010");
    await firstTick(rt);
    for (const [part, start] of [
      ["1/3", "2026-11-21T09:10:00+00:00"],
      ["2/3", "2026-11-21T09:20:00+00:00"],
      ["2/3", "2026-11-21T09:30:00+00:00"],
    ]) {
      Object.assign(svc.printer, finished(`3D-2026-0010 Vase (${part})`, start));
      await tick(rt);
    }
    expect(q.status_id).toBe("3");
    Object.assign(svc.printer, finished("3D-2026-0010 Vase (3/3)"));
    await tick(rt);
    expect(q.status_id).toBe("4");
  });

  it("writes the note once even when its answer was lost", async () => {
    const { rt, svc } = setup();
    const q = svc.quote("3D-2026-0010");
    await firstTick(rt);
    Object.assign(svc.printer, finished("3D-2026-0010 Vase"));
    let lost = false;
    svc.failWhen((c) => {
      if (c.method === "PUT" && String(c.body).includes("private_notes") && !lost) {
        lost = true;
        Object.assign(q, JSON.parse(String(c.body)));
        return new Response(null, { status: 504 });
      }
      return undefined;
    });
    await tick(rt);
    await tick(rt);
    expect(q.private_notes.match(/Gedruckt am/g)).toHaveLength(1);
    expect(q.status_id).toBe("4");
  });

  it("pushes once when it has failed for half an hour", async () => {
    const { rt, svc } = setup();
    svc.failWhen((c) => (c.url.startsWith("https://ntfy.test") ? undefined : new Response(null, { status: 401 })));
    await firstTick(rt);
    for (let i = 0; i < 31; i++) await tick(rt);
    expect(svc.pushes.map((p) => p.title)).toEqual(["print-bridge hängt"]);
    expect(svc.pushes[0]!.message).toBe("Seit 30 Minuten klappt nichts: invoiceninja answered 401. Ein Schlüssel falsch oder ein Dienst aus?");
  });

  it("pushes once it has failed for half an hour with a wrong Bambuddy key", async () => {
    const { rt, svc } = setup(IDLE, { PRINT_BAMBUDDY_KEY: "bb_wrong" });
    await firstTick(rt);
    for (let i = 0; i < 31; i++) await tick(rt);
    expect(svc.pushes[0]?.message).toContain("bambuddy answered 401");
  });

  it("leaves a deleted quote alone, though Invoice Ninja still lists it as approved", async () => {
    const { rt, svc } = setup();
    const q = svc.quote("3D-2026-0010", { is_deleted: true, custom_value2: "wartet" });
    svc.quote("3D-2026-0011", { is_deleted: true });
    await firstTick(rt);
    Object.assign(svc.printer, finished("Vase"));
    await tick(rt);
    expect(svc.calls.filter((c) => c.method === "PUT")).toEqual([]);
    expect([q.status_id, q.custom_value2]).toEqual(["3", "wartet"]);
    expect(svc.pushes).toEqual([]);
  });

  it("says so when a print names a deleted quote", async () => {
    const { rt, svc } = setup();
    svc.quote("3D-2026-0010", { is_deleted: true });
    await firstTick(rt);
    Object.assign(svc.printer, running("3D-2026-0010 Vase"));
    await tick(rt);
    await tick(rt);
    expect(svc.pushes).toEqual([{ title: "Druck ohne Angebot", message: "Der Druck nennt 3D-2026-0010, aber das Angebot ist gelöscht; nichts eingetragen." }]);
  });

  it("matches the quote that isn't deleted when two have the number", async () => {
    const { rt, svc } = setup();
    svc.quote("3D-2026-0010", { is_deleted: true });
    const q = svc.quote("3D-2026-0010");
    await firstTick(rt);
    Object.assign(svc.printer, running("3D-2026-0010 Vase"));
    await tick(rt);
    expect(q.custom_value2).toBe("im Druck");
  });

  it.each(["finish", "failed"])("closes a print whose quote was deleted while it ran (%s), with one push and nothing written", async (status) => {
    const { rt, svc } = setup();
    const q = svc.quote("3D-2026-0010");
    await firstTick(rt);
    Object.assign(svc.printer, running("3D-2026-0010 Vase"));
    await tick(rt);
    q.is_deleted = true;
    Object.assign(svc.printer, { ...finished("3D-2026-0010 Vase"), status });
    await tick(rt);
    await tick(rt);
    expect(svc.pushes).toEqual([
      {
        title: "Angebot gelöscht: 3D-2026-0010",
        message: "Der Druck zu 3D-2026-0010 ist beendet, aber das Angebot ist gelöscht: nichts eingetragen, keine Rechnung.",
      },
    ]);
    expect([q.status_id, svc.invoices.size]).toEqual(["3", 0]);
    expect(rt.store.print("1")!.state).toBe("unmatched");
  });

  it("goes on with the other prints when one is refused, and still counts the minute as failed", async () => {
    const { rt, svc } = setup();
    const a = svc.quote("3D-2026-0010");
    const b = svc.quote("3D-2026-0011");
    await firstTick(rt);
    Object.assign(svc.printer, finished("3D-2026-0010 Vase", "2026-11-21T09:10:00+00:00"));
    svc.failWhen((c) => (c.method === "PUT" && c.url.endsWith(`/quotes/${a.id}`) ? new Response(null, { status: 400 }) : undefined));
    await tick(rt);
    const ok = lastOk(rt);
    rt.clock = () => new Date("2026-11-21T12:00:00.000Z");
    Object.assign(svc.printer, finished("3D-2026-0011 Vase", "2026-11-21T09:20:00+00:00"));
    await tick(rt);
    expect([a.status_id, b.status_id]).toEqual(["3", "4"]);
    expect(lastOk(rt)).toBe(ok);
  });

  it.each([401, 403, 429, 503])("stops at the first print when Invoice Ninja answers %s, which every print would get", async (status) => {
    const { rt, svc } = setup();
    svc.quote("3D-2026-0010");
    svc.quote("3D-2026-0011");
    await firstTick(rt);
    const refuse = (c: { url: string }) => (/\/quotes\/q\d/.test(c.url) ? new Response(null, { status }) : undefined);
    svc.failWhen(refuse);
    Object.assign(svc.printer, finished("3D-2026-0010 Vase", "2026-11-21T09:10:00+00:00"));
    await tick(rt);
    Object.assign(svc.printer, finished("3D-2026-0011 Vase", "2026-11-21T09:20:00+00:00"));
    const before = svc.calls.length;
    await tick(rt);
    expect(svc.calls.slice(before).filter((c) => /\/quotes\/q\d/.test(c.url))).toHaveLength(1);
  });

  /** A quote printed and converted, while Invoice Ninja makes invoices of `status`. */
  async function convertedAs(status: string) {
    const { rt, svc } = setup();
    const q = svc.quote("3D-2026-0010");
    svc.conversion.status = status;
    await firstTick(rt);
    Object.assign(svc.printer, finished("3D-2026-0010 Vase", "2026-11-21T09:10:00+00:00"));
    await tick(rt);
    return { rt, svc, q, inv: svc.invoices.get(q.invoice_id)! };
  }
  const invoiceWrites = (svc: ReturnType<typeof setup>["svc"]) => svc.calls.filter((c) => c.method === "PUT" && c.url.includes("/invoices/"));

  it("writes nothing to a converted invoice that isn't a draft, and says so once", async () => {
    const { rt, svc, inv } = await convertedAs("2");
    await tick(rt);
    expect(invoiceWrites(svc)).toEqual([]);
    expect(svc.pushes).toEqual([
      {
        title: `Rechnung ${inv.number} ist kein Entwurf`,
        message: `Invoice Ninja hat aus 3D-2026-0010 keinen Entwurf gemacht. An der Rechnung ist nichts eingetragen, und es wird kein Angebot mehr umgewandelt, bis sie bezahlt, storniert oder gelöscht ist.`,
      },
    ]);
    expect(svc.priorities).toEqual([5]);
  });

  it.each([
    ["deleted", { is_deleted: true }],
    ["cancelled", { status_id: "5" }],
    ["paid", { status_id: "4" }],
  ])("converts nothing more until that invoice is %s, and still keeps the finished print", async (_, dealt) => {
    const { rt, svc, inv } = await convertedAs("2");
    svc.conversion.status = "1";
    const b = svc.quote("3D-2026-0011");
    Object.assign(svc.printer, finished("3D-2026-0011 Vase", "2026-11-21T09:20:00+00:00"));
    await tick(rt);
    await tick(rt);
    expect(b.status_id).toBe("3");
    expect(svc.pushes.map((p) => p.title).slice(1)).toEqual(["Umwandlung angehalten: 3D-2026-0011"]);
    Object.assign(inv, dealt);
    await tick(rt);
    expect(b.status_id).toBe("4");
    expect(b.private_notes.match(/Gedruckt am/g)).toHaveLength(1);
  });

  it("converts again when that invoice doesn't exist any more", async () => {
    const { rt, svc, inv } = await convertedAs("2");
    svc.conversion.status = "1";
    svc.invoices.delete(inv.id);
    const b = svc.quote("3D-2026-0011");
    Object.assign(svc.printer, finished("3D-2026-0011 Vase", "2026-11-21T09:20:00+00:00"));
    await tick(rt);
    expect(b.status_id).toBe("4");
  });

  it("checks for a draft even when the conversion's answer was lost", async () => {
    const { rt, svc } = setup();
    const q = svc.quote("3D-2026-0010");
    svc.conversion.status = "2";
    await firstTick(rt);
    Object.assign(svc.printer, finished("3D-2026-0010 Vase"));
    svc.failWhen((c) => (c.url.includes("/invoices/") ? new Response(null, { status: 503 }) : undefined));
    await tick(rt);
    expect(q.status_id).toBe("4");
    svc.failWhen(() => undefined);
    await tick(rt);
    expect(invoiceWrites(svc)).toEqual([]);
    expect(svc.pushes.map((p) => p.title)).toEqual([expect.stringContaining("ist kein Entwurf")]);
  });

  it("finishes a draft whose conversion's answer was lost, instead of calling it a reprint", async () => {
    const { rt, svc } = setup();
    const q = svc.quote("3D-2026-0010");
    await firstTick(rt);
    Object.assign(svc.printer, finished("3D-2026-0010 Vase"));
    svc.failWhen((c) => (c.url.includes("/invoices/") ? new Response(null, { status: 503 }) : undefined));
    await tick(rt);
    svc.failWhen(() => undefined);
    await tick(rt);
    expect(svc.invoices.get(q.invoice_id)!.custom_value2).toBe("fertig");
    expect(svc.pushes.map((p) => p.title)).toEqual(["Fertig: 3D-2026-0010"]);
  });
});
