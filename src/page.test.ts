// The signed-in page: what hangs, the hide switch, the log.
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NewEvent } from "./db/store.ts";
import { createLive, type Live } from "./live.ts";
import type { Runtime } from "./runtime.ts";
import { handle } from "./server.ts";
import { testRuntime } from "./testing/runtime.ts";

const control = { authorization: "Bearer control", "sec-fetch-site": "same-origin" };
let rt: Runtime;
let live: Live;
const ask = (method: string, path: string, headers: Record<string, string> = control, body = "") =>
  handle(rt, live, { startedAt: 0, live: null, inventory: null }, { method, path, header: (n) => headers[n], body: Buffer.from(body) });
const html = () => String(ask("GET", "/control").body);
/** The part of the page under this heading. */
const part = (id: string) => html().split(`<section id="${id}"`)[1]!.split("</section>")[0]!;
const add = (e: Partial<NewEvent> = {}, at = "2026-11-21T08:15:00.000Z") => {
  rt.store.addEvent({ kind: "unmatched", subject: "Vase", text: "passt nicht", ...e }, at);
  return rt.store.recentEvents(1)[0]!.id;
};
const mark = (id: string | number, done: string | number, headers: Record<string, string> = control) =>
  ask("POST", "/control/event", headers, `id=${id}&done=${done}`);

beforeEach(() => {
  // The test's runtime has no network: any call the page made would throw.
  rt = testRuntime({ PRINT_CONTROL_TOKEN: "control" });
  rt.clock = () => new Date("2026-11-21T09:00:00.000Z");
  live = createLive(rt);
});

describe("the page", () => {
  it("is for someone signed in", () => {
    add();
    expect(ask("GET", "/control", {}).status).toBe(403);
    expect(String(ask("GET", "/control", {}).body)).not.toContain("Vase");
  });

  it("says in one line that nothing hangs", () => {
    add();
    expect(part("hang")).toContain("Nichts hängt.");
    expect(part("hang")).not.toContain("Vase");
  });

  it("starts with what hangs: what, since when, why and what to do", () => {
    const id = add({ openKey: "print:1", todo: "Von Hand eintragen." });
    const hang = part("hang");
    for (const s of ["1 Sache braucht dich", "Druck ohne Auftrag", "09:15", "Vase", "passt nicht", "Von Hand eintragen.", `value="${id}"`, "Erledigt"])
      expect(hang).toContain(s);
    add({ openKey: "print:2" });
    expect(part("hang")).toContain("2 Dinge brauchen dich");
    expect(html().indexOf('id="hang"')).toBeLessThan(html().indexOf('id="switch"'));
    expect(html().indexOf('id="switch"')).toBeLessThan(html().indexOf('id="log"'));
  });

  it("names the day of an entry that isn't from today, in German time", () => {
    add({}, "2026-11-20T22:59:00.000Z");
    expect(part("log")).toContain("20.11., 23:59");
    add({}, "2026-11-20T23:01:00.000Z");
    expect(part("log")).toContain(">00:01<");
    add({}, "2025-11-21T08:15:00.000Z");
    expect(part("log")).toContain("21.11.2025, 09:15");
    add({}, "2026-07-01T08:15:00.000Z");
    expect(part("log")).toContain("01.07., 10:15");
  });

  it("shows the newest 50 entries, newest first, and everything that hangs", () => {
    for (let i = 1; i <= 60; i++) add({ subject: `Druck-${i}.`, openKey: `print:${i}` });
    expect(
      part("log")
        .match(/Druck-\d+\./g)!
        .slice(0, 2),
    ).toEqual(["Druck-60.", "Druck-59."]);
    expect(part("log")).toContain("Druck-11.");
    expect(part("log")).not.toContain("Druck-10.");
    expect(part("hang")).toContain("Druck-1.");
  });

  it("says when there is nothing yet", () => expect(part("log")).toContain("Noch nichts passiert."));

  it("shows a hostile name as text", () => {
    add({ subject: `<img src=x onerror="a('1')">&amp;`, text: "</section><script>", todo: "<b>", openKey: "print:1" });
    expect(html()).not.toMatch(/<img|<script|<b>/);
    expect(html()).toContain("&lt;img src=x onerror=&quot;a(&#39;1&#39;)&quot;&gt;&amp;amp;");
    expect(html().match(/<section/g)).toHaveLength(3);
  });

  it("runs no script and is framed nowhere; its one style is allowed by its hash", () => {
    const a = ask("GET", "/control");
    const style = String(a.body).match(/<style>(.*?)<\/style>/s)![1]!;
    const hash = createHash("sha256").update(style).digest("base64");
    expect(a.headers["Content-Security-Policy"]).toBe(`default-src 'none'; style-src 'sha256-${hash}'; img-src data:; base-uri 'none'; frame-ancestors 'none'`);
    expect(String(a.body)).not.toContain(" style=");
    expect(a.headers["Cache-Control"]).toBe("no-store");
  });

  it("has the hide switch", () => {
    expect(part("switch")).toContain('action="/visibility"');
    expect(part("switch")).toContain('name="hidden" value="1"');
    live.hidden = true;
    expect(part("switch")).toContain('name="hidden" value="0"');
    expect(part("switch")).toContain("Verborgen");
  });
});

describe("Erledigt", () => {
  it("takes an entry from what hangs, and Wieder öffnen brings it back", () => {
    const id = add({ openKey: "print:1" });
    const a = mark(id, 1);
    expect([a.status, a.headers.Location]).toEqual([303, "/"]);
    expect(part("hang")).toContain("Nichts hängt.");
    expect(part("log")).toContain("Erledigt um 10:00");
    expect(part("log")).toContain("Wieder öffnen");
    expect(mark(id, 0).status).toBe(303);
    expect(part("hang")).toContain("Vase");
  });

  it("has no undo for what the bridge closed", () => {
    const id = add({ openKey: "minute" });
    rt.store.closeEvents("minute", "2026-11-21T08:30:00.000Z");
    expect(part("log")).toContain("Gelöst um 09:30");
    expect(part("log")).not.toContain("Wieder öffnen");
    expect(mark(id, 0).status).toBe(303);
    expect(part("hang")).toContain("Nichts hängt.");
  });

  it("is refused without the token or from another site", () => {
    const id = add({ openKey: "print:1" });
    expect(mark(id, 1, {}).status).toBe(403);
    expect(mark(id, 1, { ...control, "sec-fetch-site": "cross-site" }).status).toBe(403);
    expect(mark(id, 1, { authorization: "Bearer control" }).status).toBe(403);
    expect(rt.store.openEvents()).toHaveLength(1);
  });

  it.each(["id=1", "done=1", "id=1&done=2", "id=1&id=2&done=1", "id=1&done=1&done=0", "id=1e0&done=1", "id=-1&done=1", `id=${"9".repeat(400)}&done=1`])(
    "refuses %s",
    (body) => {
      add({ openKey: "print:1" });
      expect(ask("POST", "/control/event", control, body).status).toBe(400);
      expect(rt.store.openEvents()).toHaveLength(1);
    },
  );

  it.each([99, "plain"])("of an out-of-date page leads back to the page and changes nothing (%s)", (which) => {
    const id = which === "plain" ? add() : 99;
    const before = rt.store.recentEvents(9);
    const a = mark(id, 1);
    expect([a.status, a.headers.Location]).toEqual([303, "/"]);
    expect(rt.store.recentEvents(9)).toEqual(before);
  });

  it("can be undone although 50 newer entries followed", () => {
    const id = add({ subject: "Alt.", openKey: "print:1" });
    for (let i = 0; i < 50; i++) add({ subject: "neu" });
    mark(id, 1);
    expect(part("log").match(/Alt\./g)!.length).toBeGreaterThan(0);
    expect(part("log")).toContain("Wieder öffnen");
    expect(part("log").match(/<li>/g)).toHaveLength(51);
    mark(id, 0);
    expect(part("hang")).toContain("Alt.");
  });

  it("says so when it can't be stored", () => {
    const id = add({ openKey: "print:1" });
    rt.store.markEvent = () => {
      throw new Error("disk full");
    };
    expect(mark(id, 1).status).toBe(503);
  });
});

it("keeps the log out of every other answer", () => {
  add({ subject: "Geheimnis", text: "Geheimnis", openKey: "print:1" });
  for (const path of ["/health", "/status.json", "/live.jpg", "/colors.json", "/costs", "/", "/event", "/control/event"])
    expect(String(ask("GET", path, {}).body)).not.toContain("Geheimnis");
});

describe("an unreadable log", () => {
  it.each(["openEvents", "recentEvents", "markedEvents"] as const)("leaves the hide switch on the page (%s)", (what) => {
    rt.store[what] = () => {
      throw new Error("database disk image is malformed");
    };
    expect(ask("GET", "/control").status).toBe(200);
    expect(part("hang")).toContain("Das Protokoll ist nicht lesbar.");
    expect(html()).not.toContain("Nichts hängt.");
    expect(part("switch")).toContain('name="hidden" value="1"');
  });
});

it.each(["/control/event", "/control/visibility"])("leads from %s back to the page, where a new sign-in ends", (path) => {
  const a = ask("GET", path);
  expect([a.status, a.headers.Location, a.body]).toEqual([303, "/", null]);
});

describe("what hangs", () => {
  it("has the newest first", () => {
    add({ subject: "Alt.", openKey: "print:1" });
    add({ subject: "Neu.", openKey: "print:2" });
    expect(part("hang").match(/(Alt|Neu)\.(?=<\/p>)/g)).toEqual(["Neu.", "Alt."]);
  });

  it("says when the bridge saw it solved, also after Erledigt", () => {
    const id = add({ openKey: "minute" });
    mark(id, 1);
    rt.store.closeEvents("minute", "2026-11-21T09:30:00.000Z");
    expect(part("log")).toContain("Gelöst um 10:30");
  });

  it("makes a thousand entries without formatting each from scratch", () => {
    for (let i = 0; i < 1000; i++) add({ openKey: `print:${i}` });
    const made = vi.spyOn(Intl, "DateTimeFormat");
    const locale = [vi.spyOn(Date.prototype, "toLocaleDateString"), vi.spyOn(Date.prototype, "toLocaleTimeString"), vi.spyOn(Date.prototype, "toLocaleString")];
    try {
      expect(part("hang")).toContain("1000 Dinge brauchen dich");
      expect(made.mock.calls.length).toBeLessThanOrEqual(2);
      for (const l of locale) expect(l).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });
});

it("brings its tab icon along, a PNG, and no other image", () => {
  const icon = html().match(/<link rel="icon" type="image\/png" href="data:image\/png;base64,([A-Za-z0-9+/=]+)">/);
  const png = Buffer.from(icon![1]!, "base64");
  expect(png.subarray(1, 4).toString()).toBe("PNG");
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([64, 64]);
  expect(html().match(/data:|<img/g)).toHaveLength(1);
});
