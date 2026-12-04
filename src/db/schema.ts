// The tables of print-bridge.sqlite as kysely sees them (migrations.ts creates them). Generated: a column with a default.
import type { Generated } from "kysely";

export interface PrintsTable {
  start: string;
  task: string;
  quote_id: string | null;
  quote_number: string | null;
  part: number | null;
  parts: number | null;
  state: "seen" | "running" | "unmatched" | "done" | "failed";
  /** 0 or 1. */
  note_written: Generated<number>;
  /** 0 or 1. */
  assumed: Generated<number>;
  updated_at: string;
}

export type EventKind =
  | "draft"
  | "started"
  | "part"
  | "done"
  | "reprint"
  | "failed"
  | "private"
  | "unmatched"
  | "deleted"
  | "not_a_draft"
  | "held_up"
  | "minute"
  | "camera"
  | "camera_back"
  | "case_closed"
  | "case_skipped"
  | "case_refused";

export interface EventsTable {
  id: Generated<number>;
  at: string;
  kind: EventKind;
  /** Bambuddy's id of the print it is about. */
  print: string | null;
  subject: string;
  text: string;
  /** What Marcel does about it. */
  todo: string | null;
  /** Set when it hangs until closed: what it is about. */
  open_key: string | null;
  closed_at: string | null;
  closed_by: "bridge" | "marcel" | null;
}

export interface CasesTable {
  quote_id: string;
  quote_number: string;
  /** noticebox's id of the submission. */
  submission: string;
  state: "pending" | "closed" | "skipped";
  updated_at: string;
}

export interface DB {
  cases: CasesTable;
  events: EventsTable;
  prints: PrintsTable;
  bridge_state: { key: string; value: string };
}
