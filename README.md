# print-bridge

The one service between the printer's Bambuddy and everything else of 3dbruckner.de, and the only service outside the home network that calls Bambuddy, with one read-only API key. Where it runs is the deployment's business, not this repository's. Why: [`docs/adr/0001-one-bridge-on-gewerbe-1.md`](docs/adr/0001-one-bridge-on-gewerbe-1.md).

```mermaid
flowchart LR
  subgraph home["Home"]
    B["Bambuddy"]
  end
  PB["print-bridge"]
  IN["Invoice Ninja"]
  C["Reverse proxy"]
  PB -->|"status every 3 s, picture while public,<br/>prints every minute, spools every 5 min"| B
  PB -->|"every minute"| IN
  PB -->|"pushes"| N["ntfy"]
  PB -->|"closes accepted cases"| NB["NoticeBox"]
  V["Browser"] -->|"/status.json, /live.jpg"| C
  W["Website build"] -->|"/colors.json"| C
  P["Portfolio"] -->|"/costs, token"| C
  H["Page, behind a sign-in"] -->|"/control, token"| C
  C --> PB
```

## What it does

**Orders, every minute:**

- **makes the draft:** an approved quote becomes an invoice **draft** with Druckstatus `wartet`, and Marcel gets a push with its number;
- **closes the request:** the NoticeBox case the quote came from (the `Request from noticebox: …` line in its private notes) is closed as `angenommen`; a case without the line, closed already or gone is left as it is ([ADR 0011](docs/adr/0011-an-accepted-quote-closes-its-noticebox-case.md));
- **follows the print:** it reads the Bambu A1's prints from Bambuddy's archive, and when a print starts, its draft is `im Druck`;
- **finishes the job:** when the print ends, the draft's private notes get a line with the time and grams, Druckstatus is `fertig`, and Marcel gets a push. He checks and sends the draft.

A print finds its job by the quote's or the invoice's number in its name (`3D-AN-2026-0016 Vase` or `3D-RE-2026-0006 Vase`, with `(2/3)` at the end for part 2 of 3). Only an invoice made from a quote is a job. Without a number, a print is private and attached to nothing; while drafts wait, one push without sound names them. The bridge sends nothing to a customer, writes only to drafts and starts no print.

**Live picture, every 3 s:** while a print runs and isn't hidden, visitors get the camera picture and the status, progress and end time, never the job's name. A failed status, a failed camera or a picture older than 30 s reads as "not printing". A running print without a picture for 10 minutes sends one push.

**Page:** `/control` shows what hangs, with what to do about it, the hide switch and the newest log entries ([ADR 0009](docs/adr/0009-a-log-and-one-page-over-it.md)). It needs the control token, so it belongs behind a sign-in, with the proxy adding the token once someone is signed in. "Erledigt" closes an entry and changes nothing else. A hidden print stays hidden through a restart and returns to public when it ends.

**Log:** each decision and its reason is recorded in the database for 90 days; what needs Marcel stays open until it is solved.

**Inventory, every five minutes:** the public colours for the site's build, and the average purchase cost per kilogram for the portfolio's signed-in form. Both stay when Bambuddy is away.

## What it serves

| Path                                                              | Who                                          | What                                                                     |
| ----------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------ |
| `GET /status.json`, `GET /live.jpg`                               | Everyone                                     | The live print                                                           |
| `GET /colors.json`                                                | Everyone                                     | Colour, material, finish and swatch                                      |
| `GET /costs`                                                      | Portfolio, with `PRINT_COSTS_TOKEN`          | Average purchase cost per kilogram                                       |
| `GET /control`, `POST /control/visibility`, `POST /control/event` | The page's Caddy, with `PRINT_CONTROL_TOKEN` | What hangs, the hide switch, the log                                     |
| `GET /health`                                                     | The private network                          | Database, last good minute, and `stale`: the jobs with no recent success |

## Deploying

The compose file is `print-bridge/` in the business stacks, and its settings come from the business's Ansible vault. `.env.example` lists every setting. Keep `print-bridge.sqlite`: it records which print belongs to which job and how far it got. Without it the next start acts on no print it finds, so prints of open jobs need a look by hand. Never run two bridges at once.

The decisions are in [`docs/adr/`](docs/adr/).

AGPL-3.0-only.
