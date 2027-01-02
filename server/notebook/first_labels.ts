import type { TransactionSql } from '../core/database/contracts.ts';
import { FIRST_FACTS, FIRST_LABELS, type FieldType } from '../shared/notebook.ts';
import { add_field } from './data/fields.ts';
import { make_label } from './changes/labels.ts';

/** For a new home. The schema step gives an older one the same rows. */
export function seed_first_labels(tx: TransactionSql): void {
  const { mail, phone, birthday, city } = FIRST_FACTS;
  const fact = (id: string, name: string, type: FieldType): void =>
    add_field(tx, id, { name, type, list_id: null, choices: [] });
  fact(mail, 'Email', { is: 'mail' });
  fact(phone, 'Phone', { is: 'phone' });
  fact(city, 'City', { is: 'text' });
  fact(birthday, 'Birthday', { is: 'date', every_year: true, remind_on_the_day: false });
  make_label(tx, FIRST_LABELS.person, {
    name: 'Person',
    icon: 'person',
    facts: [mail, phone, city, birthday],
  });
  make_label(tx, FIRST_LABELS.company, {
    name: 'Company',
    icon: 'building',
    facts: [mail, phone, city],
  });
}
