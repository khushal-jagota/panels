import { parsePhoneNumberFromString } from 'libphonenumber-js/min';

type ContactForm =
  | { kind: 'mail'; key: string }
  | { kind: 'phone'; key: string; digits: string }
  | { kind: 'uncertain'; digits: string }
  | { kind: 'neither' };

function mailbox(text: string): string | undefined {
  const address =
    /^(?:"(?:[^"\\]|\\.)*"\s*|[^<>@,;"]*)<([^<>]+)>$/u.exec(text)?.[1]?.trim() ?? text;
  const [local, domain, extra] = address.split('@');
  if (!local || !domain || extra !== undefined) return;
  if (!local.split('.').every((part) => /^[\p{L}\p{M}\p{N}!#$%&'*+/=?^_{|}~`-]+$/u.test(part)))
    return;
  const labels = domain.split('.');
  if (
    labels.length < 2 ||
    !labels.every((label) => /^[\p{L}\p{N}](?:[\p{L}\p{M}\p{N}-]*[\p{L}\p{N}])?$/u.test(label))
  )
    return;
  return address.toLowerCase();
}

/** Compare keys only when both exist. Digits are for substring search, even without a country. */
export function same_form(text: string): ContactForm {
  const value = text.trim();
  if (value.includes('@')) {
    const key = mailbox(value);
    return key ? { kind: 'mail', key } : { kind: 'neither' };
  }

  const number = value.replace(/[/\u2010-\u2015\u2212]/g, '-');
  if (!/^\+?[\d().\s-]+$/.test(number)) return { kind: 'neither' };
  const digits = number.replace(/\D/g, '');
  if (!digits) return { kind: 'neither' };
  const international = number.replace(/^00/, '+');
  // A leading zero can be a national dialing prefix. Broaden only the search.
  if (!international.startsWith('+'))
    return { kind: 'uncertain', digits: digits.replace(/^0(?=\d)/, '') };

  // Search also accepts short examples, so do not require a currently assigned number.
  const phone = parsePhoneNumberFromString(international, { extract: false });
  if (!phone) return { kind: 'neither' };
  return { kind: 'phone', key: phone.number, digits: phone.number.slice(1) };
}
