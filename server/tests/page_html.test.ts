import { Readable } from 'node:stream';
import { expect, test } from 'vitest';
import { createApp } from '../app.ts';
import { loadConfig } from '../core/config.ts';
import { CHIEF } from '../core/contracts.ts';
import { AttachmentUploadService } from '../conversation/attachment_uploads/service.ts';
import { routes as file_routes } from '../files/routes.ts';
import { FILE_PART_QUERY } from '../files/contracts.ts';
import { routes as manager_routes } from '../managers/routes.ts';
import { ManagerDocumentResources } from '../managers/resource_versions.ts';
import { createRoutes as resource_routes } from '../resource_versions/routes.ts';
import { JsonNumber } from '../core/http/numeric_json.ts';
import { document_edit } from '../pages/logic/revisions.ts';
import { fixture, fixture_path } from './ticket_fixture.ts';

// A stale save is refused, whatever number names its revision.
function page_revisions_are_exact_integers() {
  for (const expected_revision of [null, true, '1', -1, new JsonNumber('1.0')])
    expect(() => document_edit({ expected_revision }, 1)).toThrow('nonnegative integer');
  const revision = new JsonNumber('900719925474099312345');
  expect(() => document_edit({ expected_revision: revision }, 1)).toThrowError(
    expect.objectContaining({
      statusCode: 409,
      detail: { expected_revision: revision, current_revision: 1 },
    }),
  );
}

// Risk: one tick in an older iPhone app replaces the HTML on a page for everybody, because the app
// sends the whole page back. The page can also lose its copy, or keep one that nothing shows.
test('a page save checks its revision and keeps its sealed HTML, also after a tick in an older iPhone app', async () => {
  page_revisions_are_exact_integers();
  const database = fixture();
  const db_path = fixture_path(database);
  const uploads = new AttachmentUploadService(database, db_path);
  const upload = async (html: string) => {
    const bytes = Buffer.from(html);
    const { upload_id } = uploads.reserve(CHIEF, {
      destination: { kind: 'chief', id: 'chief', expected_conversation_id: null },
      filename: 'ideas.html',
      byte_count: bytes.length,
    });
    await uploads.transfer(upload_id, Readable.from([bytes]));
    return upload_id;
  };
  const config = loadConfig(undefined, { PLAN_DB_PATH: db_path, PLAN_TEST_MODE: '1' });
  const app = await createApp(config, {
    database,
    areas: [
      { prefix: '/api', routes: manager_routes },
      { prefix: '/api', routes: resource_routes([new ManagerDocumentResources()]) },
      { prefix: '', routes: file_routes },
    ],
  });
  const url = '/api/managers/chief/page';
  const iphone = {
    'x-panels-client': JSON.stringify({ kind: 'ios', device_id: 'fern', version: '1', build: 99 }),
  };
  const save = (payload: object, headers = {}) =>
    app.inject({ method: 'PATCH', url, headers, payload });
  const page = (file: string, state = 'open') => ({
    kind: 'headroom.page',
    version: 1,
    title: 'Ferns',
    summary: '',
    blocks: [
      {
        type: 'section',
        id: 'top',
        title: 'Top',
        blocks: [{ type: 'html', id: 'ideas', title: 'My [ideas]', file }],
      },
      { type: 'html', id: 'bare', file },
      { type: 'checklist', id: 'calls', items: [{ id: 'a', label: 'Water them', state }] },
    ],
  });
  const kept = () =>
    database.read((sql) => sql.all<{ html: string }>('SELECT html FROM manager_page_html'));
  try {
    const html = '<!doctype html><p>Fern ☘</p>';
    const local = 'artifacts/my ideas.html';
    expect((await save({ page: page(local) })).json()).toMatchObject({
      error: { code: 'validation' },
    });
    const first = await save({ page: page(local), files: { [local]: await upload(html) } });
    const address = first.json().page.blocks[1].file as string;
    expect(address).toMatch(/^\/files\/chief\/filed\/[0-9a-f]{64}\/my%20ideas\.html$/);
    expect(first.json().page).toEqual(page(address));

    const alone = await app.inject({ url: address });
    expect(alone.headers['content-security-policy']).toBe('sandbox allow-scripts allow-forms');
    const part = (await app.inject({ url: `${address}?${FILE_PART_QUERY}=0` })).json();
    expect(Buffer.from(part.base64, 'base64').toString()).toBe(html);

    // The app shows links, ticks one item and sends everything back.
    const seen = (await app.inject({ url, headers: iphone })).json();
    expect(seen.page.blocks[0].blocks[0]).toEqual({
      type: 'text',
      id: 'ideas',
      text: `[My \\[ideas\\]](${address}?shown=named)`,
    });
    expect(seen.page.blocks[1].text).toBe(`[HTML](${address}?shown=unnamed)`);
    // The app reads the page of The Boss through its revision.
    const body = { url: `/api/resource-body?key=${url}`, headers: iphone };
    expect((await app.inject(body)).json().body).toEqual(seen);
    seen.page.blocks[2].items[0].state = 'done';
    const ticked = await save({ page: seen.page, expected_revision: seen.page_revision }, iphone);
    expect(ticked.json().page).toEqual(seen.page);
    expect((await app.inject({ url })).json().page).toEqual(page(address, 'done'));
    expect(kept()).toEqual([{ html }]);

    await save({ page: page(local), files: { [local]: await upload('<p>New</p>') } });
    expect(kept()).toEqual([{ html: '<p>New</p>' }]);
    expect((await app.inject({ url: address })).statusCode).toBe(404);
    await save({ page: null });
    expect(kept()).toEqual([]);
  } finally {
    await app.close();
  }
});
