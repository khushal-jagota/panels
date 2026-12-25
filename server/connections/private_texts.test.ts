import { rmSync } from 'node:fs';
import { expect, test } from 'vitest';
import { fixture, fixture_path } from '../tests/ticket_fixture.ts';
import { PrivateTexts } from './private_texts.ts';
import { connection_paths } from './vault.ts';

// Risk: a secret of the home reaches the database in plain text, or a lost key stops the home.
test('a private text is sealed, opens again, and is missing after its key is lost', () => {
  const database = fixture();
  const path = fixture_path(database);
  const texts = new PrivateTexts(database, path, () => 1);
  expect(texts.open('chatgpt_sign_in')).toBeNull();
  texts.save('chatgpt_sign_in', 'first');
  texts.save('chatgpt_sign_in', 'invented secret');
  expect(new PrivateTexts(database, path, () => 2).open('chatgpt_sign_in')).toBe('invented secret');
  const rows = database.read((sql) => sql.all('SELECT * FROM connection_private_texts'));
  expect(rows).toHaveLength(1);
  expect(JSON.stringify(rows)).not.toContain('invented secret');

  rmSync(connection_paths(path).key);
  expect(texts.open('chatgpt_sign_in')).toBeNull();
  texts.save('chatgpt_sign_in', 'after the loss');
  expect(texts.open('chatgpt_sign_in')).toBe('after the loss');
  texts.remove('chatgpt_sign_in');
  expect(texts.open('chatgpt_sign_in')).toBeNull();
});
