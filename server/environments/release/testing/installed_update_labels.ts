import assert from 'node:assert/strict';
import type { UpdateCardExperience } from '../../updates/view_contracts.d.ts';

// The redesign added the separate failure message for an unsuccessful restore.
// It also moved the restore message into the heading and made the whole sidebar card a button.
export function installed_update_labels(copy: UpdateCardExperience['copy']) {
  const { failed } = copy;
  const redesigned = failed.not_restored !== undefined;
  assert.equal(failed.title, redesigned ? 'Not updated.' : "The update didn't install");
  return {
    // The redesigned sidebar uses the same update label as the phone on that release.
    install: redesigned ? copy.phone.update : 'Update',
    dialog: failed.title,
    heading: redesigned ? `${failed.title} ${failed.restored}` : failed.title,
  };
}
