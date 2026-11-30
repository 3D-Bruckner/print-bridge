---
status: superseded by [ADR 0008](0008-the-invoice-draft-comes-first.md)
date: 2026-11-20
decision-makers: Marcel Bruckner
---

# A quote is converted only when everything is certain

## Context and Problem Statement

A finished print makes an invoice draft out of its quote. A wrong conversion is the worst thing the bridge can do, and hard to undo. When may it convert?

## Decision Drivers

- A wrong conversion is worse than a missing one.
- A retry after a failure must write nothing twice.

## Considered Options

- Convert whenever a print ends that may belong to a quote.
- Convert only when everything is certain, and leave the rest to Marcel.

## Decision Outcome

Only when the print was seen running, or began after the bridge first looked; its name has the number of an approved quote (`3D-2026-0010 Vase`); every part `1..m` (`(k/m)` at the end of the name) is done, each counted once; and the quote is not converted already. What the first start finds is recorded as seen and never acted on. A reprint of a converted quote is noted, and its Druckstatus and invoice stay as they are. The conversion is Invoice Ninja's own into a draft; the bridge sends nothing to a customer. Every step is stored before the next.

### Consequences

- Good, because no old or unrelated print makes an invoice.
- Good, because a failure in the middle is picked up in the next minute without duplicates.
- Bad, because a print with a forgotten or wrong number means work by hand.
- Bad, because losing `print-bridge.sqlite` makes the next start a first start, which ignores the prints it finds.
