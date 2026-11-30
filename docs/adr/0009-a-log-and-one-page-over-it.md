---
status: accepted
date: 2026-11-30
decision-makers: Marcel Bruckner
---

# The bridge keeps a log, and one page shows it

## Context and Problem Statement

Why a print fits no job, or why nothing is converted, was only in a push: easy to miss and gone once swiped. #13 asked for a dashboard of both sides. What does the bridge show, and where?

## Decision Drivers

- A problem stays visible until it is solved.
- No further view of what another tool shows already.
- The bridge stays small, and nothing new can reach a customer (ADR 0007).

## Considered Options

- A dashboard of the printer, the jobs, the prints and the bridge's health.
- Log lines in Grafana and no page.
- A log in the database and one page over it, in the bridge.
- The same as a Next.js app on next-app-kit, with sign-in, REST and MCP.

## Decision Outcome

A log and one page in the bridge, in place of the hide page: what hangs, the hide switch, the newest entries. An entry is written in the transaction of the state it reports. What needs Marcel hangs until the bridge sees it solved or he marks it done ("Erledigt"), which changes the entry and nothing else.

Not shown, because another tool does: the printer and its picture (live page), the jobs (Invoice Ninja), each loop's last success (Gatus), costs. Opening the page calls nobody. The sign-in stays the business authentik's, in front of the bridge. It is linked from Bambuddy's sidebar in a new tab and has its colours; framing it there would need authentik's login to be framable, which it refuses for good reason.

This leaves out what the engineering conventions ask of an app (Next.js, MCP first, sign-in in the app by email): one page for one person doesn't carry them.

### Consequences

- Good, because a missed push is still on the page, with its reason and what to do.
- Good, because the page works when home or Invoice Ninja is away.
- Bad, because the bridge can't see what is fixed by hand at a draft, so such an entry needs "Erledigt".
- Bad, because the page doesn't update by itself, and print names are now in the database's log for 90 days, longer while an entry hangs or is kept as done.
