// Bambuddy's archive (GET /api/v1/archives/), Invoice Ninja (quotes, invoices, their conversion), noticebox (a submission, a decision) and
// ntfy in memory behind a fake fetch, in the shapes the real ones answer with (Bambuddy 1.3.1's ArchiveResponse, Invoice Ninja 5.13,
// noticebox 0.30). `printer` is what the A1 does now;
// every start it reports becomes an archive entry of its own, as Bambuddy makes one per print.
import type { Runtime } from "../runtime.ts";
import { fakeFetch, type Call } from "./fetch.ts";

export type Printer = { status: string; task: string; grams: string; start: string; end: string };
export type FakeQuote = {
  id: string;
  number: string;
  status_id: string;
  custom_value2: string;
  private_notes: string;
  invoice_id: string;
  is_deleted?: boolean;
};
export type FakeInvoice = { id: string; number: string; status_id: string; custom_value2: string; private_notes: string; quote: string; is_deleted?: boolean };

export type FakeSubmission = { id: string; form: string; state: string; closed_at: string | null; purged_at: string | null };

/** Where the fake noticebox is; a test sets PRINT_NOTICEBOX_URL to it. */
export const NOTICEBOX_URL = "https://noticebox.test";
/** The order form's states, as on the live noticebox: which are closed. */
const ORDER_STATES: Record<string, boolean> = { neu: false, angebot: false, angenommen: true, abgelehnt: true, spam: true };

export function fakeServices(rt: Runtime, printer: Printer) {
  const quotes = new Map<string, FakeQuote>();
  const archives = new Map<string, Record<string, unknown>>();
  const invoices = new Map<string, FakeInvoice>();
  const submissions = new Map<string, FakeSubmission>();
  /** Every decision noticebox took, in order. */
  const decisions: { id: string; to: string; reason: string }[] = [];
  const pushes: { title: string; message: string }[] = [];
  /** The priority of each push, in the same order. */
  const priorities: number[] = [];
  let fail: (c: Call) => Response | undefined = () => undefined;
  let n = 0;
  /** The status Invoice Ninja gives an invoice it makes out of a quote; "1" is a draft. */
  const conversion = { status: "1" };
  const f = fakeFetch(async (c) => {
    const refused = fail(c);
    if (refused) return refused;
    const url = new URL(c.url);
    if (rt.config.ntfyUrl && c.url.startsWith(rt.config.ntfyUrl)) {
      pushes.push({ title: c.headers.title!, message: String(c.body) });
      priorities.push(Number(c.headers.priority));
      return new Response("ok");
    }
    if (c.url.startsWith(`${NOTICEBOX_URL}/api/v1/`)) {
      const error = (status: number, code: string) => Response.json({ error: code, code }, { status });
      if (c.headers.authorization !== "Bearer nb_test") return error(401, "unauthorized");
      const m = url.pathname.match(/^\/api\/v1\/submissions\/([^/]+)(\/decisions)?$/);
      const sub = m ? submissions.get(decodeURIComponent(m[1]!)) : undefined;
      if (!m || !sub) return error(404, "not_found");
      if (c.method === "GET" && !m[2]) return Response.json(sub);
      if (c.method === "POST" && m[2]) {
        const { to, reason } = JSON.parse(String(c.body)) as { to: string; reason: string };
        if (!(to in ORDER_STATES)) return error(400, "invalid_input");
        decisions.push({ id: sub.id, to, reason });
        Object.assign(sub, { state: to, closed_at: ORDER_STATES[to] ? "2026-11-21T09:00:00.000Z" : null });
        return Response.json(sub);
      }
      return error(405, "method_not_allowed");
    }
    if (c.url.startsWith(`${rt.config.bambuddy.url}/api/v1/archives/`)) {
      if (c.headers["x-api-key"] !== "bb_test") return new Response(JSON.stringify({ detail: "Not authenticated" }), { status: 401 });
      const status = { running: "printing", finish: "completed", failed: "failed" }[printer.status];
      const start = Date.parse(printer.start);
      if (status && !Number.isNaN(start)) {
        const key = String(start);
        const a = archives.get(key) ?? { id: archives.size + 1, filename: "plate_1.3mf" };
        const seconds = Math.round((Date.parse(printer.end) - start) / 1000);
        Object.assign(a, {
          print_name: printer.task,
          status,
          started_at: printer.start,
          completed_at: status === "printing" ? null : printer.end,
          actual_time_seconds: status === "printing" || Number.isNaN(seconds) ? null : seconds,
          filament_used_grams: Number(printer.grams),
        });
        archives.set(key, a);
      }
      return Response.json([...archives.values()].sort((x, y) => Number(y.id) - Number(x.id)));
    }
    if (c.url.startsWith(`${rt.config.invoiceNinja.url}/api/v1/`)) {
      if (c.headers["x-api-token"] !== rt.config.invoiceNinja.token) return new Response(null, { status: 401 });
      const p = url.pathname.slice("/api/v1".length);
      if (p === "/quotes" && c.method === "GET") {
        const number = url.searchParams.get("number");
        const status = url.searchParams.get("client_status");
        const list = [...quotes.values()].filter(
          (q) => (number ? q.number === number : true) && (status === "approved" ? q.status_id === "3" : status === "converted" ? q.invoice_id !== "" : true),
        );
        return Response.json({ data: list });
      }
      if (p === "/invoices" && c.method === "GET") {
        const number = url.searchParams.get("number");
        const drafts = url.searchParams.get("client_status") === "draft";
        return Response.json({ data: [...invoices.values()].filter((i) => (number ? i.number === number : true) && (drafts ? i.status_id === "1" : true)) });
      }
      const m = p.match(/^\/(quotes|invoices)\/([^/]+)$/);
      if (m && m[2] !== "bulk") {
        const store = m[1] === "quotes" ? quotes : invoices;
        const e = store.get(m[2]!) as Record<string, unknown> | undefined;
        if (!e) return new Response(null, { status: 404 });
        // Invoice Ninja refuses to change what is deleted, though it still lists it.
        if (c.method === "PUT" && e.is_deleted) return new Response(null, { status: 400 });
        if (c.method === "PUT") Object.assign(e, JSON.parse(String(c.body)));
        return Response.json({ data: e });
      }
      if (p === "/quotes/bulk" && c.method === "POST") {
        const { action, ids } = JSON.parse(String(c.body)) as { action: string; ids: string[] };
        if (action !== "convert_to_invoice") return new Response(null, { status: 400 });
        for (const id of ids) {
          const q = quotes.get(id)!;
          if (q.status_id !== "3") continue;
          const inv = {
            id: `i${++n}`,
            number: `3D-RE-2026-${String(4 + n).padStart(4, "0")}`,
            status_id: conversion.status,
            custom_value2: q.custom_value2,
            private_notes: q.private_notes,
            quote: q.id,
          };
          invoices.set(inv.id, inv);
          Object.assign(q, { status_id: "4", invoice_id: inv.id });
        }
        return Response.json({ data: ids.map((id) => quotes.get(id)) });
      }
      return new Response(null, { status: 404 });
    }
    throw new Error(`a test reached the network: ${c.url}`);
  });
  rt.fetch = f.fetch;
  return {
    calls: f.calls,
    printer,
    archives,
    quotes,
    invoices,
    conversion,
    pushes,
    priorities,
    submissions,
    decisions,
    /** An approved quote; by default its notes name a submission of its own, open in state angebot. */
    quote: (number: string, over: Partial<FakeQuote> = {}) => {
      const id = `q${++n}`;
      const sub: FakeSubmission = { id: `s-${id}`, form: "3dbruckner-order", state: "angebot", closed_at: null, purged_at: null };
      submissions.set(sub.id, sub);
      const q: FakeQuote = {
        id,
        number,
        status_id: "3",
        custom_value2: "",
        private_notes: `Request from noticebox: ${NOTICEBOX_URL}/forms/${sub.form}/submissions/${sub.id}\nAnfrage vom 20.11.2026`,
        invoice_id: "",
        ...over,
      };
      quotes.set(q.id, q);
      return q;
    },
    failWhen: (rule: (c: Call) => Response | undefined) => void (fail = rule),
  };
}
