---
status: accepted
date: 2026-11-30
decision-makers: Marcel Bruckner
---

# Only drafts are written, and nothing is ever sent

## Context and Problem Statement

A quote may become an invoice only as a draft, and no customer may ever be emailed automatically (#29). Invoice Ninja's conversion through the API makes a draft today, but the bridge relied on that without checking it. How is the rule kept when Invoice Ninja or the bridge changes?

## Decision Drivers

- An invoice sent by mistake can't be taken back.
- The rule must not depend on a setting or on Invoice Ninja's inner workings.

## Considered Options

- Trust Invoice Ninja's conversion.
- Turn on Invoice Ninja's `auto_convert_quote`.
- Check every conversion, and list in code what the bridge may ask of Invoice Ninja.

## Decision Outcome

Check and list. `allowed` in `src/invoiceninja.ts` names every call the bridge may make; none of them emails, sends, marks as sent or approves, and any other is refused. After a conversion the invoice must be a draft. If it isn't, nothing is written to it, one push says so, and no quote is converted until that invoice is paid, cancelled, reversed or deleted. An invoice's Druckstatus is written only while it is a draft. The quote being converted is stored first, so a conversion whose answer was lost is checked as well.

`auto_convert_quote` stays off: when a customer approves in the portal, Invoice Ninja 5.13 marks that invoice as sent, so there is no draft to check, and its reminders may email the customer.

### Consequences

- Good, because a change in Invoice Ninja is noticed at the first conversion and stops the following ones.
- Good, because a new call has to be added to the list on purpose.
- Bad, because the check comes after the conversion: the first wrong invoice exists, and what Invoice Ninja did by itself can't be undone.
- Bad, because an invoice Marcel sends between a lost answer and the next try counts as no draft, and holds up conversions until it is paid.
