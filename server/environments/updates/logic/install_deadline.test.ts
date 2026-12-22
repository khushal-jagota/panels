import assert from 'node:assert/strict';
import { it } from 'vitest';
import { install_deadline_seconds } from './install_deadline.ts';

it('the install deadline counts the backup, the steps and a rollback restore', () => {
  const live = 2_700_000_000;
  assert.equal(
    install_deadline_seconds({ backup: false, steps: false, database_bytes: live }),
    900,
  );
  assert.equal(
    install_deadline_seconds({ backup: true, steps: false, database_bytes: live }),
    900 + 135,
  );
  assert.equal(
    install_deadline_seconds({ backup: true, steps: true, database_bytes: live }),
    900 + 135 + 900 + 135,
  );
  assert.equal(
    install_deadline_seconds({ backup: false, steps: true, database_bytes: 1_000 }),
    900 + 900 + 120,
  );
});
