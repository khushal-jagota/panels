import { expect, test } from 'vitest';
import type { ReadSql } from '../core/database/contracts.ts';
import { page_readings_snapshot } from '../managers/pages.ts';
import { server_zone } from '../pages/calendar.ts';
import { configure_manager_documents } from '../managers/document_dependencies.ts';

const plainPage: ReadSql = {
  get<Row>() {
    return { page: null, page_revision: 2 } as Row;
  },
  all<Row>() {
    return [] as Row[];
  },
};
test('plain page refresh uses the real calendar across DST and retains fixed test offsets', () => {
  const previous = process.env.TZ;
  process.env.TZ = 'Europe/Berlin';
  try {
    const now = new Date('2026-03-29T00:30:00+01:00');
    const real = page_readings_snapshot(plainPage, 'chief', now, undefined, {}).read();
    expect(real.status_date).toBe('2026-03-29');
    expect(real.next_refresh_at).toBe(Date.parse('2026-03-30T00:00:00+02:00') / 1000);
    const fixed = page_readings_snapshot(
      plainPage,
      'chief',
      now,
      '2026-03-29T00:30:00+01:00',
      {},
    ).read();
    expect(fixed.next_refresh_at).toBe(Date.parse('2026-03-30T00:00:00+01:00') / 1000);
    // A service has no TZ, and a Mac has no zone file with the name "localtime".
    delete process.env.TZ;
    expect(server_zone()).toBe(new Intl.DateTimeFormat().resolvedOptions().timeZone);
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

test('a page keeps its charts answer only while the revision holds', () => {
  let data = 1,
    computed = 0;
  configure_manager_documents({
    prepare_rich_document: (document) => document as never,
    validate_page_bindings: () => {},
    document_readings: () => ({ computed: ++computed }),
    document_readings_revision: () => String(data),
  });
  const chartPage: ReadSql = {
    get<Row>() {
      return { page: '{"blocks":[{"type":"chart","id":"c"}]}', page_revision: 3 } as Row;
    },
    all<Row>() {
      return [] as Row[];
    },
  };
  const server = {},
    now = new Date('2026-11-04T12:00:00Z'),
    read = (owner: object) => page_readings_snapshot(chartPage, 'chief', now, undefined, owner);
  expect(read(server).read()).toEqual({ computed: 1 });
  expect(read(server).read()).toEqual({ computed: 1 });
  data++;
  expect(read(server).revision).toBe('3:2');
  expect(read(server).read()).toEqual({ computed: 2 });
  expect(read({}).read()).toEqual({ computed: 3 });
});
