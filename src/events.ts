// The log: what the bridge decided, and what hangs until it is solved or marked done. An event is written in the same transaction as the
// state it reports, so a retried minute adds none twice. Its texts are German and may name a print, so they go into no push and no log
// line.
import type { NewEvent } from "./db/store.ts";
import type { Runtime } from "./runtime.ts";

export const event = (rt: Runtime, e: NewEvent): void => rt.store.addEvent(e, rt.clock().toISOString());

export const BY_HAND = "Gehört er zu einem Auftrag, ihn am Entwurf von Hand eintragen.";
