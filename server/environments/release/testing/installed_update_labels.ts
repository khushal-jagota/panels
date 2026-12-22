import assert from 'node:assert/strict';
import type { UpdateCardExperience } from '../../updates/view_contracts.d.ts';

export function installed_update_labels(copy: UpdateCardExperience['copy']) {
  const { failed } = copy;
  const redesigned = failed.not_restored !== undefined;
  assert.equal(failed.title, redesigned ? 'Not updated.' : "The update didn't install");
  return {
    install: redesigned ? copy.phone.update : 'Update',
    dialog: failed.title,
    heading: redesigned ? `${failed.title} ${failed.restored}` : failed.title,
  };
}
