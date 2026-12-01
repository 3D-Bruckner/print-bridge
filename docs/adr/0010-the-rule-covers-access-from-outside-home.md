---
status: accepted
date: 2026-12-01
decision-makers: Marcel Bruckner
---

# Only print-bridge calls Bambuddy from outside the home network; a device inside it may call it directly

## Context and Problem Statement

[ADR 0001](0001-one-bridge-on-gewerbe-1.md) says exactly one service, print-bridge, may call Bambuddy, with one limited key. On 2026-11-24 a device next to the printer, the NFC spool station, got its own Bambuddy key (homelab ADR-0283). Does the rule cover devices at home?

## Considered Options

- The rule covers every caller, and a device at home goes through the bridge.
- The rule covers access from outside the home network only.

## Decision Outcome

The rule covers access from outside (Marcel, 2026-11-24; written down here on 2026-12-01). Whatever reaches the printer or its data from outside the home network goes through print-bridge, the only such service, with its one read-only key. A device in the home network may call Bambuddy directly, with a key of its own. No visitor request reaches home, as before. This replaces the sentence in ADR 0001 that allows one caller and one key everywhere; the rest of it stands.

### Consequences

- Good, because a device next to the printer works without the bridge, gewerbe-1 or the internet.
- Bad, because Bambuddy has more than one key again, and the bridge no longer sees everything that changes there.
