---
status: accepted
date: 2026-11-30
decision-makers: Marcel Bruckner
---

# The invoice draft comes first, and it is the job to print

## Context and Problem Statement

Until 0.5.0 the bridge made the invoice draft when the last print was done (ADR 0006). Marcel wants an approved quote to become a draft at once, and a print only for such a draft (#31). What is the job, and how does a print find it?

## Decision Drivers

- Nothing is printed for an order without an approved quote.
- A draft is checked and sent by Marcel, never automatically (ADR 0007).
- A print must not land on another customer's order.

## Considered Options

- Keep converting after the print.
- Invoice Ninja's `auto_convert_quote`, which marks the invoice as sent (ADR 0007).
- The bridge converts each approved quote, and the draft is the job; a print carries the quote's number, the invoice's, or either.

## Decision Outcome

The bridge converts each approved quote into a draft within a minute and sets its Druckstatus to `wartet`. Only an invoice made from a quote is a job, also when Marcel converted it. Quotes are numbered `3D-AN-…` and invoices `3D-RE-…` in Invoice Ninja, and a print may carry either or both; they must lead to the same job. The old format `3D-…` is refused, because a quote and an invoice may share it. Every refusal pushes loudly and attaches nothing.

`im Druck`, `fertig` and the note with time and grams go to the draft; quotes are only read and converted. With parts (`(k/m)` at the end of the name), each is counted once, and the last makes the job `fertig`. If the draft is `fertig` already, or is no draft any more, nothing is written (a reprint). What the first start finds in the archive is recorded as seen and never acted on. Every step is stored before the next. This replaces ADR 0006, and the parts of ADR 0002 and 0005 that name the quote as the job.

### Consequences

- Good, because a draft says what to print, and the number that ends up on the invoice is known before printing.
- Good, because a print can be named while slicing, with the quote's number.
- Bad, because every approval uses up an invoice number: a cancelled order leaves a deleted draft and a gap.
- Bad, because a draft no longer means "printed"; only Druckstatus says that.
- Bad, because a quote that isn't for a print is converted as well.
- Bad, because Invoice Ninja knows the link only from the quote: an invoice older than the newest 100 converted quotes is found by the quote's number only.
