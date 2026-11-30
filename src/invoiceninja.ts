// Invoice Ninja v5 with a token of a user allowed quotes and invoices: approved quotes, a quote by number, Druckstatus (custom_value2,
// "Druckstatus|wartet,im Druck,fertig,verschickt" in the company's custom fields), a line added to a quote's private notes, and the
// conversion of a quote into an invoice draft (Invoice Ninja's own: a draft, the documents copied, nothing sent).
import type { Runtime } from "./runtime.ts";
import { call, ServiceError } from "./serviceerror.ts";

export type Quote = { id: string; number: string; statusId: string; druckstatus: string; privateNotes: string; invoiceId: string; deleted: boolean };
export type Druckstatus = "wartet" | "im Druck" | "fertig" | "verschickt";

type Raw = { id: string; number: string; status_id: string; custom_value2?: string; private_notes?: string; invoice_id?: string; is_deleted?: boolean };
const toQuote = (q: Raw): Quote => ({
  id: q.id,
  number: q.number,
  statusId: String(q.status_id),
  druckstatus: q.custom_value2 ?? "",
  privateNotes: q.private_notes ?? "",
  invoiceId: q.invoice_id ?? "",
  deleted: q.is_deleted === true,
});

const only = (body: unknown, ...keys: string[]) => typeof body === "object" && body !== null && Object.keys(body).sort().join() === keys.sort().join();

/** Everything the bridge may ask of Invoice Ninja (ADR 0007): nothing here emails, sends, marks as sent or approves. */
export function allowed(method: string, path: string, body: unknown): boolean {
  if (method === "GET") return /^\/quotes\?(client_status|number)=[^/]*$/.test(path) || /^\/(quotes|invoices)\/[^/?#]+$/.test(path);
  if (method === "PUT" && /^\/quotes\/[^/?#]+$/.test(path)) return only(body, "custom_value2") || only(body, "private_notes");
  if (method === "PUT" && /^\/invoices\/[^/?#]+$/.test(path)) return only(body, "custom_value2");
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

/** Without the deleted ones: Invoice Ninja still lists those as approved and refuses every change to them (400). */
export async function approvedQuotes(rt: Runtime): Promise<Quote[]> {
  const { data } = await api<{ data: Raw[] }>(rt, "GET", `/quotes?${new URLSearchParams({ client_status: "approved", per_page: "100" })}`);
  return data.filter((q) => String(q.status_id) === APPROVED && !q.is_deleted).map(toQuote);
}

/** The quote with that number; a deleted one only when no other has it. */
export async function quoteByNumber(rt: Runtime, number: string): Promise<Quote | null> {
  const { data } = await api<{ data: Raw[] }>(rt, "GET", `/quotes?${new URLSearchParams({ number })}`);
  const found = data.filter((x) => x.number === number);
  const q = found.find((x) => !x.is_deleted) ?? found[0];
  return q ? toQuote(q) : null;
}

export async function getQuote(rt: Runtime, id: string): Promise<Quote> {
  return toQuote((await api<{ data: Raw }>(rt, "GET", `/quotes/${encodeURIComponent(id)}`)).data);
}

export async function setDruckstatus(rt: Runtime, id: string, value: Druckstatus): Promise<void> {
  await api(rt, "PUT", `/quotes/${encodeURIComponent(id)}`, { custom_value2: value });
}

/** Adds `line` to the quote's private notes, unless it is there already (an earlier try whose answer was lost). */
export async function addQuoteNote(rt: Runtime, id: string, line: string): Promise<void> {
  const q = await getQuote(rt, id);
  if (q.privateNotes.split("\n").includes(line)) return;
  await api(rt, "PUT", `/quotes/${encodeURIComponent(id)}`, { private_notes: q.privateNotes ? `${q.privateNotes}\n${line}` : line });
}

export type Invoice = { id: string; number: string; statusId: string; deleted: boolean };

async function getInvoice(rt: Runtime, id: string): Promise<Invoice> {
  const { data } = await api<{ data: { id: string; number: string; status_id: string; is_deleted?: boolean } }>(
    rt,
    "GET",
    `/invoices/${encodeURIComponent(id)}`,
  );
  return { id: data.id, number: data.number, statusId: String(data.status_id), deleted: data.is_deleted === true };
}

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
export async function setDraftDruckstatus(rt: Runtime, id: string, value: Druckstatus): Promise<boolean> {
  if (!isDraft(await getInvoice(rt, id))) return false;
  await api(rt, "PUT", `/invoices/${encodeURIComponent(id)}`, { custom_value2: value });
  return true;
}

/** Invoice Ninja's own conversion of the quote, or the invoice an earlier one made. Whether it is a draft is the caller's to check. */
export async function invoiceFor(rt: Runtime, quoteId: string): Promise<Invoice> {
  let q = await getQuote(rt, quoteId);
  if (q.statusId !== CONVERTED || !q.invoiceId) {
    await api(rt, "POST", "/quotes/bulk", { action: "convert_to_invoice", ids: [quoteId] });
    q = await getQuote(rt, quoteId);
    if (!q.invoiceId) throw new Error("Invoice Ninja did not convert the quote");
  }
  return getInvoice(rt, q.invoiceId);
}
