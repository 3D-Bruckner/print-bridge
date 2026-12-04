// The signed-in page: what hangs, the hide switch and the log, in Bambuddy's colours. It reads only the store and calls nobody. No script;
// every value is escaped, since a print's name is whatever its file was called.
import { createHash } from "node:crypto";
import type { EventRow } from "./db/store.ts";
import type { EventKind } from "./db/schema.ts";
import { ICON } from "./icon.ts";
import type { Runtime } from "./runtime.ts";

const NEWEST = 50;
const MARKED = 10;

const STYLE = `
:root{color-scheme:light dark;--bg:light-dark(#f5f5f5,#1a1a1a);--card:light-dark(#fff,#2d2d2d);--ink:light-dark(#1a1a1a,#fff);--mute:light-dark(#4a4a4a,#b8b8b8);--line:light-dark(#d4d4d4,#4a4a4a);--accent:#00ae42;--warn:light-dark(#fdf0d8,#3a2c10);--warnink:light-dark(#6d4300,#ffd48a)}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.45 system-ui,sans-serif}
main{max-width:44rem;margin:auto;padding:1rem;display:grid;gap:1rem}
header{display:flex;justify-content:space-between;align-items:baseline;gap:1rem}h1{font-size:1.15rem;margin:0}h2{font-size:1rem;margin:0 0 .5rem}
section{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:1rem;min-width:0;overflow-wrap:anywhere}
ul{list-style:none;margin:0;padding:0}li{border-top:1px solid var(--line);padding:.6rem 0}p{margin:.15rem 0}small{color:var(--mute);font-size:.875rem}
button{font:inherit;min-height:44px;padding:.4rem 1rem;margin-top:.5rem;border-radius:8px;border:2px solid var(--accent);background:none;color:inherit;cursor:pointer}button:hover{background:var(--accent);color:#000}button:active{transform:translateY(1px)}:focus-visible{outline:3px solid var(--ink);outline-offset:2px}
#hang.on{background:var(--warn);border-color:var(--warn)}#hang.on h2{color:var(--warnink)}#hang.on li{border-color:var(--warnink)}#hang.on small{color:inherit}
#switch button{width:100%}#log li{display:grid;grid-template-columns:4.5rem 1fr;gap:0 .75rem}time{font-variant-numeric:tabular-nums}
`;

/** Nothing is loaded and nothing runs but the one style and the icon in the page itself, and no page may frame it. */
export const PAGE_CSP = `default-src 'none'; style-src 'sha256-${createHash("sha256").update(STYLE).digest("base64")}'; img-src data:; base-uri 'none'; frame-ancestors 'none'`;

const TITLES: Partial<Record<EventKind, string>> = {
  unmatched: "Druck ohne Auftrag",
  private: "Druck ohne Nummer",
  deleted: "Auftrag gelöscht",
  not_a_draft: "Rechnung ist kein Entwurf",
  held_up: "Umwandlung angehalten",
  minute: "print-bridge hängt",
  camera: "Kamera ohne Bild",
  case_refused: "NoticeBox-Anfrage offen",
};

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ESCAPES[c]!);

type When = (at: string) => string;

/** "09:15" today, "20.11., 23:59" this year, "21.11.2025, 09:15" before. One formatter for the whole page: making one is slow. */
function clockAt(now: Date): When {
  const format = new Intl.DateTimeFormat("de-DE", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: process.env.TZ || "Europe/Berlin",
  });
  const parts = (d: Date) => Object.fromEntries(format.formatToParts(d).map((p) => [p.type, p.value]));
  const today = parts(now);
  return (at) => {
    const p = parts(new Date(at));
    const time = `${p.hour}:${p.minute}`;
    if (p.year !== today.year) return `${p.day}.${p.month}.${p.year}, ${time}`;
    return p.day === today.day && p.month === today.month ? time : `${p.day}.${p.month}., ${time}`;
  };
}

const button = (e: EventRow, done: boolean, label: string) =>
  `<form method="post" action="/event"><input type="hidden" name="id" value="${e.id}"><input type="hidden" name="done" value="${done ? 1 : 0}">` +
  `<button aria-label="${label}: ${esc(e.subject)}">${label}</button></form>`;

function hangs(open: EventRow[], when: When): string {
  if (open.length === 0) return `<section id="hang"><strong>Nichts hängt.</strong></section>`;
  const items = open.map(
    (e) =>
      `<li><strong>${TITLES[e.kind] ?? "Offen"}</strong> <small><time>${when(e.at)}</time></small><p>${esc(e.subject)}</p><p>${esc(e.text)}</p>` +
      `${e.todo ? `<p>${esc(e.todo)}</p>` : ""}${button(e, true, "Erledigt")}</li>`,
  );
  return `<section id="hang" class="on"><h2>${open.length === 1 ? "1 Sache braucht dich" : `${open.length} Dinge brauchen dich`}</h2><ul>${items.join("")}</ul></section>`;
}

function hideSwitch(hidden: boolean): string {
  const [title, text, value, label] = hidden
    ? ["Verborgen", "Dieser Druck erscheint nicht auf 3dbruckner.de. Nach dem Druck wird wieder alles öffentlich.", "0", "Wieder öffentlich machen"]
    : ["Öffentlich", "Laufende Drucke erscheinen live auf 3dbruckner.de.", "1", "Diesen Druck verbergen"];
  return `<section id="switch"><h2>${title}</h2><p>${text}</p><form method="post" action="/visibility"><input type="hidden" name="hidden" value="${value}"><button>${label}</button></form></section>`;
}

/** How an entry that hung ended, if it did. */
function ending(e: EventRow, when: When): string {
  if (!e.open_key) return "";
  if (!e.closed_at) return "<p><small>Hängt noch</small></p>";
  const at = when(e.closed_at);
  const on = `${at.includes(",") ? "am" : "um"} ${at}`;
  return e.closed_by === "marcel" ? `<p><small>Erledigt ${on}</small></p>${button(e, false, "Wieder öffnen")}` : `<p><small>Gelöst ${on}</small></p>`;
}

function log(events: EventRow[], when: When): string {
  const items = events.map(
    (e) => `<li><small><time>${when(e.at)}</time></small><div><strong>${esc(e.subject)}</strong><p>${esc(e.text)}</p>${ending(e, when)}</div></li>`,
  );
  return `<section id="log"><h2>Protokoll</h2>${items.length ? `<ul>${items.join("")}</ul>` : "<p>Noch nichts passiert.</p>"}</section>`;
}

/** The newest entries, and what Marcel marked done last even if it is older: it can be undone here. */
function logged(rt: Runtime): EventRow[] {
  const newest = rt.store.recentEvents(NEWEST);
  const ids = new Set(newest.map((e) => e.id));
  return [...newest, ...rt.store.markedEvents(MARKED).filter((e) => !ids.has(e.id))];
}

/** What the store says; the hide switch must be there even when it can't be read. */
function aroundSwitch(rt: Runtime, when: When): [string, string] {
  try {
    return [hangs(rt.store.openEvents().reverse(), when), log(logged(rt), when)];
  } catch (e) {
    rt.log.error({ error: e instanceof Error ? e.message : "error" }, "page: the log could not be read");
    return [`<section id="hang" class="on"><h2>Das Protokoll ist nicht lesbar.</h2><p>Die Datenbank von print-bridge antwortet nicht.</p></section>`, ""];
  }
}

export function controlPage(rt: Runtime, hidden: boolean): string {
  const now = rt.clock();
  const when = clockAt(now);
  const [before, after] = aroundSwitch(rt, when);
  return (
    `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<title>print-bridge</title><link rel="icon" type="image/png" href="${ICON}"><style>${STYLE}</style></head><body><main>` +
    `<header><h1>print-bridge</h1><small>Geladen um ${when(now.toISOString())}</small></header>` +
    `${before}${hideSwitch(hidden)}${after}</main></body></html>`
  );
}
