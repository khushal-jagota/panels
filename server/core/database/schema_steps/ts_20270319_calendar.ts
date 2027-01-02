import type { SchemaStepBody } from './contracts.ts';

/** All tables of the calendar. `docs/calendar.md` says what each one holds. */
export const calendar_step: SchemaStepBody = {
  revision: 'ts_20270319_calendar',
  apply(tx) {
    tx.run(`CREATE TABLE calendar_people (
      person_id TEXT PRIMARY KEY, opened_at INTEGER, choices TEXT NOT NULL DEFAULT '{}'
    )`);
    // A row is here while the account is on. Without it the home holds no copy of the account.
    tx.run(`CREATE TABLE calendar_accounts (
      account_id TEXT PRIMARY KEY, person_id TEXT NOT NULL, service TEXT NOT NULL,
      outside_person TEXT NOT NULL, turned_on TEXT NOT NULL, calendars_read INTEGER NOT NULL DEFAULT 0,
      import_act TEXT, import_number INTEGER NOT NULL DEFAULT 0, not_reached_since TEXT
    )`);
    // The readings follow all dates, or only those from `read_from` until `read_until`. The dates
    // in `read_once` were read for somebody who looked there.
    tx.run(`CREATE TABLE calendar_calendars (
      calendar_id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES calendar_accounts(account_id) ON DELETE CASCADE,
      outside_id TEXT NOT NULL, position INTEGER NOT NULL, fields TEXT NOT NULL,
      usual_colour TEXT NOT NULL, mark TEXT, complete INTEGER NOT NULL DEFAULT 0,
      read_from TEXT, read_until TEXT, read_once TEXT NOT NULL DEFAULT '[]', not_synced_since TEXT, not_synced_why TEXT,
      compared_at INTEGER, UNIQUE (account_id, outside_id)
    )`);
    tx.run(`CREATE TABLE calendar_choices (
      person_id TEXT NOT NULL, calendar_id TEXT NOT NULL, colour TEXT, shown INTEGER,
      counts_as_my_time INTEGER, PRIMARY KEY (person_id, calendar_id)
    ) WITHOUT ROWID`);
    tx.run(`CREATE TABLE calendar_account_choices (
      person_id TEXT NOT NULL, account_id TEXT NOT NULL, colour TEXT,
      PRIMARY KEY (person_id, account_id)
    ) WITHOUT ROWID`);
    // The outside id is a hash. These rows stay when the copy goes, so that old links work again.
    tx.run(`CREATE TABLE calendar_outside_ids (
      outside TEXT PRIMARY KEY, id TEXT NOT NULL
    ) WITHOUT ROWID`);
    // What the home shows. `day` is empty for the event itself, and else names one day of a series.
    tx.run(`CREATE TABLE calendar_events (
      event_id TEXT NOT NULL, day TEXT NOT NULL,
      account_id TEXT NOT NULL REFERENCES calendar_accounts(account_id) ON DELETE CASCADE,
      calendar_ids TEXT NOT NULL, shared_uid TEXT, day_alone TEXT,
      repeats INTEGER NOT NULL, from_at TEXT NOT NULL, until_at TEXT NOT NULL,
      deleted INTEGER NOT NULL DEFAULT 0, cut_off INTEGER NOT NULL DEFAULT 0,
      cancelled INTEGER NOT NULL DEFAULT 0, colour_here TEXT, state TEXT NOT NULL DEFAULT 'saved', state_why TEXT, refused_change TEXT,
      declines_act TEXT, declines_number INTEGER,
      their_days TEXT, organizer TEXT, facts TEXT NOT NULL, fields TEXT NOT NULL,
      PRIMARY KEY (event_id, day)
    )`);
    tx.run('CREATE INDEX calendar_events_time ON calendar_events(until_at, from_at)');
    tx.run(
      'CREATE INDEX calendar_events_uid ON calendar_events(shared_uid) WHERE shared_uid IS NOT NULL',
    );
    tx.run('CREATE INDEX calendar_events_account ON calendar_events(account_id)');
    tx.run(
      'CREATE INDEX calendar_events_organizer ON calendar_events(organizer) WHERE organizer IS NOT NULL',
    );
    // What the service has. An event that differs from it waits to go out.
    tx.run(`CREATE TABLE calendar_copies (
      calendar_id TEXT NOT NULL REFERENCES calendar_calendars(calendar_id) ON DELETE CASCADE,
      outside_event_id TEXT NOT NULL, day TEXT NOT NULL, event_id TEXT NOT NULL,
      deleted INTEGER NOT NULL DEFAULT 0, version TEXT, facts TEXT, fields TEXT, raw TEXT,
      PRIMARY KEY (calendar_id, outside_event_id, day)
    )`);
    tx.run('CREATE INDEX calendar_copies_event ON calendar_copies(event_id, day)');
    tx.run(`CREATE TABLE calendar_left_out (
      calendar_id TEXT NOT NULL REFERENCES calendar_calendars(calendar_id) ON DELETE CASCADE,
      outside_event_id TEXT NOT NULL, day TEXT NOT NULL, why TEXT NOT NULL, found_at TEXT NOT NULL,
      PRIMARY KEY (calendar_id, outside_event_id, day)
    ) WITHOUT ROWID`);
    // Each person once for each event. The organizer stands here also if they do not take part.
    tx.run(`CREATE TABLE calendar_guests (
      address TEXT NOT NULL, event_id TEXT NOT NULL, day TEXT NOT NULL, name TEXT,
      shown_address TEXT NOT NULL, is_guest INTEGER NOT NULL,
      PRIMARY KEY (address, event_id, day),
      FOREIGN KEY (event_id, day) REFERENCES calendar_events(event_id, day) ON DELETE CASCADE
    ) WITHOUT ROWID`);
    tx.run('CREATE INDEX calendar_guests_event ON calendar_guests(event_id, day)');
    // The invitations that the home declined during an out of office, each one once.
    tx.run(`CREATE TABLE calendar_declined (
      away_event_id TEXT NOT NULL, away_day TEXT NOT NULL,
      invitation_event_id TEXT NOT NULL, invitation_day TEXT NOT NULL,
      act_id TEXT NOT NULL, change_number INTEGER NOT NULL,
      state TEXT NOT NULL, state_why TEXT, declined_at TEXT NOT NULL,
      PRIMARY KEY (away_event_id, away_day, invitation_event_id, invitation_day)
    ) WITHOUT ROWID`);
    // It grows with each change of the calendar, so a screen knows when to read again.
    tx.run(
      'CREATE TABLE calendar_revision (singleton INTEGER PRIMARY KEY, number INTEGER NOT NULL)',
    );
  },
};
