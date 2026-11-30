---
status: accepted, superseded in part by [ADR 0008](0008-the-invoice-draft-comes-first.md)
date: 2026-11-30
decision-makers: Marcel Bruckner
---

# A print without a quote number is private

## Context and Problem Statement

Marcel prints for himself on the printer that prints the orders. A print without a quote number was pushed loudly, and on 2026-11-24 a run of these buried a real order request on the same ntfy topic for three days. While exactly one quote waited, such a print was attached to that customer's quote. What is a print without a number (#17)?

## Decision Drivers

- The orders' pushes must be worth reading.
- A customer's quote must not record a print that isn't theirs.
- A forgotten number should still be noticed.

## Considered Options

- Keep guessing the only waiting quote, and only push more quietly.
- A print without a number is private; a quiet push while quotes wait.
- A separate ntfy topic for prints.

## Decision Outcome

A print without a quote number is private: it is recorded as unmatched and attached to nothing. While quotes wait, one push without sound (priority 2) names them; while none waits, there is only a log line. A wrong number, a quote that isn't approved or is deleted, and a wrong part suffix stay loud, because there the mistake is certain. Print and order pushes stay on one topic on purpose.

### Consequences

- Good, because private prints no longer drown order requests or end up on a customer's quote.
- Bad, because a forgotten number now means entering the print and converting the quote by hand, where the bridge used to note it.
- Bad, because a quiet push is easy to miss, and then the quote stays on "wartet".
