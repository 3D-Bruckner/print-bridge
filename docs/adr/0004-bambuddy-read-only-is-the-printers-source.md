---
status: accepted
date: 2026-11-21
decision-makers: Marcel Bruckner
---

# Bambuddy is the source for the printer, and the bridge only reads it

## Context and Problem Statement

The bridge has to know when a print starts, ends or fails, and what it took. The first version read Home Assistant's `bambu_lab`. Where does the bridge read the A1's prints, and may it start any?

## Decision Drivers

- One record per print, with its own id.
- A bridge that can do no harm at the printer.

## Considered Options

- Home Assistant's `bambu_lab`.
- Bambuddy's archive, read only.
- Queue the prints in Bambuddy from the bridge.

## Decision Outcome

Bambuddy's archive, with a key that can only read. Each archive entry is one print, and its id is the print's key. The bridge starts and queues nothing; Marcel starts prints himself. Since ADR 0001 the bridge reads Bambuddy from gewerbe-1.

### Consequences

- Good, because a print has one identity and measured time and grams.
- Good, because a stolen key can start nothing.
- Bad, because the bridge sees a print only once Bambuddy has archived it, and only the 20 newest, so after a long outage older prints need a look by hand.
- Bad, because printing an approved quote stays a manual step.
