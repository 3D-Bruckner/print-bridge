// print-bridge.sqlite's schema, in order, run at open (connection.ts) and recorded in PRAGMA user_version. A migration that has
// shipped is never edited: a change is a new migration at the end.
export type Migration = { name: string; sql: string };

export const MIGRATIONS: Migration[] = [
  {
    // One row per print the A1 reported, by its start time (the printer's own id for a print is not exposed): which quote it belongs
    // to, which part of how many, and how far the bridge got with it. seen: found at the first start and never acted on (ADR 0008).
    // note_written: the quote's "Gedruckt am …" line is there, so a retry doesn't write it twice. assumed: matched as the only waiting
    // quote, not by number; such a print is noted but never converts the quote (until ADR 0002).
    name: "prints",
    sql: `
      create table prints (
        start text primary key,
        task text not null,
        quote_id text,
        quote_number text,
        part integer,
        parts integer,
        state text not null check (state in ('seen', 'running', 'unmatched', 'done', 'failed')),
        note_written integer not null default 0,
        assumed integer not null default 0,
        updated_at text not null
      );
      create table bridge_state (key text primary key, value text not null);
    `,
  },
  {
    // The log: what the bridge decided. One with an open_key hangs until it is closed, by the bridge or by Marcel ("Erledigt"); it is
    // open while closed_at is null. Ids are never used twice, so a page that is out of date can't mark another event.
    name: "events",
    sql: `
      create table events (
        id integer primary key autoincrement,
        at text not null,
        kind text not null,
        print text,
        subject text not null,
        text text not null,
        todo text,
        open_key text,
        closed_at text,
        closed_by text check (closed_by in ('bridge', 'marcel'))
      );
      create index events_at on events (at);
      create index events_open_key on events (open_key);
    `,
  },
  {
    // The noticebox case of each quote the bridge made a draft of (#54), by the quote: pending until it is closed as angenommen (closed),
    // or found closed, gone or refused (skipped). Written in the transaction of the draft, so the case is decided once.
    name: "cases",
    sql: `
      create table cases (
        quote_id text primary key,
        quote_number text not null,
        submission text not null,
        state text not null check (state in ('pending', 'closed', 'skipped')),
        updated_at text not null
      );
    `,
  },
];
