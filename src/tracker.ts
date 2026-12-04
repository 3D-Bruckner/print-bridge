// The print-bridge's minute. An approved quote becomes an invoice draft, and that draft is the job to print (ADR 0008): it waits; a print
// with the quote's or the invoice's number in its name belongs to it (im Druck); a print that ends writes its time and grams to the
// draft, and with its last part it is fertig; a failed one puts it back to waiting. Marcel checks and sends the draft. The prints are
// Bambuddy's archive (one entry per print, by its id); every step is written down before the next (src/db), so a failure in the middle
// is picked up the next minute without writing anything twice. Without its key and token it does nothing. With noticebox's, the case
// an approved quote came from is closed as angenommen once its draft is made (#54).
//
// Only an approved quote is converted, only drafts are written to, and nothing is ever sent (ADR 0007).
import { recentPrints, type Print } from "./bambuddy.ts";
import { configured } from "./config.ts";
import {
  addNote,
  APPROVED,
  approvedQuotes,
  convert,
  CONVERTED,
  getInvoice,
  getQuote,
  invoiceByNumber,
  isDraft,
  isOpen,
  quoteByNumber,
  quoteOf,
  setDruckstatus,
  waitingDrafts,
  type Invoice,
  type Quote,
} from "./invoiceninja.ts";
import { BY_HAND, event, safely } from "./events.ts";
import type { CaseRow, PrintRow } from "./db/store.ts";
import { accept, getSubmission, submissionOf } from "./noticebox.ts";
import { push } from "./push.ts";
import type { Runtime } from "./runtime.ts";
import { ServiceError } from "./serviceerror.ts";

/** When the bridge first looked at Bambuddy's archive: an ended print that began before it is history, not work. */
const SINCE = "since";
/** The quote being converted, written down before: a conversion whose answer was lost is checked too (ADR 0007). */
const CONVERTING = "converting";
/** The invoice of a conversion that was no draft: until it is dealt with, nothing is converted (ADR 0007). */
const NOT_A_DRAFT = "not_a_draft";
/** A number from before 2026-11-30, which a quote and an invoice may share. */
const OLD_NUMBER = /\b3D-\d{4}-\d{4}\b/;
/** After this many failed minutes in a row, one push. */
const STUCK_AFTER = 30;

/** Failed minutes in a row after which the log says that the minute hangs. */
const HANGS_AFTER = 5;
const MINUTE = "minute";

/** How long the log is kept. */
const KEPT_MS = 90 * 24 * 60 * 60_000;

const toldUnconfigured = new WeakSet<object>();
const health = new WeakMap<object, { failures: number; told: boolean; lastOk: string | null }>();

/** Health as /health shows it: the last minute that worked. */
export const lastOk = (rt: Runtime): string | null => health.get(rt.store)?.lastOk ?? null;

/** One minute's work; errors are logged, never thrown (the next minute tries again), and pushed once after half an hour. */
export async function tick(rt: Runtime): Promise<void> {
  if (!configured(rt.config)) {
    if (!toldUnconfigured.has(rt.store)) {
      toldUnconfigured.add(rt.store);
      rt.log.warn("print-bridge: PRINT_BAMBUDDY_KEY or PRINT_INVOICENINJA_TOKEN is missing, so it waits");
    }
    return;
  }
  const h = health.get(rt.store) ?? { failures: 0, told: false, lastOk: null };
  health.set(rt.store, h);
  try {
    await minute(rt);
    h.failures = 0;
    h.told = false;
    h.lastOk = now(rt);
    safely(rt, () => {
      rt.store.closeEvents(MINUTE, now(rt));
      rt.store.pruneEvents(new Date(rt.clock().getTime() - KEPT_MS).toISOString());
    });
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    h.failures++;
    rt.log.warn({ error, failures: h.failures }, "print-bridge: this minute failed; the next one tries again");
    if (h.failures >= STUCK_AFTER && !h.told) {
      h.told = true;
      await push(rt, {
        title: "print-bridge hängt",
        message: `Seit ${STUCK_AFTER} Minuten klappt nichts: ${error}. Ein Schlüssel falsch oder ein Dienst aus?`,
      });
    }
    if (h.failures >= HANGS_AFTER) minuteHangs(rt, error);
  }
}

/** After the push, and never in its way: the database may be what is broken. */
function minuteHangs(rt: Runtime, error: string): void {
  safely(rt, () => {
    const unsettled = rt.store.getState(CONVERTING) ? ". Eine Umwandlung ist noch ungeklärt" : "";
    event(rt, { kind: "minute", subject: "print-bridge", text: `Seit ${HANGS_AFTER} Minuten klappt nichts: ${error}${unsettled}`, openKey: MINUTE });
  });
}

const now = (rt: Runtime) => rt.clock().toISOString();

const seen = (rt: Runtime, id: string) =>
  rt.store.insertPrint({ start: id, task: "", quote_id: null, quote_number: null, part: null, parts: null, state: "seen" }, now(rt));

async function minute(rt: Runtime): Promise<void> {
  // One quote or print Invoice Ninja refuses must not hold up the ones after it; the minute still counts as failed.
  const refused: ServiceError[] = [];
  const each = async <T>(all: T[], what: (one: T) => Promise<void>): Promise<void> => {
    for (const one of all) {
      try {
        await what(one);
      } catch (e) {
        if (!(e instanceof ServiceError) || !onlyThisRequest(e)) throw e;
        rt.log.warn({ error: e.message }, "print-bridge: a quote or print was refused; on with the next");
        refused.push(e);
      }
    }
  };
  await checkLostConversion(rt);
  const approved = await approvedQuotes(rt);
  safely(rt, () => letGo(rt, approved));
  await each(approved, (q) => makeDraft(rt, q));
  const prints = await recentPrints(rt);
  if (!rt.store.getState(SINCE)) {
    // The first look: everything archived so far happened before the bridge was there (ADR 0008).
    for (const p of prints) seen(rt, p.id);
    rt.store.setState(SINCE, now(rt));
    rt.log.info({ prints: prints.length }, "print-bridge: first look at the archive; what is there is left alone");
  } else await each(prints, (p) => follow(rt, p));
  await closeCases(rt);
  if (refused[0]) throw refused[0];
}

/** A 4xx about the one request; a wrong token, too many requests or a service that is down would meet every one. */
const onlyThisRequest = (e: ServiceError) => e.status !== null && e.status >= 400 && e.status < 500 && ![401, 403, 429].includes(e.status);

/** The conversion whose answer was lost, if there was one: it is checked now, or tried again with the approved quotes. */
async function checkLostConversion(rt: Runtime): Promise<void> {
  const id = rt.store.getState(CONVERTING);
  if (!id) return;
  let quote: Quote;
  try {
    quote = await getQuote(rt, id);
  } catch (e) {
    if (!(e instanceof ServiceError) || e.status !== 404) throw e;
    return rt.store.setState(CONVERTING, "");
  }
  if (quote.invoiceId) await converted(rt, quote, await getInvoice(rt, quote.invoiceId));
  else rt.store.setState(CONVERTING, "");
}

/** A held-up quote that is approved no more (converted by hand, deleted) hangs no more. */
function letGo(rt: Runtime, approved: Quote[]): void {
  const keys = new Set(approved.map((q) => heldUp(q.id)));
  for (const key of rt.store.standingKeys("held_up")) if (!keys.has(key)) rt.store.closeEvents(key, now(rt));
}

const heldUp = (quoteId: string) => `held_up:${quoteId}`;
const notADraft = (invoiceId: string) => `not_a_draft:${invoiceId}`;

const toldHeldUp = new WeakMap<object, Set<string>>();

/** The approved quote as a draft, unless an earlier conversion made something else (ADR 0007): then it waits, with one push. */
async function makeDraft(rt: Runtime, quote: Quote): Promise<void> {
  const stopped = rt.store.getState(NOT_A_DRAFT);
  if (stopped && (await isOpen(rt, stopped))) {
    safely(rt, () =>
      event(rt, {
        kind: "held_up",
        subject: quote.number,
        text: "Umwandlung angehalten: eine frühere Umwandlung war kein Entwurf",
        openKey: heldUp(quote.id),
        todo: "Geht von selbst weiter, wenn jene Rechnung bezahlt, storniert oder gelöscht ist.",
      }),
    );
    const told = toldHeldUp.get(rt.store) ?? new Set<string>();
    toldHeldUp.set(rt.store, told);
    if (told.has(quote.id)) return;
    told.add(quote.id);
    rt.log.warn({ quote: quote.number }, "print-bridge: not converted, an earlier conversion wasn't a draft");
    await push(rt, {
      title: `Umwandlung angehalten: ${quote.number}`,
      message:
        "Das Angebot ist angenommen, aber eine frühere Umwandlung war kein Entwurf. Es geht weiter, wenn jene Rechnung bezahlt, storniert oder gelöscht ist.",
    });
    return;
  }
  if (stopped)
    rt.store.transaction(() => {
      rt.store.setState(NOT_A_DRAFT, "");
      rt.store.closeEvents(notADraft(stopped), now(rt));
      // Nothing is held up any more; a conversion refused after this has another reason.
      for (const key of rt.store.standingKeys("held_up")) rt.store.closeEvents(key, now(rt));
    });
  rt.store.setState(CONVERTING, quote.id);
  await converted(rt, quote, await convert(rt, quote.id));
}

async function converted(rt: Runtime, quote: Quote, invoice: Invoice): Promise<void> {
  if (!isDraft(invoice) || !(await setDruckstatus(rt, invoice.id, "wartet"))) {
    rt.store.transaction(() => {
      rt.store.setState(NOT_A_DRAFT, invoice.id);
      rt.store.setState(CONVERTING, "");
      event(rt, {
        kind: "not_a_draft",
        subject: invoice.number,
        text: "Kein Entwurf: es wird kein Angebot mehr umgewandelt",
        openKey: notADraft(invoice.id),
        todo: "Rechnung prüfen. Schon bezahlt, storniert oder gelöscht? Dann Erledigt drücken.",
      });
    });
    rt.log.error({ quote: quote.number, invoice: invoice.number }, "print-bridge: the conversion made no draft; nothing more is converted");
    await push(rt, {
      title: `Rechnung ${invoice.number} ist kein Entwurf`,
      message: `Invoice Ninja hat aus ${quote.number} keinen Entwurf gemacht. An der Rechnung ist nichts eingetragen, und es wird kein Angebot mehr umgewandelt, bis sie bezahlt, storniert oder gelöscht ist.`,
      priority: 5,
    });
    return;
  }
  const nb = rt.config.noticebox;
  const found = nb ? submissionOf(quote.privateNotes, nb.url) : null;
  rt.store.transaction(() => {
    rt.store.setState(CONVERTING, "");
    rt.store.closeEvents(heldUp(quote.id), now(rt));
    event(rt, { kind: "draft", subject: invoice.number, text: `Entwurf angelegt aus ${quote.number}, wartet` });
    if (typeof found === "object" && found) rt.store.addCase({ quote_id: quote.id, quote_number: quote.number, submission: found.id }, now(rt));
    else if (found) event(rt, { kind: "case_skipped", subject: quote.number, text: NO_CASE[found] });
  });
  if (typeof found === "string") rt.log.info({ quote: quote.number, why: found }, "print-bridge: the quote names no case of this noticebox; none is closed");
  rt.log.info({ quote: quote.number, invoice: invoice.number }, "print-bridge: quote approved, its draft waits for its print");
  await push(rt, {
    title: `Auftrag: ${invoice.number}`,
    message: `${quote.number} ist angenommen, der Rechnungsentwurf ${invoice.number} ist angelegt. Zum Drucken eine der beiden Nummern in den Namen.`,
  });
}

/** "… (2/3)" at the end of a print's name: part 2 of 3; "bad" for a suffix that looks like one but isn't. */
function partOf(name: string): { part: number; parts: number } | "bad" | null {
  const m = name.match(/\((\d+)\s*\/\s*(\d+)\)\s*$/);
  if (!m) return null;
  const part = Number(m[1]);
  const parts = Number(m[2]);
  return part >= 1 && parts >= part ? { part, parts } : "bad";
}

async function follow(rt: Runtime, p: Print): Promise<void> {
  let row: PrintRow | null | undefined = rt.store.print(p.id);
  if (!row) {
    // An archive entry not seen before is work while it prints, or when it ended after the bridge first looked; one that never
    // started (an uploaded file, not a print) or began before that is history (ADR 0008).
    const since = Date.parse(rt.store.getState(SINCE)!);
    const began = p.startedAt ? Date.parse(p.startedAt) : NaN;
    const fresh = p.status === "printing" || ((p.status === "completed" || p.status === "failed") && began >= since - 60_000);
    if (!fresh) return seen(rt, p.id);
    row = await begin(rt, p);
  }
  if (!row || row.state !== "running" || !row.quote_id) return;
  if (p.status !== "completed" && p.status !== "failed") return;
  const quote = await getQuote(rt, row.quote_id);
  if (!quote.invoiceId) return;
  const invoice = await getInvoice(rt, quote.invoiceId);
  if (quote.deleted || invoice.deleted) return jobDeleted(rt, row, invoice);
  return p.status === "completed" ? finish(rt, row, p, invoice) : fail(rt, row, invoice);
}

/** Quote or draft was deleted after the print began. Not "done": a restored one must not count this print as a part (ADR 0003). */
async function jobDeleted(rt: Runtime, row: PrintRow, invoice: Invoice): Promise<void> {
  rt.store.transaction(() => {
    rt.store.updatePrint(row.start, { state: "unmatched" }, now(rt));
    event(rt, {
      kind: "deleted",
      print: row.start,
      subject: invoice.number,
      text: "Druck beendet, aber Angebot oder Entwurf ist gelöscht",
      openKey: `print:${row.start}`,
      todo: "Nichts eingetragen: von Hand prüfen.",
    });
  });
  rt.log.warn({ invoice: invoice.number }, "print-bridge: a print ended whose quote or draft is deleted");
  await push(rt, {
    title: `Auftrag gelöscht: ${invoice.number}`,
    message: `Der Druck zu ${invoice.number} ist beendet, aber das Angebot oder der Rechnungsentwurf ist gelöscht: nichts eingetragen.`,
  });
}

/** A print of no job, and what the log says about it: whether it hangs. */
const record = (rt: Runtime, p: Print, kind: "unmatched" | "private", text: string, hangs: boolean): PrintRow => {
  rt.store.transaction(() => {
    rt.store.insertPrint({ start: p.id, task: p.name, quote_id: null, quote_number: null, part: null, parts: null, state: "unmatched" }, now(rt));
    event(rt, { kind, print: p.id, subject: p.name, text, ...(hangs ? { openKey: `print:${p.id}`, todo: BY_HAND } : {}) });
  });
  return rt.store.print(p.id)!;
};

async function unmatched(rt: Runtime, p: Print, why: string): Promise<PrintRow> {
  const row = record(rt, p, "unmatched", why, true);
  rt.log.warn({ print: p.id }, "print-bridge: a print that fits no job");
  await push(rt, { title: "Druck ohne Auftrag", message: `${why}; nichts eingetragen.` });
  return row;
}

/** A print without a number is private (ADR 0002): recorded, attached to nothing; while drafts wait, one push without sound. */
async function privatePrint(rt: Runtime, p: Print): Promise<PrintRow> {
  const waiting = await waitingDrafts(rt);
  const numbers = waiting.map((i) => i.number).join(", ");
  const row = record(rt, p, "private", `Privat: keine Nummer${numbers ? `, es warteten ${numbers}` : ""}`, waiting.length > 0);
  rt.log.info({ print: p.id, waiting: waiting.length }, "print-bridge: a print without a number, taken as private");
  if (waiting.length > 0)
    await push(rt, {
      title: "Druck ohne Nummer",
      message: `Es warten: ${numbers}. Gehört er dazu, ihn in Invoice Ninja von Hand eintragen.`,
      priority: 2,
    });
  return row;
}

const numbers = (name: string, pattern: RegExp): string[] => [...new Set([...name.matchAll(new RegExp(pattern, "g"))].map((m) => m[0]))];

/** The quote a number in the print's name leads to, or why it leads to none. */
async function fromQuoteNumber(rt: Runtime, number: string): Promise<Quote | string> {
  const quote = await quoteByNumber(rt, number);
  if (!quote) return `Der Druck nennt ${number}, aber dieses Angebot gibt es nicht`;
  if (quote.deleted) return `Der Druck nennt ${number}, aber das Angebot ist gelöscht`;
  if (quote.statusId !== APPROVED && quote.statusId !== CONVERTED) return `Der Druck nennt ${number}, aber das Angebot ist noch nicht angenommen`;
  return quote;
}

async function fromInvoiceNumber(rt: Runtime, number: string): Promise<Quote | string> {
  const invoice = await invoiceByNumber(rt, number);
  if (!invoice) return `Der Druck nennt ${number}, aber diese Rechnung gibt es nicht`;
  if (invoice.deleted) return `Der Druck nennt ${number}, aber die Rechnung ist gelöscht`;
  const quote = await quoteOf(rt, invoice.id);
  if (!quote || quote.deleted) return `Der Druck nennt ${number}, aber die Rechnung ist nicht aus einem Angebot (oder das Angebot ist gelöscht)`;
  return quote;
}

/** A print not seen before: the job its numbers lead to, all of them to the same (ADR 0008). Null: not yet decided, again next minute. */
async function begin(rt: Runtime, p: Print): Promise<PrintRow | null> {
  const parts = partOf(p.name);
  if (parts === "bad") return unmatched(rt, p, "Ein Druck hat einen Teil-Zusatz, der nicht passt (z. B. „(3/2)“)");
  const old = p.name.match(OLD_NUMBER)?.[0];
  if (old) return unmatched(rt, p, `Der Druck nennt ${old}, ein altes Format, das Angebot oder Rechnung sein kann`);
  const quotes = numbers(p.name, rt.config.quotePattern);
  const invoices = numbers(p.name, rt.config.invoicePattern);
  if (quotes.length + invoices.length === 0) return privatePrint(rt, p);
  let job: Quote | null = null;
  for (const [number, find] of [...quotes.map((n) => [n, fromQuoteNumber] as const), ...invoices.map((n) => [n, fromInvoiceNumber] as const)]) {
    const found = await find(rt, number);
    if (typeof found === "string") return unmatched(rt, p, found);
    if (job && job.id !== found.id) return unmatched(rt, p, `Der Druck nennt verschiedene Aufträge (${[...quotes, ...invoices].join(", ")})`);
    job = found;
  }
  // Approved, but its draft isn't made yet (a conversion refused or held up).
  if (!job?.invoiceId) return null;
  const invoice = await getInvoice(rt, job.invoiceId);
  if (invoice.deleted) return unmatched(rt, p, `Der Druck nennt ${job.number}, aber die Rechnung dazu ist gelöscht`);
  const [quoteId, quoteNumber] = [job.id, job.number];
  rt.store.transaction(() => {
    rt.store.insertPrint(
      { start: p.id, task: p.name, quote_id: quoteId, quote_number: quoteNumber, part: parts?.part ?? null, parts: parts?.parts ?? null, state: "running" },
      now(rt),
    );
    event(rt, { kind: "started", print: p.id, subject: invoice.number, text: `Druck gestartet${parts ? ` (Teil ${parts.part}/${parts.parts})` : ""}` });
  });
  rt.log.info({ quote: job.number, invoice: invoice.number }, "print-bridge: a print started");
  if (!printed(invoice)) await setDruckstatus(rt, invoice.id, "im Druck");
  return rt.store.print(p.id)!;
}

const printed = (i: Invoice) => i.druckstatus === "fertig" || i.druckstatus === "verschickt";

function duration(p: Print): string | null {
  const minutes =
    p.seconds !== null
      ? Math.round(p.seconds / 60)
      : p.startedAt && p.completedAt
        ? Math.round((Date.parse(p.completedAt) - Date.parse(p.startedAt)) / 60_000)
        : NaN;
  if (!Number.isFinite(minutes) || minutes <= 0) return null;
  return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`;
}

const de = (n: number) => n.toLocaleString("de-DE", { maximumFractionDigits: 1 });

async function finish(rt: Runtime, row: PrintRow, p: Print, invoice: Invoice): Promise<void> {
  const took = duration(p);
  const what = [took, p.grams !== null ? `${de(p.grams)} g` : null].filter(Boolean).join(", ");
  const did = `Gedruckt${what ? ` (${what})` : ""}.`;
  const done = async (kind: "part" | "done" | "reprint", text: string, title: string, message: string): Promise<void> => {
    rt.store.transaction(() => {
      rt.store.updatePrint(row.start, { state: "done" }, now(rt));
      event(rt, { kind, print: row.start, subject: invoice.number, text: what ? `${text}: ${what}` : text });
    });
    await push(rt, { title: `${title}: ${invoice.number}`, message });
  };
  const nothingChanges = () =>
    done(
      "reprint",
      "Nachdruck, an der Rechnung ändert sich nichts",
      "Nachdruck",
      `${did} An der Rechnung ändert sich nichts: gedruckt ist sie schon, oder sie ist kein Entwurf mehr.`,
    );
  // Only a print attached by a version from before ADR 0002, which still guessed the only waiting quote.
  if (row.assumed)
    return done(
      "done",
      "Gedruckt, bitte prüfen",
      "Gedruckt, bitte prüfen",
      `${did} Der Druck hatte keine Nummer: gehört er dazu, ihn am Entwurf von Hand eintragen.`,
    );
  // note_written: it is this print's own "fertig", written by a try whose answer was lost.
  if (!isDraft(invoice) || (printed(invoice) && !row.note_written)) return nothingChanges();
  if (!row.note_written) {
    const day = new Date(p.completedAt ?? p.startedAt ?? now(rt)).toLocaleDateString("de-DE", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      timeZone: process.env.TZ || "Europe/Berlin",
    });
    const part = row.parts ? ` (Teil ${row.part}/${row.parts})` : "";
    if (!(await addNote(rt, invoice.id, `Gedruckt am ${day}${part}${what ? `: ${what}` : ""}`))) return nothingChanges();
    rt.store.updatePrint(row.start, { note_written: 1 }, now(rt));
  }
  if (row.parts && !lastPart(rt, row)) {
    await setDruckstatus(rt, invoice.id, "im Druck");
    return done("part", `Teil ${row.part}/${row.parts} fertig`, `Teil ${row.part}/${row.parts} fertig`, did);
  }
  if (!(await setDruckstatus(rt, invoice.id, "fertig"))) return nothingChanges();
  rt.log.info({ invoice: invoice.number }, "print-bridge: printed");
  return done("done", "Druck fertig, Entwurf bereit zum Prüfen", "Fertig", `${did} Der Rechnungsentwurf ist bereit: prüfen und senden.`);
}

/** Whether this part completes the job: every part 1..parts done, this one included, each counted once (ADR 0008). */
function lastPart(rt: Runtime, row: PrintRow): boolean {
  const others = rt.store.partsDone(row.quote_id!);
  const thisIsNew = !rt.store.partDone(row.quote_id!, row.part!);
  return others + (thisIsNew ? 1 : 0) >= row.parts!;
}

async function fail(rt: Runtime, row: PrintRow, invoice: Invoice): Promise<void> {
  // "wartet" already: written by a try whose answer was lost, or it was never im Druck.
  const waits = isDraft(invoice) && invoice.druckstatus === "wartet";
  const again = !row.assumed && (waits || (invoice.druckstatus === "im Druck" && (await setDruckstatus(rt, invoice.id, "wartet"))));
  const then = again ? "der Auftrag wartet wieder auf seinen Druck" : "am Rechnungsentwurf ändert sich nichts";
  rt.store.transaction(() => {
    rt.store.updatePrint(row.start, { state: "failed" }, now(rt));
    event(rt, { kind: "failed", print: row.start, subject: invoice.number, text: `Druck abgebrochen; ${then}` });
  });
  rt.log.warn({ invoice: invoice.number }, "print-bridge: a print failed");
  await push(rt, {
    title: `Druck fehlgeschlagen: ${invoice.number}`,
    message: `Der Druck zu ${invoice.number} ist abgebrochen; ${then}.`,
  });
}

const NO_CASE = {
  no_line: "Keine NoticeBox-Anfrage geschlossen: das Angebot nennt keine",
  other_host: "Keine NoticeBox-Anfrage geschlossen: das Angebot nennt eine aus einer anderen NoticeBox",
} as const;

/** The cases of the drafts made so far, closed as angenommen; one noticebox is down for, or refuses the token of, all of them. */
async function closeCases(rt: Runtime): Promise<void> {
  if (!rt.config.noticebox) return;
  for (const c of rt.store.pendingCases()) await closeCase(rt, c);
}

/**
 * Read first, then decide: a decision whose answer was lost is found closed the next minute, so none is made twice. A case that is
 * closed already, or gone, is left as it is; one noticebox refuses hangs for Marcel. A network error, a 5xx, 401, 403 or 429 leaves it
 * pending, and the minute counts as failed.
 */
async function closeCase(rt: Runtime, c: CaseRow): Promise<void> {
  const settle = (state: "closed" | "skipped", text: string, hangs = false) =>
    rt.store.transaction(() => {
      rt.store.settleCase(c.quote_id, state, now(rt));
      event(rt, {
        kind: state === "closed" ? "case_closed" : hangs ? "case_refused" : "case_skipped",
        subject: c.quote_number,
        text,
        ...(hangs ? { openKey: `case:${c.quote_id}`, todo: "In NoticeBox von Hand schließen." } : {}),
      });
    });
  try {
    const s = await getSubmission(rt, c.submission);
    if (s.closed) {
      settle("skipped", `NoticeBox-Anfrage war schon geschlossen (${s.state})`);
      return rt.log.info({ quote: c.quote_number, state: s.state }, "print-bridge: the quote's case was closed already");
    }
    await accept(rt, c.submission, `Angebot ${c.quote_number} in Invoice Ninja angenommen.`);
    settle("closed", "NoticeBox-Anfrage als angenommen geschlossen");
    rt.log.info({ quote: c.quote_number }, "print-bridge: the quote's case is closed as angenommen");
  } catch (e) {
    if (!(e instanceof ServiceError) || !onlyThisRequest(e)) throw e;
    if (e.status === 404) {
      settle("skipped", "Keine NoticeBox-Anfrage geschlossen: die genannte gibt es nicht (mehr)");
      return rt.log.info({ quote: c.quote_number }, "print-bridge: the quote's case doesn't exist");
    }
    settle("skipped", `NoticeBox hat das Schließen als angenommen abgelehnt (${e.status})`, true);
    rt.log.warn({ quote: c.quote_number, status: e.status }, "print-bridge: noticebox refused to close the quote's case");
  }
}
