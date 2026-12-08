# gmail-wave-engine

Cold-outreach automation I run in production for my web agency: builds personalized
email queues, sends them through the Gmail API with human pacing, and keeps a Google
Sheets prospect tracker in sync automatically. Runs unattended on Windows Task
Scheduler. Built and maintained end to end with Claude Code.

Runs real waves on a schedule with zero manual tracker bookkeeping.

## How it works

```
build-bump-wave.js   earlier queues -> filtered bump queues (DNC, bounces, caps)
preview-wave.js      queue JSON -> human-readable preview for a manual pass
stage-tracker.js     stamps "BUMP DRAFT STAGED <date>" on tracker rows (by email)
send-wave.js         sends with 4-6 min jitter, flips tracker rows to "EMAILED",
                     enforces a per-address touch cap and a do-not-contact list
read-tracker.js      dumps the tracker for inspection
```

The tracker is the source of truth a human actually looks at (a Google Sheet with
Status / Notes columns). Every automated action writes itself there, so the sheet
always reflects reality even if a run is killed halfway: send-wave stamps per send,
not per batch.

## Safety rails (the interesting part)

- **Touch cap:** after N outbound touches (default 3: initial + 2 bumps) an address
  is auto-added to the do-not-contact list and never emailed again.
- **DNC list:** replies and opt-outs go in `do-not-outbound.txt`; every sender run
  checks it before every single send.
- **Send log as ledger:** touch counts are derived from the append-only send log,
  not from mutable state, so restarts can't double-send.
- **Human pacing:** randomized 4-6 minute gaps; daily cap enforced at queue build.
- **Test mode:** `--test` sends the first email to yourself only.
- **Recovery mode:** `--stamp-only` reconciles the tracker from the send log after
  a crash without sending anything.

## Setup

1. `npm install googleapis`
2. Create a Google Cloud OAuth client (Gmail send + Sheets scopes); put the client
   JSON and refresh tokens in `secrets/` (see filenames in the scripts).
3. `cp config.example.json config.json` and fill it in.
4. Build or write a queue (see `example-queue.json` for the shape).
5. `node send-wave.js --queue my-queue.json --test`, check your inbox, then run live.

## What's deliberately NOT here

Real queues, logs, suppression lists, tokens, and tracker IDs are gitignored.
The repo ships with example data only.
