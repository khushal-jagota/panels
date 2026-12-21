import assert from 'node:assert/strict';
import type { UpdateCardExperience } from '../../updates/view_contracts.d.ts';

// The redesign added the separate failure message for an unsuccessful restore.
// It also moved the restore message into the heading and made the whole sidebar card a button.
export function installed_update_labels(failed: UpdateCardExperience['copy']['failed']) {
  const redesigned = failed.not_restored !== undefined;
  assert.equal(failed.title, redesigned ? 'Not updated.' : "The update didn't install");
  return {
    // The installed release names the product in both its restore message and its update button.
    install: redesigned
      ? failed.restored.startsWith('Regular Staff')
        ? 'Update Regular Staff'
        : failed.restored.startsWith('Personnel')
          ? 'Update Personnel'
          : 'Update Panels'
      : 'Update',
    dialog: failed.title,
    heading: redesigned ? `${failed.title} ${failed.restored}` : failed.title,
  };
}
