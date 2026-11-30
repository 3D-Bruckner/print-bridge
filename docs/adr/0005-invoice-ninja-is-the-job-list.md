---
status: accepted, superseded in part by [ADR 0008](0008-the-invoice-draft-comes-first.md)
date: 2026-11-20
decision-makers: Marcel Bruckner
---

# Invoice Ninja is the job list; there is no orders service

## Context and Problem Statement

After a customer approves a quote, something has to hold which jobs wait, print and are done. Where does that state live?

## Decision Drivers

- One source of truth for an order.
- As few services as possible for one printer.

## Considered Options

- An `orders` service between noticebox, Invoice Ninja and the printer.
- Invoice Ninja, with a custom field for the print state.

## Decision Outcome

Invoice Ninja. An approved quote with Druckstatus (`custom_value2`) `wartet` is a job; the bridge sets `wartet`, `im Druck` and `fertig`, Marcel sets `verschickt`. The bridge talks to Invoice Ninja with an API token of its own on Marcel's account, because a restricted user would have needed a mailbox for its invite.

### Consequences

- Good, because there is no second place to keep in step.
- Good, because Marcel sees the print state where the quote is.
- Bad, because the state is per quote, not per line.
- Bad, because the token could read and change more than the quotes the bridge needs (accepted on 2026-11-20 for one printer and this volume).
