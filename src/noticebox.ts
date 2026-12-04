// noticebox (REST API v1) with a token of the bridge's own: the case an approved quote came from is closed as `angenommen` (#54). The
// quote's private notes start with "Request from noticebox: <url>" (invoiceninja-bridge writes it), the url being
// https://<noticebox>/forms/<form>/submissions/<id>. The bridge reads that one submission and moves it to `angenommen`, nothing else.
import type { Runtime } from "./runtime.ts";
import { call } from "./serviceerror.ts";

/** The state an accepted quote's case is moved to. */
export const ACCEPTED = "angenommen";

export type Submission = { id: string; state: string; closed: boolean };

/** The submission id in a quote's private notes, or why there is none: no such first line, or a url of another noticebox. */
export function submissionOf(notes: string, noticeboxUrl: string): { id: string } | "no_line" | "other_host" {
  const m = notes.split("\n", 1)[0]!.match(/^Request from noticebox: (\S+)\s*$/);
  if (!m) return "no_line";
  let url: URL;
  try {
    url = new URL(m[1]!);
  } catch {
    return "no_line";
  }
  if (url.origin !== new URL(noticeboxUrl).origin) return "other_host";
  const path = url.pathname.match(/^\/forms\/[^/]+\/submissions\/([^/]+)\/?$/);
  return path ? { id: decodeURIComponent(path[1]!) } : "no_line";
}

const only = (body: unknown, ...keys: string[]) => typeof body === "object" && body !== null && Object.keys(body).sort().join() === keys.sort().join();

/** Everything the bridge may ask of noticebox: read one submission, and move one to `angenommen`. */
export function allowed(method: string, path: string, body: unknown): boolean {
  if (method === "GET") return /^\/submissions\/[^/?#]+$/.test(path) && body === undefined;
  return method === "POST" && /^\/submissions\/[^/?#]+\/decisions$/.test(path) && only(body, "to", "reason") && (body as { to: unknown }).to === ACCEPTED;
}

async function api<T>(rt: Runtime, method: string, path: string, body?: unknown): Promise<T> {
  const nb = rt.config.noticebox;
  if (!nb) throw new Error("noticebox isn't configured");
  if (!allowed(method, path, body)) throw new Error("not a call the bridge may make to noticebox");
  const r = await call(rt, "noticebox", `${nb.url}/api/v1${path}`, {
    method,
    headers: {
      authorization: `Bearer ${nb.token}`,
      accept: "application/json",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    timeoutMs: 15_000,
  });
  try {
    return (await r.json()) as T;
  } catch {
    throw new Error("noticebox sent an answer that isn't JSON");
  }
}

type Raw = { id: string; state: string; closed_at: string | null; purged_at?: string | null };
const toSubmission = (s: Raw): Submission => ({ id: s.id, state: s.state, closed: Boolean(s.closed_at) || Boolean(s.purged_at) });

export const getSubmission = async (rt: Runtime, id: string) => toSubmission(await api<Raw>(rt, "GET", `/submissions/${encodeURIComponent(id)}`));

/** Moves the submission to `angenommen`; noticebox answers 400 when its form has no such state. */
export const accept = async (rt: Runtime, id: string, reason: string) =>
  toSubmission(await api<Raw>(rt, "POST", `/submissions/${encodeURIComponent(id)}/decisions`, { to: ACCEPTED, reason }));
