# Recorded usage

This area reads the local transcripts of each agent and returns priced usage. Much of it is copied from T3 Code. See [the notice](../../../THIRD_PARTY_NOTICES.md).

Production reads the transcript sources that each driver names, through `driverTranscriptSources.ts`. Every joined machine runs the same service over its own homes. A `read_usage_summary` machine control asks a joined machine, which answers with its summary only. The machine advertises the operation in its lease, and older machine code is refused.

`recorded_windows.ts` holds the answer of each machine for a window, and `usageMerge.ts` merges them. `POST /recorded/open` and `POST /recorded/refresh` ask the machines. `GET /recorded` and its resource revision only read what is held. `GET /summary` is the home's own summary.
