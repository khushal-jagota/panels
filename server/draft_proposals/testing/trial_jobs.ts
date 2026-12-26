/** Three invented jobs with an email in the middle. A script plays the agent and the other people. */
import type { TrialEmail } from './trial_emails.ts';

/** What the agent knows when it writes. `version` is 2 after the first Send back. */
export interface Told {
  readonly version: number;
  /** The shop, the room or the answer that the User chose, or null before a choice. */
  readonly chosen: string | null;
}
export type TrialMail = Pick<TrialEmail, 'input' | 'reply_to' | 'on_send' | 'account' | 'files'>;
interface StepBase {
  readonly id: string;
  readonly label: string;
  readonly recap: string;
}
/** The User reads it and decides. An email goes out with Send. */
export interface ReviewStep extends StepBase {
  readonly kind: 'review';
  readonly structure: readonly Record<string, unknown>[];
  /** The names that a note can choose from. Without a name, each version takes the next one. */
  readonly choices?: readonly string[];
  /** The parts before the email, or the whole proposal of a stage without one. */
  readonly text?: (told: Told) => string;
  readonly mail?: (told: Told) => TrialMail;
}
/** The agent waits for another person. Nobody reviews this step. */
export interface WaitStep extends StepBase {
  readonly kind: 'wait';
  /** Null waits for a press on the page beside the app. */
  readonly seconds: number | null;
  readonly answer: (told: Told) => string;
  readonly silence?: { readonly result: string; readonly then: readonly TrialStep[] };
}
export type TrialStep = ReviewStep | WaitStep;
export interface TrialJob {
  readonly title: string;
  readonly brief: string;
  readonly ended: (told: Told) => string;
  readonly steps: readonly TrialStep[];
  /** Another person signed in after the agent wrote the first email. */
  readonly account_changed?: true;
}

export const EMAIL = { id: 'email', kind: 'draft', label: 'Email', guidance: 'One email.' };
const PICK = {
  ...{ id: 'pick', kind: 'text', label: 'My pick' },
  guidance: 'What you would take, and why.',
};
const quoted = (from: string, text: string) => `**${from}**\n\n> ${text.replaceAll('\n', '\n> ')}`;
const ask = (name: string, values: readonly string[]) =>
  `<form data-answers>${values
    .map(
      (value, index) =>
        `<button name="${name}" value="${value}" aria-pressed="${index === 0}">${value}</button>`,
    )
    .join(' ')}</form>`;

const SHOPS: Record<string, { to: string; quote: string; order: string; day: string }> = {
  'Brightwork Signs': {
    to: 'Lena Moser <lena@brightworksigns.example>',
    quote:
      'Hi Alex,\n\nWe can make the brass sign for €185. It is ready on 12 January, and we come and fit it to the door.\n\nLena',
    order:
      'Hi Lena,\n\nYes please, we take the brass sign for €185, with the fitting on 12 January. The line on it is:\n\nNORTHLIGHT STUDIO\n\nSomeone is at the door from 9:00.\n\nThanks,\nAlex',
    day: '12 January',
  },
  'Canal Street Engraving': {
    to: 'Theo Bakker <theo@canalengraving.example>',
    quote:
      'Hello,\n\nA brass sign of 20 by 30 cm is €140. It is ready on 22 January. You collect it here, and we do not fit it.\n\nTheo',
    order:
      'Hi Theo,\n\nYes please, we take the brass sign for €140. We collect it on 22 January. The line on it is:\n\nNORTHLIGHT STUDIO\n\nThanks,\nAlex',
    day: '22 January',
  },
};
const SHOP_NAMES = Object.keys(SHOPS);
const shop = ({ chosen }: Told) => SHOPS[chosen ?? SHOP_NAMES[0]!]!;

const SIGN: TrialJob = {
  title: 'Ask for a sign quote',
  brief: 'Get a brass sign for the studio door. Ask three shops, then order from the best one.',
  ended: (told) => `The sign is ordered. It comes on ${shop(told).day}.`,
  steps: [
    {
      ...{ id: 'needs_shops', kind: 'review', label: 'Email to the shops', structure: [EMAIL] },
      recap: 'Three shops get this email. None of them sees the others.',
      mail: ({ version }) => ({
        input: {
          to: 'Alex <alex@northlight.example>',
          bcc: 'lena@brightworksigns.example, theo@canalengraving.example, office@hollissigns.example',
          subject: 'A brass sign for our door',
          body:
            version === 1
              ? 'Hello,\n\nWe want a brass sign for the door of our studio, 20 by 30 centimetres, with one line of text.\n\nWhat does it cost, when is it ready, and can you fit it for us?\n\nThanks,\nAlex'
              : 'Hello,\n\nHow much is a brass sign of 20 by 30 centimetres with one line of text, and when is it ready?\n\nThanks,\nAlex',
        },
      }),
    },
    {
      ...{ id: 'needs_quotes', kind: 'wait', label: 'Answers from the shops', seconds: 8 },
      recap: 'Waits for the answers of three shops.',
      answer: () =>
        [
          quoted('Brightwork Signs', SHOPS['Brightwork Signs']!.quote),
          quoted('Canal Street Engraving', SHOPS['Canal Street Engraving']!.quote),
          quoted('Hollis Signs', 'Hi,\n\nSorry, we do not work with brass any more.\n\nJon Hollis'),
        ].join('\n\n'),
    },
    {
      ...{ id: 'needs_choice', kind: 'review', label: 'Choose a shop', choices: SHOP_NAMES },
      recap: 'Two of three shops made an offer. The order goes to the one that you choose.',
      structure: [
        PICK,
        {
          ...{ id: 'offers', kind: 'table', label: 'Offers', guidance: 'One row for each offer.' },
          columns: ['Shop', 'Price', 'Ready', 'Fitting'],
        },
        { id: 'order', kind: 'html', label: 'Order from', guidance: 'One button for each shop.' },
      ],
      text: () =>
        `=== pick\nBrightwork Signs. It costs €45 more, but it is here ten days earlier and they fit it.\n=== offers\n| Shop | Price | Ready | Fitting |\n|---|---|---|---|\n| Brightwork Signs | €185 | 12 January | They do it |\n| Canal Street Engraving | €140 | 22 January | We do it |\n=== order\n${ask('Order from', SHOP_NAMES)}`,
    },
    {
      ...{ id: 'needs_order', kind: 'review', label: 'Order', structure: [EMAIL] },
      recap: 'This email orders the sign from the shop that you chose.',
      mail: (told) => ({
        input: {
          to: shop(told).to,
          subject: 'Re: A brass sign for our door',
          body: shop(told).order,
        },
        reply_to: { sender: shop(told).to, messageText: shop(told).quote, hours_ago: 0 },
      }),
    },
    {
      ...{ id: 'needs_confirmation', kind: 'wait', label: 'Confirmation', seconds: 8 },
      recap: 'Waits until the shop confirms the order.',
      answer: (told) =>
        quoted(
          shop(told).to.split(' <')[0]!,
          `Thank you, the order is in. ${shop(told).day} it is.`,
        ),
    },
  ],
};

const ROOMS: Record<string, { to: string; row: string; why: string }> = {
  'Garden Room': {
    to: 'bookings@canalhouse.example',
    row: '| Garden Room | 14 | €120 | Daylight, 5 minutes from the station |',
    why: 'The Garden Room. It has daylight and is close to the station.',
  },
  'Print Loft': {
    to: 'hello@printloft.example',
    row: '| Print Loft | 20 | €95 | No lift, 20 minutes from the station |',
    why: 'The Print Loft. It is the cheapest one, but it has no lift.',
  },
};
const ROOM_NAMES = Object.keys(ROOMS);
const room_of = ({ chosen }: Told) => chosen ?? ROOM_NAMES[0]!;

const ROOM: TrialJob = {
  title: 'Book a room for the workshop',
  brief: 'Twelve people, 21 January, 9:00 to 17:00. Book a room and invite the team.',
  ended: () => 'The room is booked, and ten of twelve people come.',
  steps: [
    {
      ...{ id: 'needs_room', kind: 'review', label: 'Room and booking', choices: ROOM_NAMES },
      recap: 'Send books my pick. For the other room, send this back and name the room.',
      structure: [
        PICK,
        {
          ...{ id: 'rooms', kind: 'table', label: 'Rooms', guidance: 'One row for each room.' },
          columns: ['Room', 'Seats', 'Price', 'Good to know'],
        },
        EMAIL,
      ],
      text: (told) =>
        `=== pick\n${ROOMS[room_of(told)]!.why}\n=== rooms\n| Room | Seats | Price | Good to know |\n|---|---|---|---|\n${ROOM_NAMES.map((name) => ROOMS[name]!.row).join('\n')}`,
      mail: (told) => ({
        input: {
          to: ROOMS[room_of(told)]!.to,
          subject: `${room_of(told)} on 21 January`,
          body: `Hello,\n\nWe want to book the ${room_of(told)} on 21 January, from 9:00 to 17:00, for twelve people.\n\nPlease confirm the booking and send the invoice to this address.\n\nThanks,\nAlex`,
        },
      }),
    },
    {
      ...{ id: 'needs_booked', kind: 'wait', label: 'Answer from the house', seconds: 8 },
      recap: 'Waits until the house confirms the room.',
      answer: (told) =>
        quoted(
          room_of(told),
          'Hello Alex,\n\nThe room is yours on 21 January. The door code is 4411.',
        ),
    },
    {
      ...{ id: 'needs_invitation', kind: 'review', label: 'Invitation', structure: [EMAIL] },
      recap: 'The room is confirmed. This email invites the team.',
      mail: (told) => ({
        input: {
          to: 'team@northlight.example',
          subject: 'Workshop on 21 January',
          body: `Hi all,\n\nOur workshop is on 21 January, from 9:00 to 17:00, in the ${room_of(told)}. The door code is 4411.\n\nPlease tell me by Friday if you come, and what you do not eat.\n\nAlex`,
        },
        ...(told.version === 1 && { on_send: 'go_silent' }),
      }),
    },
    {
      ...{ id: 'needs_guests', kind: 'wait', label: 'Who comes', seconds: 8 },
      recap: 'Waits for the answers of the team.',
      answer: () =>
        'Ten people come. Two are away. One person is vegetarian, and one eats no nuts.',
    },
  ],
};

const LANDLORD = 'Jan Petersen <petersen@canalhouse.example>';
const FIRST =
  'Dear Mr Petersen,\n\nThe heating in our studio stops every afternoon, and the rooms go down to 15 degrees.\n\nCan you send someone this week, and tell us which day?\n\nKind regards,\nAlex';
const SHORT =
  'Dear Mr Petersen,\n\nOur heating stops every afternoon. Can you send someone this week?\n\nKind regards,\nAlex';
const fixed = quoted(
  'Jan Petersen',
  'Hello Alex,\n\nSorry about that. The engineer comes on Thursday at 10:00.\n\nJan',
);
const HEATING: TrialJob = {
  title: 'Ask the landlord about the heating',
  brief: 'The heating stops every afternoon. Get the landlord to repair it.',
  ended: ({ chosen }) =>
    chosen
      ? `You chose: ${chosen}. I stopped the emails.`
      : 'The engineer comes on Thursday at 10:00.',
  steps: [
    {
      ...{ id: 'needs_landlord', kind: 'review', label: 'Email to the landlord' },
      structure: [EMAIL],
      recap: 'The heating stops every afternoon. This email asks for a repair.',
      mail: ({ version }) => ({
        input: {
          ...{ to: LANDLORD, subject: 'The heating stops every afternoon' },
          body: version === 1 ? FIRST : SHORT,
        },
        ...(version === 1 && { on_send: 'refuse' }),
      }),
    },
    {
      ...{ id: 'needs_reply', kind: 'wait', label: 'Answer from the landlord', seconds: null },
      recap: 'Waits for the landlord. I look again in 7 days.',
      answer: () => fixed,
      silence: {
        result: 'No answer in 7 days.',
        then: [
          {
            ...{ id: 'needs_reminder', kind: 'review', label: 'Reminder', structure: [EMAIL] },
            recap: 'The landlord did not answer in 7 days. This email reminds him.',
            mail: () => ({
              input: {
                to: LANDLORD,
                subject: 'Re: The heating stops every afternoon',
                body: 'Dear Mr Petersen,\n\nI wrote to you a week ago about the heating, and I have no answer yet. It still stops every afternoon.\n\nPlease tell me by Wednesday when someone comes.\n\nKind regards,\nAlex',
              },
              reply_to: { sender: 'Alex <alex@northlight.example>', messageText: FIRST },
            }),
          },
          {
            ...{ id: 'needs_second_reply', kind: 'wait', label: 'Answer to the reminder' },
            seconds: null,
            recap: 'Waits for the landlord again. I look again in 7 days.',
            answer: () => fixed,
            silence: {
              result: 'No answer to the reminder in 7 days.',
              then: [
                {
                  ...{ id: 'needs_way_on', kind: 'review', label: 'What now' },
                  recap: 'Two emails and no answer. Choose how this goes on.',
                  choices: ['Call him', 'Send a letter', 'Leave it for now'],
                  structure: [
                    PICK,
                    { id: 'way', kind: 'html', label: 'What now', guidance: 'The ways to go on.' },
                  ],
                  text: () =>
                    `=== pick\nCall him. Two emails in 14 days had no answer, so a third one does not help. The number in the lease is 555 0142.\n=== way\n${ask('What now', ['Call him', 'Send a letter', 'Leave it for now'])}`,
                },
              ],
            },
          },
        ],
      },
    },
  ],
};

export const TRIAL_JOBS: readonly TrialJob[] = [SIGN, ROOM, HEATING];
