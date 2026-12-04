---
status: proposed
date: 2026-12-04
decision-makers: Marcel Bruckner
---

# An accepted quote closes its NoticeBox case

## Context and Problem Statement

A customer's request arrives in NoticeBox, invoiceninja-bridge turns it into a quote whose private notes start with `Request from noticebox: <submission url>`, and the case waits in state `angebot`. When the customer accepts the quote in Invoice Ninja's portal, print-bridge makes the invoice draft, but the case stays open until Marcel closes it as `angenommen` by hand (#54). Who closes it, and how is it done only once?

## Decision Drivers

- The case is closed the moment the order is certain, without a second look.
- A retry must never decide twice, and a NoticeBox that is away must not hold up drafts or prints.
- Nothing reaches a customer, and nothing else in NoticeBox changes.

## Considered Options

- Marcel closes it by hand, as now.
- invoiceninja-bridge follows the quote's status and closes the case (the opposite direction of invoiceninja-bridge#6).
- print-bridge closes it when it makes the draft, through NoticeBox's REST API with a token of its own.

## Decision Outcome

print-bridge closes it. Making the draft is the step where the bridge already acts on the approval, so the case closes with it. The quote's notes name the submission. The bridge uses it only when its origin is `PRINT_NOTICEBOX_URL`. The case is stored as pending in the draft's transaction and decided at the end of the minute: it is read first and moved to `angenommen` only while it is open, so a decision whose answer was lost is found closed the next minute. A case that is closed already, gone, or not named is skipped with a log entry. One that NoticeBox refuses hangs on the page for Marcel. A network error, a 5xx or a refused token leaves the case pending for the next minute. `allowed` in `src/noticebox.ts` lists the two calls: read a submission, and move it to `angenommen`. Without `PRINT_NOTICEBOX_URL` and `PRINT_NOTICEBOX_TOKEN` nothing is closed.

### Consequences

- Good, because an accepted order leaves the inbox by itself, and its retention erases it on time.
- Good, because invoiceninja-bridge#6 only needs `abgelehnt → archive`, for declines by email.
- Bad, because the bridge holds a token that can write to NoticeBox: its read+write scope covers every form, not just the order form.
- Bad, because a case closed this way was decided in Marcel's name: NoticeBox records the token's owner as the actor.
