import { expect, test } from 'vitest';
import { comeback_line, crontab_with } from './service_manager_comeback.ts';

test('the comeback line leaves every other line of the crontab as it is', () => {
  const user = { username: 'ada', uid: 1000 };
  const unit = '/home/ada/.config/systemd/user/com.panels.home.machine.service';
  const second = '/home/ada/.config/systemd/user/50%.service';
  const own = '# my jobs\nMAILTO=""\n\n0 7 * * * date +\\%F';
  const line = comeback_line(unit, user);
  const both = crontab_with(crontab_with(own, unit, line), second, comeback_line(second, user));
  expect(both.startsWith(own + '\n' + line + '\n')).toBe(true);
  expect(both).not.toMatch(/[^\\]%/);
  expect(crontab_with(both, unit, line).split('\n').sort()).toEqual(both.split('\n').sort());
  expect(crontab_with(crontab_with(both, unit, null), second, null)).toBe(own + '\n');
});
