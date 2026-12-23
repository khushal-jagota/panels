import { describe, expect, it } from "vitest";
import { beginComposerSend, restoreRefusedComposerSend, type ComposerDraft } from "../src/components/conversation/composer/draftTransaction";

function draft(): ComposerDraft {
  return {
    text: "keep the draft", runSelection: {backendKey: "claude", model: "sample-medium", reasoningEffort: "high"}, compositionRevision: 4,
  };
}

describe("draft changes after a refused send", () => {
  it("leaves a newer draft and pending attachment intake untouched", () => {
    const attempt = beginComposerSend(draft(), null);
    const newer = {...attempt.draftAfterSend,text:"new words",compositionRevision:5};
    const result = restoreRefusedComposerSend(newer, attempt, 0);
    expect(result.restored).toBe(false);
    expect(result.draft).toBe(newer);
    const intake = restoreRefusedComposerSend(attempt.draftAfterSend, attempt, 1);
    expect(intake.restored).toBe(false);
    expect(intake.draft).toBe(attempt.draftAfterSend);
  });
});
