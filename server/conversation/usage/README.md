# Recorded usage

This area reads the local transcripts of each agent and returns priced usage. Much of it is copied from T3 Code. See [the notice](../../../THIRD_PARTY_NOTICES.md).

The machine code reads the transcript sources that each driver names, for every login folder on the machine. The server scans nothing itself. A `read_usage_summary` machine control asks each machine, the home too, which answers with its summary only. Each machine gets new model prices when its saved ones are a day old. A first read of large transcripts takes minutes, so the home waits for as long as the machine is present. The scan runs in a worker thread, at low priority on Linux, and windows that scan together read each file once. The machine advertises the operation in its lease, and older machine code is refused.

`recorded_windows.ts` holds the answer of each machine for a window, and `usageMerge.ts` merges them. `POST /recorded/open` and `POST /recorded/refresh` ask the machines. `GET /recorded` and its resource revision only read what is held. `GET /summary` is the home's own summary.
