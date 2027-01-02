import type { SchemaStepBody } from './contracts.ts';

/** Pages, labels, and the facts of a page. Only `server/notebook/` reads the tables. */
export const notebook_pages_step: SchemaStepBody = {
  revision: 'ts_20270320_notebook_pages',
  apply(tx) {
    tx.run(`CREATE TABLE notebook_pages (
      page_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      label_id TEXT,
      parent_id TEXT REFERENCES notebook_pages(page_id),
      place TEXT NOT NULL,
      made_at INTEGER NOT NULL
    ) WITHOUT ROWID`);
    tx.run('CREATE INDEX idx_notebook_pages_parent ON notebook_pages(parent_id,place)');
    tx.run('CREATE INDEX idx_notebook_pages_label ON notebook_pages(parent_id,label_id)');
    tx.run(`CREATE TABLE notebook_labels (
      number INTEGER PRIMARY KEY,
      label_id TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      icon TEXT NOT NULL,
      facts TEXT NOT NULL,
      deleted INTEGER NOT NULL DEFAULT 0 CHECK(deleted IN (0,1))
    )`);
    tx.run(`CREATE TABLE notebook_fields (
      number INTEGER PRIMARY KEY,
      field_id TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      list_id TEXT,
      deleted INTEGER NOT NULL DEFAULT 0 CHECK(deleted IN (0,1))
    )`);
    tx.run(`CREATE TABLE notebook_choices (
      choice_id TEXT PRIMARY KEY,
      field_id TEXT NOT NULL REFERENCES notebook_fields(field_id),
      name TEXT NOT NULL,
      colour TEXT NOT NULL,
      ends_here INTEGER NOT NULL CHECK(ends_here IN (0,1)),
      place TEXT NOT NULL,
      made_from TEXT,
      deleted INTEGER NOT NULL DEFAULT 0 CHECK(deleted IN (0,1))
    ) WITHOUT ROWID`);
    tx.run('CREATE INDEX idx_notebook_choices_field ON notebook_choices(field_id,place)');
    tx.run(`CREATE TABLE notebook_values (
      page_id TEXT NOT NULL REFERENCES notebook_pages(page_id),
      field_id TEXT NOT NULL REFERENCES notebook_fields(field_id),
      form TEXT NOT NULL CHECK(form IN ('written','choice','checked')),
      content TEXT,
      contact_key TEXT,
      since INTEGER NOT NULL,
      PRIMARY KEY(page_id,field_id)
    ) WITHOUT ROWID`);
    tx.run('CREATE INDEX idx_notebook_values_field ON notebook_values(field_id,page_id)');
    tx.run(`CREATE INDEX idx_notebook_values_contact ON notebook_values(contact_key)
      WHERE contact_key IS NOT NULL`);
    tx.run(`CREATE TABLE notebook_choices_reached (
      page_id TEXT NOT NULL REFERENCES notebook_pages(page_id),
      field_id TEXT NOT NULL REFERENCES notebook_fields(field_id),
      choice_id TEXT NOT NULL,
      act_id TEXT NOT NULL,
      reached_at INTEGER NOT NULL,
      PRIMARY KEY(page_id,field_id,choice_id,act_id)
    ) WITHOUT ROWID`);
    // The same rows as `seed_first_labels` of the notebook gives a new home.
    const mail = 'cff1e712-41cc-4465-8d70-6cfdeb553c06';
    const phone = 'd1500a0e-d70c-4cda-9b03-8787e318b7ce';
    const birthday = 'a89a8007-87ef-4774-856f-e2d26928d120';
    const city = '189bda2a-0389-4759-9200-443601cfed7e';
    for (const [id, name, type] of [
      [mail, 'Email', { is: 'mail' }],
      [phone, 'Phone', { is: 'phone' }],
      [city, 'City', { is: 'text' }],
      [birthday, 'Birthday', { is: 'date', every_year: true, remind_on_the_day: false }],
    ] as const)
      tx.run(`INSERT INTO notebook_fields(field_id,name,type)
        VALUES ('${id}','${name}','${JSON.stringify(type)}')`);
    for (const [id, name, icon, facts] of [
      ['c80ce780-a5f7-4510-adb6-f4fdedf46912', 'Person', 'person', [mail, phone, city, birthday]],
      ['597cac47-ec7e-4bee-b1c8-654561ca199f', 'Company', 'building', [mail, phone, city]],
    ] as const)
      tx.run(`INSERT INTO notebook_labels(label_id,name,icon,facts)
        VALUES ('${id}','${name}','${icon}','${JSON.stringify(facts)}')`);
  },
};
