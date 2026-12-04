// The Store: every query the print-bridge makes. Domain code gets it as rt.store and never sees kysely or better-sqlite3.
import type { Selectable } from "kysely";
import { databaseAnswers, openDatabase } from "./connection.ts";
import type { CasesTable, EventKind, EventsTable, PrintsTable } from "./schema.ts";

export type PrintRow = Selectable<PrintsTable>;
export type PrintPatch = Partial<Omit<PrintRow, "start">>;

export type CaseRow = Selectable<CasesTable>;

export type EventRow = Selectable<EventsTable>;
export type NewEvent = { kind: EventKind; print?: string; subject: string; text: string; todo?: string; openKey?: string };

export type Store = {
  print(start: string): PrintRow | undefined;
  insertPrint(row: Omit<PrintRow, "note_written" | "assumed" | "updated_at"> & { assumed?: number }, at: string): void;
  updatePrint(start: string, patch: PrintPatch, at: string): void;
  /** How many different parts of the quote's print are done (a part printed twice counts once). */
  partsDone(quoteId: string): number;
  /** Whether this part of the quote's print is done already. */
  partDone(quoteId: string, part: number): boolean;
  /** Adds to the log; nothing when an event with its key hangs already, or Marcel marked it done and the bridge hasn't closed it since. */
  addEvent(e: NewEvent, at: string): void;
  /** What the key is about is over: the bridge closes its events, and the key may hang again. */
  closeEvents(openKey: string, at: string): void;
  /** Marcel's "Erledigt" and its undoing; false for an event that never hung or that the bridge closed. */
  markEvent(id: number, done: boolean, at: string): boolean;
  /** What hangs, oldest first. */
  openEvents(): EventRow[];
  /** The newest events, newest first. */
  recentEvents(limit: number): EventRow[];
  /** The keys of this kind the bridge hasn't closed: those that hang, and those Marcel marked done. */
  standingKeys(kind: EventKind): string[];
  /**
   * Deletes what is older: a plain event by its time, one that hung by when it was closed. Never one that hangs, nor one Marcel marked done
   * whose cause can come back (it would hang again); a print's and a case's can't.
   */
  pruneEvents(before: string): void;
  /** What Marcel marked done last. */
  markedEvents(limit: number): EventRow[];
  /** A quote's noticebox case, pending; nothing when the quote has one already. */
  addCase(row: Omit<CaseRow, "state" | "updated_at">, at: string): void;
  /** The cases not yet decided, oldest first. */
  pendingCases(): CaseRow[];
  settleCase(quoteId: string, state: "closed" | "skipped", at: string): void;
  getState(key: string): string | undefined;
  setState(key: string, value: string): void;
  transaction<T>(fn: () => T): T;
  answers(): boolean;
  close(): void;
};

export function openStore(dataDir: string): Store {
  const { exec, raw } = openDatabase(dataDir);
  const { q, all, first, run } = exec;
  return {
    print: (start) => first(q.selectFrom("prints").selectAll().where("start", "=", start)),
    insertPrint: (row, at) => void run(q.insertInto("prints").values({ ...row, updated_at: at })),
    updatePrint: (start, patch, at) =>
      void run(
        q
          .updateTable("prints")
          .set({ ...patch, updated_at: at })
          .where("start", "=", start),
      ),
    partsDone: (quoteId) =>
      first(
        q
          .selectFrom("prints")
          .select((eb) => eb.fn.count<number>("part").distinct().as("n"))
          .where("quote_id", "=", quoteId)
          .where("state", "=", "done"),
      )?.n ?? 0,
    partDone: (quoteId, part) =>
      first(q.selectFrom("prints").select("start").where("quote_id", "=", quoteId).where("part", "=", part).where("state", "=", "done")) !== undefined,
    addEvent: (e, at) => {
      const standing =
        e.openKey !== undefined &&
        first(
          q
            .selectFrom("events")
            .select("id")
            .where("open_key", "=", e.openKey)
            .where((eb) => eb.or([eb("closed_at", "is", null), eb("closed_by", "=", "marcel")])),
        );
      if (standing) return;
      const { openKey, ...rest } = e;
      run(q.insertInto("events").values({ ...rest, at, open_key: openKey ?? null }));
    },
    closeEvents: (openKey, at) =>
      void run(
        q
          .updateTable("events")
          .set({ closed_at: at, closed_by: "bridge" })
          .where("open_key", "=", openKey)
          .where((eb) => eb.or([eb("closed_by", "is", null), eb("closed_by", "=", "marcel")])),
      ),
    markEvent: (id, done, at) =>
      run(
        q
          .updateTable("events")
          .set(done ? { closed_at: at, closed_by: "marcel" } : { closed_at: null, closed_by: null })
          .where("id", "=", id)
          .where("open_key", "is not", null)
          .where((eb) => eb.or([eb("closed_by", "is", null), eb("closed_by", "=", "marcel")])),
      ) > 0,
    openEvents: () => all(q.selectFrom("events").selectAll().where("open_key", "is not", null).where("closed_at", "is", null).orderBy("id")),
    recentEvents: (limit) => all(q.selectFrom("events").selectAll().orderBy("id", "desc").limit(limit)),
    markedEvents: (limit) => all(q.selectFrom("events").selectAll().where("closed_by", "=", "marcel").orderBy("closed_at", "desc").limit(limit)),
    pruneEvents: (before) =>
      void run(
        q
          .deleteFrom("events")
          .where((eb) =>
            eb.or([
              eb("open_key", "is", null).and("at", "<", before),
              eb("closed_at", "<", before).and(eb.or([eb("closed_by", "=", "bridge"), eb("open_key", "like", "print:%"), eb("open_key", "like", "case:%")])),
            ]),
          ),
      ),
    standingKeys: (kind) =>
      all(
        q
          .selectFrom("events")
          .select("open_key")
          .where("kind", "=", kind)
          .where((eb) => eb.or([eb("closed_by", "is", null), eb("closed_by", "=", "marcel")])),
      ).flatMap((e) => e.open_key ?? []),
    addCase: (row, at) =>
      void run(
        q
          .insertInto("cases")
          .values({ ...row, state: "pending", updated_at: at })
          .onConflict((oc) => oc.column("quote_id").doNothing()),
      ),
    pendingCases: () => all(q.selectFrom("cases").selectAll().where("state", "=", "pending").orderBy("updated_at").orderBy("quote_id")),
    settleCase: (quoteId, state, at) => void run(q.updateTable("cases").set({ state, updated_at: at }).where("quote_id", "=", quoteId)),
    getState: (key) => first(q.selectFrom("bridge_state").select("value").where("key", "=", key))?.value,
    setState: (key, value) =>
      void run(
        q
          .insertInto("bridge_state")
          .values({ key, value })
          .onConflict((oc) => oc.column("key").doUpdateSet({ value })),
      ),
    transaction: (fn) => raw.transaction(fn)(),
    answers: () => databaseAnswers(raw),
    close: () => raw.close(),
  };
}
