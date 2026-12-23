# The conversation record

`ConversationStore` owns every event append. Each append writes its sequence, events, lifecycle facts and participants in one transaction. The caller publishes the rows to the live tail only after the method returns.

- Every synchronous method makes one transaction attempt. The core wraps writes in `settle_recording`, which holds the retry policy. Do not call a provider inside a retried operation.
- Before shutdown releases the database, the core awaits `finish_writes()`. A write that already started runs to completion. `shutdown_signal` cancels only new attempts and waits.
- A domain that already owns a transaction uses `append_in_transaction`. Participants cannot return promises or keep SQL access.
- With a deployment participant, `reconcile_deployment` imports captured evidence against the old epoch and then rotates the epoch once. The store must not rotate it again.
- Raw events are authoritative. The reader uses the saved layout facts only when their version and sequence match the conversation. A display change never changes `FACTS_VERSION`.
- `server/conversation/views/fixture_oracle.json` is a fixture that people keep by hand. Update it in the same change as any intended change to view output.
