// Invoice Ninja v5 with a token on Marcel's account: approved quotes, their conversion into an invoice draft (Invoice Ninja's own: a
// draft, the documents copied, nothing sent), and on such a draft Druckstatus (custom_value2, "Druckstatus|wartet,im
// Druck,fertig,verschickt" in the company's custom fields) and a line in its private notes. Quotes are only read and converted.
import type { Runtime } from "./runtime.ts";
import { call, ServiceError } from "./serviceerror.ts";

export type Quote = { id: string; number: string; statusId: string; invoiceId: string; privateNotes: string; deleted: boolean };
export type Invoice = { id: string; number: string; statusId: string; druckstatus: string; privateNotes: string; deleted: boolean };
export type Druckstatus = "wartet" | "im Druck" | "fertig" | "verschickt";

type Raw = {
  id: string;
  number: string;
  status_id: string;
  custom_value2?: string | null;
  private_notes?: string | null;
  invoice_id?: string;
  is_deleted?: boolean;
};
/** What pushes and the log call a quote or an invoice without a number. */
const NO_NUMBER = "(ohne Nummer)";

const toQuote = (q: Raw): Quote => ({
  id: q.id,
  number: q.number || NO_NUMBER,
  statusId: String(q.status_id),
  invoiceId: q.invoice_id ?? "",
  privateNotes: q.private_notes ?? "",
  deleted: q.is_deleted === true,
});
const toInvoice = (i: Raw): Invoice => ({
  id: i.id,
  number: i.number || NO_NUMBER,
  statusId: String(i.status_id),
  druckstatus: i.custom_value2 ?? "",
  privateNotes: i.private_notes ?? "",
  deleted: i.is_deleted === true,
});

const only = (body: unknown, ...keys: string[]) => typeof body === "object" && body !== null && Object.keys(body).sort().join() === keys.sort().join();

/** Everything the bridge may ask of Invoice Ninja (ADR 0007): nothing here emails, sends, marks as sent or approves. */
export function allowed(method: string, path: string, body: unknown): boolean {
  if (method === "GET") return /^\/(quotes|invoices)\?(client_status|number)=[^/]*$/.test(path) || /^\/(quotes|invoices)\/[^/?#]+$/.test(path);
  if (method === "PUT") return /^\/invoices\/[^/?#]+$/.test(path) && (only(body, "custom_value2") || only(body, "private_notes"));
  if (method !== "POST" || path !== "/quotes/bulk" || !only(body, "action", "ids")) return false;
  const b = body as { action: unknown; ids: unknown };
  return b.action === "convert_to_invoice" && Array.isArray(b.ids) && b.ids.length === 1;
}

async function api<T>(rt: Runtime, method: string, path: string, body?: unknown): Promise<T> {
  if (!allowed(method, path, body)) throw new Error("not a call the bridge may make to Invoice Ninja");
  const r = await call(rt, "invoiceninja", `${rt.config.invoiceNinja.url}/api/v1${path}`, {
    method,
    headers: {
      "X-API-TOKEN": rt.config.invoiceNinja.token ?? "",
      "X-Requested-With": "XMLHttpRequest",
      accept: "application/json",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    timeoutMs: 20_000,
  });
  try {
    return (await r.json()) as T;
  } catch {
    throw new Error("invoiceninja sent an answer that isn't JSON");
  }
}

const DRAFT = "1";
const SENT = "2";
const PARTIAL = "3";
export const APPROVED = "3";
export const CONVERTED = "4";

const list = async (rt: Runtime, what: "quotes" | "invoices", query: Record<string, string>): Promise<Raw[]> =>
  (await api<{ data: Raw[] }>(rt, "GET", `/${what}?${new URLSearchParams(query)}`)).data;
const one = async (rt: Runtime, what: "quotes" | "invoices", id: string): Promise<Raw> =>
  (await api<{ data: Raw }>(rt, "GET", `/${what}/${encodeURIComponent(id)}`)).data;

/** Without the deleted ones: Invoice Ninja still lists those as approved (ADR 0003). */
export async function approvedQuotes(rt: Runtime): Promise<Quote[]> {
  const quotes = (await list(rt, "quotes", { client_status: "approved", per_page: "100" })).map(toQuote);
  return quotes.filter((q) => q.statusId === APPROVED && !q.deleted);
}

/** The one with that number; a deleted one only when no other has it. */
const byNumber = <T extends { number: string; deleted: boolean }>(all: T[], number: string): T | null => {
  const found = all.filter((x) => x.number === number);
  return found.find((x) => !x.deleted) ?? found[0] ?? null;
};
export const quoteByNumber = async (rt: Runtime, number: string) => byNumber((await list(rt, "quotes", { number })).map(toQuote), number);
export const invoiceByNumber = async (rt: Runtime, number: string) => byNumber((await list(rt, "invoices", { number })).map(toInvoice), number);

/** The quote an invoice was made from, among the newest 100: Invoice Ninja knows the link only from the quote's side. */
export async function quoteOf(rt: Runtime, invoiceId: string): Promise<Quote | null> {
  const quotes = (await list(rt, "quotes", { client_status: "converted", per_page: "100", sort: "id|desc" })).map(toQuote);
  return quotes.find((q) => q.invoiceId === invoiceId) ?? null;
}

/** The drafts whose print is awaited. */
export async function waitingDrafts(rt: Runtime): Promise<Invoice[]> {
  const drafts = (await list(rt, "invoices", { client_status: "draft", per_page: "100" })).map(toInvoice);
  return drafts.filter((i) => isDraft(i) && i.druckstatus === "wartet");
}

export const getQuote = async (rt: Runtime, id: string) => toQuote(await one(rt, "quotes", id));
export const getInvoice = async (rt: Runtime, id: string) => toInvoice(await one(rt, "invoices", id));

export const isDraft = (i: Invoice) => i.statusId === DRAFT && !i.deleted;

/** Whether an invoice that should have been a draft still needs Marcel: sent or partly paid, and not deleted. */
export async function isOpen(rt: Runtime, id: string): Promise<boolean> {
  try {
    const i = await getInvoice(rt, id);
    return !i.deleted && (i.statusId === SENT || i.statusId === PARTIAL);
  } catch (e) {
    if (e instanceof ServiceError && e.status === 404) return false;
    throw e;
  }
}

/** Druckstatus of an invoice, only while it is a draft (ADR 0007). False when it isn't, and nothing is written. */
export async function setDruckstatus(rt: Runtime, id: string, value: Druckstatus): Promise<boolean> {
  const i = await getInvoice(rt, id);
  if (!isDraft(i)) return false;
  if (i.druckstatus !== value) await api(rt, "PUT", `/invoices/${encodeURIComponent(id)}`, { custom_value2: value });
  return true;
}

/** Adds `line` to a draft's private notes, unless it is there already (an earlier try whose answer was lost). False when it is no draft. */
export async function addNote(rt: Runtime, id: string, line: string): Promise<boolean> {
  const i = await getInvoice(rt, id);
  if (!isDraft(i)) return false;
  if (!i.privateNotes.split("\n").includes(line))
    await api(rt, "PUT", `/invoices/${encodeURIComponent(id)}`, { private_notes: i.privateNotes ? `${i.privateNotes}\n${line}` : line });
  return true;
}

/** Invoice Ninja's own conversion of an approved quote. Whether the invoice is a draft is the caller's to check. */
export async function convert(rt: Runtime, quoteId: string): Promise<Invoice> {
  await api(rt, "POST", "/quotes/bulk", { action: "convert_to_invoice", ids: [quoteId] });
  const q = await getQuote(rt, quoteId);
  if (!q.invoiceId) throw new Error("Invoice Ninja did not convert the quote");
  return getInvoice(rt, q.invoiceId);
}
