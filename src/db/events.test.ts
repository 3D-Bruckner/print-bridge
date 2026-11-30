// The log's table: what opens, closes and is deleted.
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { testRuntime } from "../testing/runtime.ts";
import { MIGRATIONS } from "./migrations.ts";
import { openStore, type Store } from "./store.ts";

const AT = "2026-11-21T09:00:00.000Z";
const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.close();
});

function setup() {
  const store = testRuntime().store;
  opened.push(store);
  const add = (openKey?: string, at = AT) =>
    store.addEvent({ kind: "held_up", subject: "3D-AN-2026-0010", text: "angehalten", ...(openKey ? { openKey } : {}) }, at);
  return { store, add, id: () => store.recentEvents(1)[0]!.id };
}

describe("an event that hangs", () => {
  it("opens once per key", () => {
    const { store, add } = setup();
    add("k");
    add("k");
    expect(store.openEvents()).toHaveLength(1);
  });

  it("marked done is not opened again", () => {
    const { store, add, id } = setup();
    add("k");
    expect(store.markEvent(id(), true, AT)).toBe(true);
    add("k");
    expect([store.openEvents().length, store.recentEvents(9).length]).toEqual([0, 1]);
  });

  it("opens again after the bridge closed it", () => {
    const { store, add, id } = setup();
    add("k");
    expect(store.markEvent(id(), true, AT)).toBe(true);
    store.closeEvents("k", "2026-11-22T09:00:00.000Z");
    expect(store.recentEvents(1)[0]).toMatchObject({ closed_at: "2026-11-22T09:00:00.000Z", closed_by: "bridge" });
    add("k");
    expect([store.openEvents().length, store.recentEvents(9).length]).toEqual([1, 2]);
  });

  it("done is undone", () => {
    const { store, add, id } = setup();
    add("k");
    store.markEvent(id(), true, AT);
    expect(store.markEvent(id(), false, AT)).toBe(true);
    expect(store.openEvents()).toHaveLength(1);
  });

  it("refuses what never hangs, what the bridge closed and what doesn't exist", () => {
    const { store, add, id } = setup();
    add();
    expect(store.markEvent(id(), true, AT)).toBe(false);
    add("k");
    store.closeEvents("k", AT);
    expect(store.markEvent(id(), false, AT)).toBe(false);
    expect(store.markEvent(999, true, AT)).toBe(false);
  });
});

describe("the log", () => {
  it("is newest first, the open ones oldest first", () => {
    const { store, add } = setup();
    add("a");
    add("b");
    expect(store.recentEvents(2).map((e) => e.open_key)).toEqual(["b", "a"]);
    expect(store.openEvents().map((e) => e.open_key)).toEqual(["a", "b"]);
  });

  it("prunes closed and plain events, never an open one", () => {
    const { store, add } = setup();
    const old = "2026-01-01T00:00:00.000Z";
    add(undefined, old);
    add("closed", old);
    store.closeEvents("closed", old);
    add("open", old);
    store.pruneEvents("2026-06-01T00:00:00.000Z");
    expect(store.recentEvents(9).map((e) => e.open_key)).toEqual(["open"]);
  });

  it("a database of 0.6.0 gets the table and keeps its prints", () => {
    const dir = mkdtempSync(join(process.env.DATA_DIR!, "db-"));
    const raw = new Database(join(dir, "print-bridge.sqlite"));
    raw.exec(MIGRATIONS[0]!.sql);
    raw.pragma("user_version = 1");
    raw.prepare("insert into prints (start, task, state, updated_at) values ('1', 'Vase', 'seen', ?)").run(AT);
    raw.close();
    const store = openStore(dir);
    expect(store.print("1")?.task).toBe("Vase");
    expect(store.recentEvents(1)).toEqual([]);
    store.close();
  });
});

describe("pruning", () => {
  const OLD = "2026-01-01T00:00:00.000Z";
  const NOW = "2026-11-21T09:00:00.000Z";
  const LIMIT = "2026-08-23T09:00:00.000Z";

  it("keeps what Marcel marked done while its cause can come back", () => {
    const { store, add, id } = setup();
    add("held_up:q1", OLD);
    store.markEvent(id(), true, OLD);
    store.pruneEvents(LIMIT);
    add("held_up:q1", NOW);
    expect(store.openEvents()).toEqual([]);
  });

  it("goes by when an event was closed, so one just marked done can be undone", () => {
    const { store, add, id } = setup();
    add("print:1", OLD);
    store.markEvent(id(), true, NOW);
    store.pruneEvents(LIMIT);
    expect(store.recentEvents(9)).toHaveLength(1);
  });

  it("deletes a print marked done long ago, whose cause can't come back", () => {
    const { store, add, id } = setup();
    add("print:1", OLD);
    store.markEvent(id(), true, OLD);
    store.pruneEvents(LIMIT);
    expect(store.recentEvents(9)).toEqual([]);
  });
});
