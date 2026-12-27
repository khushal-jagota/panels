/** Words of a person that never go to an agent, and never onto a page. This list is the first net only: it has holes. */
const PRIVATE = [
  /doctor|hospital|clinic|appointment|therap|medic|\bill\b|\bsick|\bpain(?:s|ful)?\b|surgery|diagnos|pregnan|\bdiet|weight loss|calorie|sleep|\bknee\b|\bgp\b|dentist|anxi|depress/i,
  /\bhealth|\bmental|psych|bipolar|\bmani[ac]|hypomani|\bmood\b|disorder|symptom|illness|disease|injur|\bblood|\bnurse|prescri|lithium|ibuprofen|paracetamol|antibiotic|\bpills?\b|\bdos(?:e|es|age)\b|migraine|headache|cancer\b|covid|\bfever|allerg|asthma|diabet|epilep|autis|\badhd\b|addict|alcohol|\bdrunk|suicid|self-harm|\bphysio|\bperiods?\b|\bepisode|\bhiv\b|\baids\b|chemo|tumou?r|miscarr|abortion|\brehab|\bsober\b|overdos|\bshin\b|\bhurt|\baches?\b|\bfoot\b|\bfeet\b|\bweed\b/i,
  /\bmoney\b|\bcosts?\b|\bprices?\b|\bspen[dt]|\bbudget|\bbills?\b|invoice|salary|salaries|\bwages?\b|payday|\bpayslip|\biban\b|(?:credit|debit) card|overdraft|\bbank|mortgage|\brent\b|landlord|\btax|\bdebt|\bloan|refund|transfer|\bpay(?:ment|ments|roll)?\b|\bpaid\b|[£$€]\s?\d|\d\s?(?:pounds|dollars|euros)\b/i,
  /passw|passcode|passphrase|\bwi-?fi\b|\bcvv\b|sort code|\bkey\b|secret|token|\bapi|\bpin\b|login|log in|credential|bearer|\bsk-|ghp_/i,
  /\S+@\S+|https?:|www\.|\/\/|\\/i,
  /wrote back|\be-?mails?\b|inbox|\bgmail\b|he said|she said|they said|told me|says that|\breplied\b|do not tell|confidential/i,
  /divorc|\bdating\b|relationship|brother|sister|\bfamily\b|passport|\bvisa\b|lawyer|legal|\bcourt\b|police|funeral|\bdied\b|\bdeath\b|religio|\bchurch|\bmosque|synagogue|\bpray|\bfire[ds]? (?!up\b|off\b|on\b|the\b|a\b|an\b|it\b)\w|resign(?:ed|ing|ation)|\bvote|election|\bsex|girlfriend|boyfriend|husband|\bwife\b|mother|father|\bmum\b|\bmom\b|\bdad\b|daughter|\bson\b/i,
  /\btired\b|\basleep\b|\bbed\b|\bwake|\bwoke|midnight|\bat night\b|\btonight\b|holiday|vacation/i,
  /[a-z0-9_-]*\d[a-z0-9_-]{9,}|[A-Za-z0-9+/=]{24,}/i,
];
/** Strong words are the person's own business, and a page is often shown to others. */
const RUDE = /fuck|shit|cunt|bitch|bastard|\bcrap\b|\barse|\bass\b/i;
/** The first net. A number can be a card, a phone or a code, so a line with a digit stays out. */
export const can_show = (text: string): boolean => !/\p{N}/u.test(text) && can_show_title(text);
/** The title of a job can hold one short number, such as “2019”. */
export const can_show_title = (text: string): boolean =>
  (text.match(/\p{N}+/gu) ?? []).every((digits, i) => i === 0 && digits.length <= 4) &&
  !RUDE.test(text) &&
  !PRIVATE.some((rule) => rule.test(text));
