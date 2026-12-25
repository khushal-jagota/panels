/** Invented emails. Each `.example` address belongs to nobody. */
export interface TrialEmail {
  readonly title: string;
  readonly recap: string;
  readonly account?: 'main' | 'billing' | 'signed_out';
  readonly input: Record<string, unknown>;
  readonly files?: readonly (readonly [name: string, bytes: number])[];
  readonly reply_to?: { readonly sender: string; readonly messageText: string };
  /** What the stand-in does with the first press. */
  readonly on_send?: 'refuse' | 'go_silent';
  readonly ended?: true;
}

export const TRIAL_EMAILS: readonly TrialEmail[] = [
  {
    title: 'Move the call with Priya',
    recap: 'Priya asked for a later time. This email offers Thursday.',
    input: {
      to: 'Priya Raman <priya@fernhill.example>',
      subject: 'Thursday at 15:00 instead?',
      body: `Hi Priya,

Could we move our call to Thursday at 15:00? The rest of the week stays as planned.

Thanks,
Alex`,
    },
  },
  {
    title: 'Send the November update',
    recap: 'The update for the three people who asked for it.',
    input: {
      to: 'Priya Raman <priya@fernhill.example>, Tomás Vidal <tomas.vidal@fernhill.example>',
      cc: ['Sam Okafor <sam@okafor-advisory.example>'],
      bcc: 'archive@northlight.example',
      fromEmail: 'hello@northlight.example',
      subject: 'November update and the pilot numbers',
      importance: 'high',
      body: `Hi Priya and Tomás,

Here is the November update that I promised. The short version: the pilot works, two of the three teams want to pay, and I need your view on the price.

What we finished
The review screen is now one pass through everything that waits. A decision takes a median of two hours, down from nine. The phone app does the same as the web app for approvals.

The pilot
Three teams used it on every working day for four weeks. Harbour Studio and Millbrook want to continue as paying customers from January. Ostrava Labs likes it, but its people work mostly on Android, and we have no Android app. I do not plan one before the summer.

What went badly
We lost most of a week to a fault in the updates. Two teams could not open the app on a Monday morning. We fixed the cause, and we now test each update on a copy of a real home first. I told both teams on the same day what happened.

Money
We spent 18,400 in November, 1,100 less than planned. At this pace we have eleven months. If both teams pay from January, that becomes fourteen.

What I need from you
1. Is 40 a month for each person too low? Both teams said yes to it very quickly.
2. Do you know a design studio of 10 to 20 people that wants to try it in January?
3. Can we talk for 30 minutes in the week of 7 December?

I will send the next update in the first week of January.

Thank you both,
Alex`,
    },
  },
  {
    title: 'Answer the caterer',
    recap: 'Marta needs a number today. The guest list says 34.',
    input: {
      to: 'Marta Klein <marta@kleinkitchen.example>',
      cc: 'Joel Amari <joel@northlight.example>',
      subject: 'Re: Final number for Friday',
      body: `Hi Marta,

We will be 34. Two people cannot eat nuts, and five are vegetarian.

Joel is there from 16:00 and can open the kitchen for you.

Best,
Alex`,
    },
    reply_to: {
      sender: 'Marta Klein <marta@kleinkitchen.example>',
      messageText: `Hi Alex,

we order the food tomorrow at noon. Can you give me the final number, and tell me about allergies?

Best,
Marta`,
    },
  },
  {
    title: 'Send the signed lease papers',
    recap: 'The agency waits for both papers before Monday.',
    input: {
      to: 'Hanna Weiss <office@weiss-lettings.example>',
      subject: 'Signed lease and proof of insurance',
      body: `Dear Ms Weiss,

I attach the signed lease and the proof of insurance. The photo shows the meter on the day of the visit.

Please tell me when I can collect the keys.

Kind regards,
Alex`,
    },
    files: [
      ['lease-signed.pdf', 1_200_000],
      ['insurance-certificate-2027.pdf', 340_000],
      ['meter-reading.jpg', 2_100_000],
    ],
  },
  {
    title: 'Order the workshop chairs',
    recap: 'Press Send: Gmail refuses it. Send again then works.',
    input: {
      to: 'orders@chairworks.example',
      subject: 'Twelve chairs for 14 January',
      body: 'Hello,\n\nWe need twelve chairs on 14 January, before 10:00. The address is the same as last time.\n\nAlex',
    },
    on_send: 'refuse',
  },
  {
    title: 'Thank the print shop',
    recap: 'Press Send: the email goes out, but no answer comes back.',
    input: {
      to: 'Ines Duarte <ines@duarteprint.example>',
      subject: 'The posters look great',
      body: 'Hi Ines,\n\nThe posters arrived this morning, and they look great. Thank you for the quick work.\n\nAlex',
    },
    on_send: 'go_silent',
  },
  {
    title: 'Send the invoice to Millbrook',
    recap: 'Sending is Off for this account.',
    account: 'billing',
    input: {
      to: 'accounts@millbrook.example',
      subject: 'Invoice for January',
      body: 'Hello,\n\nThe invoice for January is 480. Please pay it within 30 days.\n\nAlex',
    },
  },
  {
    title: 'Ask for a sign quote',
    recap: 'This account is signed out.',
    account: 'signed_out',
    input: {
      to: 'hello@signmakers.example',
      subject: 'A sign for our door',
      body: 'Hello,\n\nHow much is a brass sign of 20 by 30 centimetres, with one line of text?\n\nAlex',
    },
  },
  {
    title: 'Invite the neighbours',
    recap: 'The account changed after the Worker wrote this.',
    input: {
      to: 'neighbours@canalhouse.example',
      subject: 'Open house on Friday',
      body: 'Dear neighbours,\n\nOur studio is open on Friday from 17:00. Come and see it.\n\nAlex',
    },
    ended: true,
  },
];
