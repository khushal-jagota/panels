# Measuring how fast Regular Staff is

The scripts in `scripts/measure/` measure how fast Regular Staff is. They are not tests and they do not run in any test suite. A Ticket that changes speed runs them on a scratch server before and after the change, and compares.

## Set up once per machine

```bash
cd scripts/measure && npm ci          # Playwright 1.65.1, the version that tests/e2e pins
```

Browser scripts use Playwright's headless shell only. If a machine has another Playwright install, set `REGULAR_STAFF_PLAYWRIGHT=<folder of that playwright>` to use it. Node 26 runs everything (it runs `.ts` directly).

## Pick the server

| Setting | Meaning |
|---|---|
| `REGULAR_STAFF_URL` | Server to measure. Default: live. A scratch server is `http://127.0.0.1:<port>`. |
| `MEASURE_DIR` | Folder for inputs and results. Default: `$TMPDIR/regular-staff-measure`. |
| `REGULAR_STAFF_ALLOW_WRITES=1` | Lets the browser harness send writes. Refused unless the server is on 127.0.0.1. |

**The guard.** `lib.cjs` blocks every request that is not a GET and counts it (`blocked` in the output). Opening a conversation sends a "mark as read" write, so without the guard a run against live marks real messages as read. The guard is on unless the two settings above allow writes on a local server. All other scripts send GET only.

**A scratch server** serves a checkout's code on a copy of the live database, on VPS 1:

```bash
scripts/measure/scratch_server.sh start $TMPDIR/scratch 8811 [checkout]   # prints the PID. Startup takes about a minute.
REGULAR_STAFF_URL=http://127.0.0.1:8811 node scripts/measure/probe.cjs
scripts/measure/scratch_server.sh stop $TMPDIR/scratch                    # stops the recorded PID only
rm -rf $TMPDIR/scratch                                                    # delete the copy
```

`start` copies live read-only, removes credentials, tokens and delivery rows from the copy, runs the checkout's schema steps on it, and starts the server with none of your shell's variables. It needs `npm ci` in `<checkout>/server`. It refuses port 8767, a port in use, and a root that exists. The server log is `<root>/server.log`.

Never use port 8767 (live). A scratch server on a copy has the same data size as live, but not the same load, so compare before and after on the same server, not scratch against live.

## Which script measures what

| Script | What it measures | Run |
|---|---|---|
| `probe.cjs [count] [out]`, then `pstat.cjs out` | The server stops: `GET /api/meta` every 250 ms. p99 and count of waits over 1 s. | `node probe.cjs 480` |
| `blocktest.cjs <path> [reps]` | Whether one read blocks others: a tiny read sent while the target runs. | `node blocktest.cjs /api/managers/chief/page/readings 8` |
| `intrinsic.cjs` (needs `urls.cjs` first) | The time of each read alone, in order of server time. | `node urls.cjs && node intrinsic.cjs` |
| `s4.cjs <hash> <secs> <out>` | What an idle page reads again: counts each read, and the charts reads. | `node s4.cjs '#/chief' 45 out.json` |
| `s2.cjs <out> [loops] [trace]` (`MODE=nav\|quick\|conv`), then `agg.cjs out…` | Click to content: time of each click, requests, long tasks, the socket traffic. `tr.cjs` sums a trace. | `node s2.cjs nav.json 3`, `node agg.cjs nav.json` |
| `wsreplay.cjs` | Delivery time of snapshots on the live socket, back to back and after 3 s idle. Needs `capture.cjs` first. | `node capture.cjs && node wsreplay.cjs` |
| `bench.mjs` (`N`, `COUNT=1`), `bench2.mjs` | The chart computation alone, replayed from a saved answer: no server. `bench2` reuses the time zone formatter, to show what the helper costs. | `N=3 node bench.mjs` |
| `eq.mjs [checkout]` | The replay gives the same charts as live, character for character. Run it with the changed code. | `node eq.mjs ../..` |
| `journal.cjs`, `journal2.cjs [slow.log]` | The server's `slow_task` journal: charts reads and stalls per hour; other slow tasks apart from the charts read. VPS 1 only. | see below |

`bench.mjs` and `eq.mjs` import the chart code of the checkout that holds the scripts. Set `REGULAR_STAFF_CHECKOUT=<folder>` to replay another checkout, for example the commit before a fix.

Journal input, on VPS 1 (the Mac has no journal):

```bash
journalctl --user -u panels-live.service --since -24h --no-pager -o short-iso | grep slow_task > $MEASURE_DIR/slow.log
```

A `long_turn` line stands for one turn that held the main thread for 200 ms or more. `ms` is the whole turn, `named` is the time of each named work in it, and `not_named` is the rest. Time in which a request waits is in none of them.

`capture.cjs` saves `chiefpage.json`, `readings.json` and `wsframes.json` from the target. Run it again after a change to the charts answer. `urls.cjs` saves `urls.json`.

## Notes

- Run browser scripts from VPS 1 or from Mac 1 (over ssh, headless). The Mac round trip adds about 40 ms to every read. Compare runs from the same machine.
- Numbers depend on host load. Each script prints or saves the load average. Repeat a run that was taken under unusual load.
