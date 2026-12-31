/** Checks of what a proposal shows. `proposal_parts.test.ts` runs them. */
import { film_key, film_name, film_marker } from '../files/film_copies.ts';
import { Readable } from 'node:stream';
import { expect } from 'vitest';
import { createApp } from '../app.ts';
import { loadConfig } from '../core/config.ts';
import { AttachmentUploadService } from '../conversation/attachment_uploads/service.ts';
import { OWNER } from '../core/contracts.ts';
import { replace_references } from '../files/cli/links.ts';
import { routes as file_routes } from '../files/routes.ts';
import { links_as_pages, pages_as_links } from '../ios_compatibility/shown_pages.ts';
import { routes as ticket_routes } from '../tickets/routes.ts';
import { apply } from '../tickets/core/apply.ts';
import { map_content, page_name } from '../tickets/logic/proposal_parts/content.ts';
import { sent_files, stored_proposal_files } from '../tickets/proposal_files.ts';
import { ticket_detail } from '../tickets/views.ts';
import { workspace_ticket } from '../tickets/workspace/views.ts';
import { create, fixture, fixture_path, now, read, worker } from './ticket_fixture.ts';

// Risk: ordinary text becomes a live page, HTML of a Worker shows as raw text, or a picture, film or
// page inside a sentence or a list has no copy and shows as a broken picture.
export function html_is_found_and_sentences_code_and_markdown_stay_text() {
  const found = (text: string) => {
    const pages: string[] = [];
    const rest = map_content(text, {
      html: (html) => (pages.push(html), '@'),
      file: (reference) => `#${reference}`,
    });
    return [rest, ...pages];
  };
  const styled =
    '<style>a > b { color: red }\n\np {}</style>\n\n<button title="a > b">Send</button>';
  expect(found(`Try it:\n${styled}\nWhich one?`)).toEqual(['Try it:\n@\nWhich one?', styled]);
  const page =
    "<!doctype html>\n<html><body><p>One<p>Two\n\n<script>if (a<b) x('</div>')</script>\n</html>";
  expect(found(`${page}\n\nText.`)).toEqual(['@\n\nText.', page]);
  expect(found('<div>\n<div>\n\nin\n</div>\n</div>\n\n# Out')[0]).toBe('@\n\n# Out');
  for (const text of [
    '<source> is copied to the folder.',
    '<input> needs a label.',
    '<b>Note:</b> see [plan](artifacts/p.md)',
    '<select> is broken on Safari.\n\nText.\n\nClose it with `</select>`.',
    '<details>\n<summary>More</summary>\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n</details>',
    '<details>\n<summary>More</summary>\n\n```panels-chart\n{"kind":"bar"}\n```\n\n</details>',
    'Use `<div>` here.\n\n```html\n<div>no</div>\n![x](artifacts/a.html)\n```\n',
    '1. ~~~\n   <p>no</p>\n   ~~~\n    <p>indented code</p>',
    '<ticket-id> is the Ticket.\n<https://a.example>\n<div> never closes.',
    '<!-- a note -->\n<br>\nText <b>in a line</b>.',
    'Write `![x](artifacts/a.png)` or \\![x](artifacts/a.png).',
  ])
    expect(found(text)).toEqual([text]);
  // The picture is copied, and HTML after it still shows.
  expect(
    found('<details>\n\n![P](artifacts/p.png)\n\n</details>\n\n<button>Send</button>'),
  ).toEqual(['<details>\n\n![P](#artifacts/p.png)\n\n</details>\n\n@', '<button>Send</button>']);
  // A script or a style says that its neighbors are HTML, whatever they look like.
  const coded = '<div>\n- a [b](c)\n</div>\n<script>const a = "`<b>`"</script>';
  expect(found(`${coded}\n\nText.`)).toEqual(['@\n\nText.', coded]);
  expect(found('![A \\[1\\]](<artifacts/a b.html>)\n[link](artifacts/a.html)')[0]).toBe(
    '![A \\[1\\]](<#artifacts/a b.html>)\n[link](artifacts/a.html)',
  );
  expect(
    found(
      'See ![P](a.html), ![F](f.mp4).\n\n- One\n  - ![P](a.png)\n\n| ![T](t.png) | b |\n|---|---|',
    )[0],
  ).toBe(
    'See ![P](#a.html), ![F](#f.mp4).\n\n- One\n  - ![P](#a.png)\n\n| ![T](#t.png) | b |\n|---|---|',
  );
  // A reference that stands in a definition moves into its line, so every reader finds it there.
  expect(found("![P](a(1).png 't') ![Q][r], ![r]\n\n[r]: q.png")[0]).toBe(
    "![P](<#a(1).png> 't') ![Q](#q.png), ![r](#q.png)\n\n[r]: q.png",
  );
  expect(page_name('<title>Rates &amp; [fees]\n</title>')).toBe('Rates \\& \\[fees\\]');
}

// Risk: a text that a Worker can file by accident blocks the server for a minute. A scan that starts
// again at each line took 82 seconds for 400 KB of list items.
export function a_long_text_is_read_in_one_pass() {
  for (const piece of [
    '<li>Item\n',
    '<div>\n',
    '<b ',
    '<!-- x\n',
    '<style> ',
    '<br>\n',
    '<b a="\n',
    '` `` ',
    `<div class="a' title='b\n`,
    "<p '='",
    '![',
    '![a](',
    '![a [',
    '![a][b]\n',
    '`\nx ',
    '- a\n\n      b\n',
  ]) {
    const text = piece.repeat(400_000 / piece.length);
    const start = performance.now();
    const same = map_content(text, { html: String, file: () => null });
    expect(same === text, piece).toBe(true);
    expect(performance.now() - start, piece).toBeLessThan(2_000);
  }
}

// Risk: the User reads another version than the Worker proposed, a page runs with the login of the
// User, or the iPhone app shows a dead name. Gap: the parts test files no pages between words. The
// real upload service, writer and file route run here.
export async function one_text_keeps_its_own_sealed_copies_and_the_iphone_gets_a_link() {
  const database = fixture();
  const db_path = fixture_path(database);
  const uploads = new AttachmentUploadService(database, db_path, { now: () => now });
  const { id } = create(database);
  const upload = async (filename: string, content: string) => {
    const bytes = Buffer.from(content);
    const { upload_id } = uploads.reserve(worker(id), {
      destination: { kind: 'ticket', id, expected_conversation_id: null },
      filename,
      byte_count: bytes.length,
    });
    await uploads.transfer(upload_id, Readable.from([bytes]));
    return upload_id;
  };
  const file = (body: string, files: Record<string, string | null> = {}) => {
    database.write((tx) =>
      apply(tx, 'propose', id, {
        body,
        principal: worker(id),
        now,
        files: sent_files(tx, () => uploads, id, files),
      }),
    );
    return read(database, id).pending_proposal!.body;
  };
  const unsent = () =>
    database.read((sql) =>
      sql.all("SELECT 1 FROM conversation_video_uploads WHERE state IN ('reserved','ready')"),
    );
  const kept = () => [...database.read(stored_proposal_files)];

  // More than the 1 MB that a machine carries in one command, and that a part could have.
  const largeText = `<title>Large</title><p title="a&quot;b">${'x'.repeat(1_500_000)}</p>`;
  const movie = film_name('clip.mp4');
  const large = largeText + '<video src="' + film_marker(movie) + '"></video>';
  const first = file(
    '<p>Hi</p>\n\n![Large](artifacts/large.html)\n[open](artifacts/large.html)\n- See ![Shot](artifacts/a.png).',
    {
      'artifacts/large.html': await upload('large.html', large),
      [film_key('artifacts/large.html') + movie]: await upload('clip.mp4', '0123456789'),
      'artifacts/a.png': await upload('a.png', 'png'),
    },
  );
  // The space for unsent attachments is free again.
  expect(unsent()).toHaveLength(0);
  const [written, from_file] = [...first.matchAll(/!\[(?:Large)?\]\((.*?\.html)\)/g)].map(
    (m) => m[1]!,
  );
  const shot = /!\[Shot\]\((.*?)\)/.exec(first)![1]!;
  expect(shot).toMatch(/\/filed\/f_\w+\/a\.png$/);
  expect(first).toBe(
    `![](${written})\n\n![Large](${from_file})\n[open](/files/tickets/${id}/artifacts/large.html)\n- See ![Shot](${shot}).`,
  );
  // Only a new command says that a file is missing. An older one sends fewer files than the text names.
  const words = 'See ![Gone](artifacts/gone.png) here.';
  expect(() => file(words, { 'artifacts/gone.png': null })).toThrow('gone.png was not found');
  type Read = { pending_proposal: { pages: unknown } };
  const detail = database.read((sql) => ticket_detail(sql, id, now, OWNER)) as Read;
  // The Ticket page and Review of the apps read this one.
  const page = database.read((sql) => workspace_ticket(sql, id, OWNER)) as unknown as Read;
  expect(page.pending_proposal.pages).toEqual(detail.pending_proposal.pages);
  expect(detail.pending_proposal.pages).toEqual([
    { address: written, byte_count: 9 },
    { address: from_file, byte_count: large.length },
  ]);

  const app = await createApp(
    loadConfig(undefined, { REGULAR_STAFF_TEST_MODE: '1', REGULAR_STAFF_DB_PATH: db_path }),
    {
      database,
      areas: [
        { prefix: '', routes: file_routes },
        { prefix: '/api', routes: ticket_routes },
      ],
    },
  );
  for (const address of [written!, from_file!]) {
    const page = await app.inject(address);
    expect(page.headers['content-security-policy']).toBe('sandbox allow-scripts allow-forms');
    expect(page.body).toMatch(
      /<iframe sandbox="allow-scripts allow-forms" srcdoc="[^"]*"><\/iframe>$/,
    );
  }
  const part = (await app.inject(`${from_file}?panels_file_part=0`)).json();
  // The old reader still gets the same bytes across a part boundary. A new reader can seek.
  const legacy = large.replace(film_marker(movie), 'data:video/mp4;base64,MDEyMzQ1Njc4OQ==');
  const saved = await app.inject({ url: from_file!, headers: { 'x-panels-offline': '1' } });
  expect(saved.headers['x-panels-offline']).toBe('complete');
  expect(saved.body.trim()).toBe(legacy);
  expect(part.size).toBe(legacy.length);
  const last = (
    await app.inject(from_file + '?regular_staff_file_part=' + (legacy.length - 20))
  ).json();
  expect(Buffer.from(last.base64, 'base64').toString()).toBe(legacy.slice(-20));
  const compact = (await app.inject(from_file + '?page_films=1&panels_file_part=0')).json();
  expect(compact.size).toBe(large.length);
  const film = new URL(compact.films.urls[film_marker(movie)]).pathname;
  const slice = await app.inject({ url: film, headers: { range: 'bytes=4-6' } });
  expect(slice.statusCode).toBe(206);
  expect(slice.body).toBe('456');
  for (const suffix of ['?extra', '/next'])
    expect((await app.inject(film + suffix)).statusCode).toBe(404);
  expect((await app.inject({ url: film, headers: { 'x-plan-actor': 'unknown' } })).statusCode).toBe(
    404,
  );
  const written_part = (await app.inject(`${written}?panels_file_part=3`)).json();
  expect(Buffer.from(written_part.base64, 'base64').toString()).toBe('Hi</p>');
  expect(written_part).toMatchObject({ size: 9, version: written!.split('/')[5] });
  const phone = await app.inject({
    url: `/api/tickets?id=${id}&detail=full`,
    headers: { 'x-panels-client': '{"kind":"ios","device_id":"p","version":"1","build":99999}' },
  });
  expect(phone.json().pending_proposal.body).toContain(
    `[HTML](${written}?shown=unnamed)\n\n[Large](${from_file}?shown=named)`,
  );
  await app.close();

  // A page that the next text names again stays. One that it leaves out goes.
  expect(file(`Better.\n\n![Large](${from_file})`)).toContain(from_file);
  expect(kept()).toHaveLength(1);
  const older = file(`![P](artifacts/p.png)\n\n${words}`, {
    'artifacts/p.png': await upload('p.png', 'png'),
  });
  expect(older).toContain('/p.png)');
  expect(older).toContain(`See ![Gone](/files/tickets/${id}/artifacts/gone.png) here.`);
  expect(kept()).toHaveLength(1);
  // Words alone need nothing beside the Ticket.
  file('Only words.');
  expect(kept()).toHaveLength(0);
  expect(database.read((sql) => sql.all('SELECT 1 FROM ticket_filed_texts'))).toHaveLength(0);

  const ios = { kind: 'ios', build: 1 } as never;
  const seen = (text: string) =>
    JSON.parse(pages_as_links(ios, JSON.stringify({ body: text }))).body as string;
  expect(seen(`"![A \\[1\\]](${from_file})`)).toBe(`"[A \\[1\\]](${from_file}?shown=named)`);
  for (const text of [
    first,
    `![HTML](${written})\n[HTML](${written})\n![](${written})`,
    `See ![A \\[1\\]](${written}) and [this](${written}), "![B](${from_file})".`,
  ])
    expect(links_as_pages(ios, seen(text))).toBe(text);
  expect(pages_as_links(null, first)).toBe(first);
}

// Risk: a packed page loses text or its files. Gap: `staff file get` only lists the links.
export async function the_files_that_a_page_names_go_into_the_page() {
  const html =
    '<img src=a.png alt="a.png"><img srcset="a.png 1x, b.png?v=1&amp;w=2 2x"><style>p{background:url( "a.png" )}</style>' +
    '<p style="background:url(a.png)">a.png</p><video src="a.png#t=1"></video><a href="a.png">x</a><img src="https://x.example/a.png"><img src="/files/tickets/t_other234/artifacts/c.png">';
  const refused: string[] = [];
  const packed = await replace_references(
    '/files/tickets/t_abcd2345/artifacts/p.html',
    html,
    async (address) => (address.endsWith('a.png') ? 'data:A' : null),
    (link) => refused.push(link),
  );
  expect(packed).toBe(
    '<img src=data:A alt="a.png"><img srcset="data:A 1x, b.png?v=1&amp;w=2 2x"><style>p{background:url( "data:A" )}</style>' +
      '<p style="background:url(data:A)">a.png</p><video src="data:A#t=1"></video><a href="a.png">x</a><img src="https://x.example/a.png"><img src="/files/tickets/t_other234/artifacts/c.png">',
  );
  // The command names it, because the page shows without it.
  expect(refused).toEqual(['/files/tickets/t_other234/artifacts/c.png']);
}
