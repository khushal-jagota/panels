import type { SchemaStepBody } from './contracts.ts';

/** A search for the prompt or the cancel of a turn read every command of its conversation. */
export const prompt_and_cancel_index_step: SchemaStepBody = {
  revision: 'ts_20270223_prompt_and_cancel_index',
  apply(tx) {
    tx.run(
      "CREATE INDEX executor_commands_prompts_and_cancels ON executor_commands(operation,conversation_id,turn_number) WHERE operation IN ('write_prompt','cancel_running_turn')",
    );
  },
};
