/** One event as an iCalendar file (RFC 5545), for a person who takes it somewhere else. */
import type { Instant, TimeZone, When } from '../../shared/calendar.ts';
import type { EventRow } from '../data/events.ts';
import { as_start } from './series.ts';
import { in_zone, instant_text, known_zone } from './times.ts';

const text = (value: string): string =>
  value
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/[;,]/g, (sign) => `\\${sign}`);
/** A value in quotes cannot hold a quote, and no line can hold a control sign. */
const quoted = (value: string): string => `"${value.replace(/["\p{Cc}]/gu, "'")}"`;
const plain = (value: string): string => value.replace(/\p{Cc}/gu, '');
const utc = (at: Instant): string => at.replace(/[-:]/g, '');
const day_text = (day: string): string => day.replaceAll('-', '');
const local = (at: Instant, zone: TimeZone): string =>
  in_zone(at, zone).toPlainDateTime().toString({ smallestUnit: 'second' }).replace(/[-:]/g, '');

/** A line has at most 75 bytes, and a sign never breaks into two. */
function folded(line: string): string {
  const lines: string[] = [];
  let part = '';
  let bytes = 0;
  for (const sign of line) {
    const size = Buffer.byteLength(sign);
    if (bytes + size > 75) {
      lines.push(part);
      part = ' ';
      bytes = 1;
    }
    part += sign;
    bytes += size;
  }
  return [...lines, part].join('\r\n');
}
function time_line(name: string, at: Instant, zone: TimeZone | null): string {
  const known = known_zone(zone);
  return known && known !== 'UTC'
    ? `${name};TZID=${known}:${local(at, known)}`
    : `${name}:${utc(at)}`;
}
const when_lines = (when: When): string[] =>
  when.is === 'whole_days'
    ? [`DTSTART;VALUE=DATE:${day_text(when.first)}`, `DTEND;VALUE=DATE:${day_text(when.until)}`]
    : [
        time_line('DTSTART', when.start.at, when.start.time_zone),
        time_line('DTEND', when.end.at, when.end.time_zone),
      ];
/** As the DTSTART of the series, because readers compare the two. */
function original_start(name: string, day: string, series: When): string {
  return series.is === 'whole_days'
    ? `${name};VALUE=DATE:${day_text(day)}`
    : time_line(name, as_start(day), series.start.time_zone);
}
const ANSWERS = { yes: 'ACCEPTED', maybe: 'TENTATIVE', no: 'DECLINED', waiting: 'NEEDS-ACTION' };

function event_lines(row: EventRow, series: EventRow | null, now: Instant): string[] {
  const { fields, facts } = row;
  const { call, organizer } = { call: fields.call, organizer: facts.organizer };
  const person = (name: string | null) => (name ? `;CN=${quoted(name)}` : '');
  return [
    'BEGIN:VEVENT',
    `UID:${text(plain(row.shared_uid ?? `${row.event_id}@regular-staff`))}`,
    `DTSTAMP:${utc(now)}`,
    ...(series ? [original_start('RECURRENCE-ID', row.day, series.fields.when)] : []),
    ...when_lines(fields.when),
    ...(series ? [] : fields.rule.map(plain)),
    `SUMMARY:${text(fields.title)}`,
    ...(fields.place ? [`LOCATION:${text(fields.place)}`] : []),
    ...(fields.notes ? [`DESCRIPTION:${text(fields.notes)}`] : []),
    ...(call?.link ? [`URL:${plain(call.link)}`] : []),
    `TRANSP:${fields.busy ? 'OPAQUE' : 'TRANSPARENT'}`,
    ...(fields.visibility === 'default' ? [] : [`CLASS:${fields.visibility.toUpperCase()}`]),
    `STATUS:${facts.cancelled ? 'CANCELLED' : 'CONFIRMED'}`,
    ...(organizer?.contact_address
      ? [`ORGANIZER${person(organizer.name)}:mailto:${plain(organizer.contact_address)}`]
      : []),
    ...fields.guests
      .filter(({ contact_address }) => contact_address)
      .map(
        ({ contact_address, name, answer, optional, room }) =>
          `ATTENDEE${person(name)};CUTYPE=${room ? 'ROOM' : 'INDIVIDUAL'}` +
          `;ROLE=${optional ? 'OPT-PARTICIPANT' : 'REQ-PARTICIPANT'}` +
          `;PARTSTAT=${ANSWERS[answer]}:mailto:${plain(contact_address!)}`,
      ),
    'END:VEVENT',
  ];
}

// ---- Zones --------------------------------------------------------------------------------------

/** All changes of the clock around these years. A reader that knows the name uses its own list. */
function zone_lines(zone: TimeZone, from: Instant, until: Instant): string[] {
  const offset = (minutes: number): string => {
    const [sign, size] = [minutes < 0 ? '-' : '+', Math.abs(minutes)];
    const two = (value: number) => String(Math.trunc(value)).padStart(2, '0');
    return `${sign}${two(size / 60)}${two(size % 60)}`;
  };
  const minutes = (at: Temporal.ZonedDateTime) => Math.round(at.offsetNanoseconds / 6e10);
  const part = (at: Temporal.ZonedDateTime, before: number): string[] => {
    const kind = minutes(at) > before ? 'DAYLIGHT' : 'STANDARD';
    // The start stands in the clock from before the change.
    const start = at.toInstant().toZonedDateTimeISO('UTC').add({ minutes: before });
    return [
      `BEGIN:${kind}`,
      `DTSTART:${utc(instant_text(start)).slice(0, 15)}`,
      `TZOFFSETFROM:${offset(before)}`,
      `TZOFFSETTO:${offset(minutes(at))}`,
      `END:${kind}`,
    ];
  };
  const first = in_zone(from, zone).subtract({ years: 1 });
  const lines = part(first, minutes(first));
  let at = first.getTimeZoneTransition('next');
  for (
    let last = minutes(first);
    at && instant_text(at) < until;
    at = at.getTimeZoneTransition('next')
  ) {
    if (minutes(at) !== last) lines.push(...part(at, last));
    last = minutes(at);
  }
  return ['BEGIN:VTIMEZONE', `TZID:${zone}`, ...lines, 'END:VTIMEZONE'];
}

/** `days` are the days of a series that stand by themselves. */
export function ics_file(row: EventRow, days: readonly EventRow[], now: Instant): string {
  const changed = days.filter((day) => !day.deleted && !day.cut_off);
  const gone = days.filter((day) => day.deleted);
  const zones = new Set<TimeZone>();
  const starts: Instant[] = [];
  for (const { fields } of [row, ...changed])
    if (fields.when.is === 'times')
      for (const { at, time_zone } of [fields.when.start, fields.when.end]) {
        starts.push(at);
        const zone = known_zone(time_zone);
        if (zone && zone !== 'UTC') zones.add(zone);
      }
  starts.sort();
  // A series can go on for always, so the list ends ten years from now or after the last time.
  const until = [in_zone(now, 'UTC'), in_zone(starts.at(-1) ?? now, 'UTC')]
    .map((at) => instant_text(at.add({ years: 10 })))
    .sort()
    .at(-1)!;
  const body = event_lines(row, null, now);
  const out = gone.map((day) => original_start('EXDATE', day.day, row.fields.when));
  body.splice(-1, 0, ...out);
  return [
    ...['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Regular Staff//Calendar//EN'],
    'CALSCALE:GREGORIAN',
    ...[...zones].flatMap((zone) => zone_lines(zone, starts[0]!, until)),
    ...body,
    ...changed.flatMap((day) => event_lines(day, row, now)),
    'END:VCALENDAR',
  ]
    .map((line) => `${folded(line)}\r\n`)
    .join('');
}
