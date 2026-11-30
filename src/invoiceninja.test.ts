// What the bridge may write to Invoice Ninja at all (ADR 0007).
import { describe, expect, it } from "vitest";
import { allowed } from "./invoiceninja.ts";

describe("what may be written to Invoice Ninja", () => {
  it.each([
    ["PUT", "/quotes/q1", { custom_value2: "wartet" }],
    ["PUT", "/quotes/q1", { private_notes: "x" }],
    ["PUT", "/invoices/i1", { custom_value2: "fertig" }],
    ["POST", "/quotes/bulk", { action: "convert_to_invoice", ids: ["q1"] }],
  ])("%s %s %j is allowed", (method, path, body) => expect(allowed(method, path, body)).toBe(true));

  it.each([
    ["POST", "/emails", { template: "email_template_invoice" }],
    ["POST", "/invoices/bulk", { action: "email", ids: ["i1"] }],
    ["POST", "/invoices/bulk", { action: "mark_sent", ids: ["i1"] }],
    ["POST", "/quotes/bulk", { action: "email", ids: ["q1"] }],
    ["POST", "/quotes/bulk", { action: "approve", ids: ["q1"] }],
    ["POST", "/quotes/bulk", { action: "convert_to_invoice", ids: ["q1", "q2"] }],
    ["POST", "/quotes/bulk", { action: "convert_to_invoice", ids: ["q1"], email_type: "invoice" }],
    ["POST", "/quotes/bulk?send_email=true", { action: "convert_to_invoice", ids: ["q1"] }],
    ["POST", "/invoices", {}],
    ["PUT", "/invoices/i1?mark_sent=true", { custom_value2: "fertig" }],
    ["PUT", "/invoices/i1?send_email=true", { custom_value2: "fertig" }],
    ["PUT", "/quotes/q1?convert=true", { custom_value2: "wartet" }],
    ["PUT", "/invoices/i1", { status_id: "2" }],
    ["PUT", "/invoices/i1", { custom_value2: "fertig", status_id: "2" }],
    ["PUT", "/invoices/i1", { private_notes: "x" }],
    ["PUT", "/invoices/i1/email", { custom_value2: "fertig" }],
    ["PUT", "/invoices/i1", undefined],
    ["PUT", "/clients/c1", { custom_value2: "x" }],
    ["DELETE", "/invoices/i1", undefined],
    ["GET", "/invoices/i1/email", undefined],
    ["GET", "/quotes/q1/convert_to_invoice", undefined],
    ["GET", "/quotes/q1/approve", undefined],
  ])("%s %s %j is refused", (method, path, body) => expect(allowed(method, path, body)).toBe(false));

  it.each([
    ["GET", "/quotes?client_status=approved&per_page=100"],
    ["GET", "/quotes?number=3D-2026-0010"],
    ["GET", "/quotes/q1"],
    ["GET", "/invoices/i1"],
  ])("%s %s is allowed", (method, path) => expect(allowed(method, path, undefined)).toBe(true));
});
