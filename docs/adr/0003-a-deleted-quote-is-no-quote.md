---
status: accepted
date: 2026-11-30
decision-makers: Marcel Bruckner
---

# A deleted quote is no quote

## Context and Problem Statement

Invoice Ninja keeps listing a deleted quote as approved, but answers every change to it with 400. On 2026-11-29 a print was attached to such a quote, and the bridge failed every minute for thirteen hours, with the prints behind it waiting (#23). What does the bridge do with a deleted quote, and with a print that Invoice Ninja refuses?

## Decision Drivers

- One bad print must not hold up the others.
- Nothing is written to, or converted for, an order Marcel deleted.
- A failure must still be noticed.

## Considered Options

- Skip any failing print for good.
- Restore the quote and write to it.
- Treat a deleted quote as no quote, and go on after a refused print.

## Decision Outcome

A deleted quote is never waiting and never matched. A print whose quote is deleted before it ends is closed as unmatched, with one push and nothing written; it does not become "done", so a restored quote does not count it as one of its parts. After a 4xx about one print the bridge goes on with the next ones, and the minute still counts as failed. 401, 403, 429, a 5xx and a service that can't be reached would meet every print, so they end the minute.

### Consequences

- Good, because a deleted quote can no longer stop the bridge.
- Good, because `/health` and the push after half an hour still report a print that keeps being refused.
- Bad, because a quote restored later does not get its print back; it is entered by hand.
- Bad, because a print refused for another reason keeps the minute red until someone looks, although the rest works.
