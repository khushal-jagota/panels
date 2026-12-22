import type { DriverExpectations } from './scenarios.ts';
import { replay_driver_tests } from './rules.ts';

const STARTED = ['VendorSessionCursorRebound', 'ComposerCatalogReported'];
const ANSWERED = [...STARTED, 'AgentMessageDelta', 'AgentMessageCompleted', 'TokenUsageReported'];

const CODEX: DriverExpectations = {
  two_turns: {
    turn_endings: ['completed', 'completed'],
    child_dispositions: ['reusable', 'reusable'],
    event_classes: [...ANSWERED, 'TurnEnded'],
  },
  tool_call: {
    turn_endings: ['completed'],
    child_dispositions: ['reusable'],
    tool_kinds: ['execute'],
    event_classes: [
      ...ANSWERED,
      'ModelThinkingHappened',
      'ToolCallStarted',
      'PermissionAskRaised',
      'ToolCallFinished',
      'TurnEnded',
    ],
  },
  interrupt: {
    turn_endings: ['interrupted'],
    child_dispositions: ['reusable'],
    event_classes: [...STARTED, 'TurnEnded'],
  },
  steer: {
    turn_endings: ['completed'],
    child_dispositions: ['reusable'],
    event_classes: [...ANSWERED, 'TurnEnded'],
  },
  failed_turn_child_alive: {
    turn_endings: ['failed', 'completed'],
    child_dispositions: ['reusable', 'reusable'],
    event_classes: [...ANSWERED, 'TurnEnded'],
  },
  child_crash_mid_turn: {
    turn_endings: ['failed'],
    child_dispositions: ['broken'],
    event_classes: [
      ...STARTED,
      'AgentMessageDelta',
      'BackendStreamEnded',
      'AgentMessageCompleted',
      'TurnEnded',
    ],
  },
};
replay_driver_tests('codex', CODEX);
