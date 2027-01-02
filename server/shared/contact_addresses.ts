import { parsePhoneNumberFromString, validatePhoneNumberLength } from 'libphonenumber-js/min';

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
  const value = text.replace(/\p{Cf}/gu, '').trim();
  if (value.includes('@')) {
    const key = mailbox(value);
    return key ? { kind: 'mail', key } : { kind: 'neither' };
  }

  const number = value.replace(/^tel:/i, '').replace(/[\s().\[\]\/\u2010-\u2015\u2212-]/g, '');
  if (!/^\+?\d+$/.test(number)) return { kind: 'neither' };

  const international = number.replace(/^00/, '+');
  // A leading zero can be a national dialing prefix. Broaden only the search.
  if (!international.startsWith('+'))
    return { kind: 'uncertain', digits: number.replace(/^0(?=\d)/, '') };

  // A fragment such as 0018 can be the end of a number instead of a dialing prefix.
  const phone = parsePhoneNumberFromString(international, { extract: false });
  if (
    validatePhoneNumberLength(international) === 'TOO_SHORT' ||
    (!phone && number.startsWith('00'))
  )
    return { kind: 'uncertain', digits: number.replace(/^\+/, '') };
  if (!phone) return { kind: 'neither' };
  return { kind: 'phone', key: phone.number, digits: phone.number.slice(1) };
}
