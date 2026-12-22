# SR Emergency Lighting Checks

Mobile app for recording monthly emergency lighting function tests and the annual
3-hour duration test, to BS 5266-1.

Built for **SR Electrical & Security** (Stewart Rawson Electrical Ltd).

## Signing in

Use the same name and password as the SR Holiday Tracker. Signing in is what
connects you to the office — a check done on site shows up on the office
computer within seconds, and vice versa.

It still works with no signal: everything saves on the phone and goes up once
you're back in coverage. The chip in the top bar shows **Synced** or **Offline**.

## Use it on a phone

Open:

**https://stewraw25.github.io/sr-emergency-lighting/**

Then **Share → Add to Home Screen**. It runs full screen. Checks are saved on the phone and
sync when you have signal.

The round (sites, isolation notes, outstanding faults) is pre-loaded. First open
shows all 10 Wingetts sites ready to check (once you have signed in, the shared record replaces this
starter data).

## What it does

- Defaults every site to "all working" — you only record exceptions
- Shows isolation and access notes for each site
- Carries unresolved faults forward month to month until they're cleared
- Photos from the phone camera against any fault
- On-screen signature, then a branded PDF ready to email the managing agent
- Back up and restore your data as a file

## Where your data lives

Sign in with your name and password (the same login as the SR Holiday Tracker). Your checks are saved on
the phone first, so the app keeps working with no signal, and are then synced to the SR Firebase database
(`sr-lighting/v1`, the same project as the holiday tracker) so the office and every engineer see the same
round. Only signed-in staff can read or write it. Back up regularly from **Menu → Back up data**.

## Sync safety

See [SYNC-HEALTH-NOTE.md](SYNC-HEALTH-NOTE.md) for how concurrent edits are merged and how conflict copies are kept.
