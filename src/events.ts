// The log: what the bridge decided, and what hangs until it is solved or marked done. An event is written in the same transaction as the
// state it reports, so a retried minute adds none twice. Its texts are German and may name a print, so they go into no push and no log
// line.
import type { NewEvent } from "./db/store.ts";
import type { Runtime } from "./runtime.ts";

export const event = (rt: Runtime, e: NewEvent): void => rt.store.addEvent(e, rt.clock().toISOString());

/** Log work outside a state change: it must never hold up a print, a push or a good minute. */
export function safely(rt: Runtime, work: () => void): void {
  try {
    work();
  } catch (e) {
    rt.log.warn({ error: e instanceof Error ? e.message : String(e) }, "print-bridge: the log could not be written");
  }
}

export const BY_HAND = "Gehört er zu einem Auftrag, ihn am Entwurf von Hand eintragen.";
