# The calendar

Regular Staff keeps a fast copy of Google and Outlook calendars in the home. Google and Outlook stay the truth. This page says what the words mean. The fields stand in code:

- [`server/shared/calendar.ts`](../server/shared/calendar.ts): an event, a calendar, an account, the fields of a change, and the answers that the screens read.
- [`server/calendar/services/contracts.ts`](../server/calendar/services/contracts.ts): the seven functions that each service has, and how it refuses.
- [`server/calendar/testing/sample.ts`](../server/calendar/testing/sample.ts): one invented calendar for all tests and for the screens.

## Ids and days

- `event_id` is the id of Regular Staff. What Google or Outlook calls a thing is its outside id, and only the files of a service and the copy at home hold it.
- One day of a series is the `event_id` of the series and the original start of that day. The original start never changes, also when the day moves to another month. Somebody who was invited to one day only gets an event with `repeats: 'day_alone'`.
- After "this and following" there are two series with two ids.
- The same event in two calendars of one account is one event. The same meeting in two accounts is two events, and `copies` names the other one.

## Fields

- The fields of a meeting are the same for all guests. Reminders, busy, visibility and the color belong to one copy, so a change of them reaches nobody.
- Google keeps the kind of an event for always. To make an event into an out of office is therefore a new event and the end of the old one.
- Notes are Markdown. A service turns them into its own form and back. A style that Markdown does not have is lost only if somebody changes the notes here.
- A rule stays in the lines of the service. `editable_rule` is null when the editor cannot show it. The card then shows the days and says that the rule stays as it is.
- An `other` call link stands in the place or in the notes. If the place holds nothing else, a screen shows it once, as the call.
- A call holds the numbers that the service keeps at it, each with its code (`phones`). Google keeps those of Meet only there. Numbers in the place or in the notes stay there, and a screen finds them in the text.
- The home keeps up to five reminders. Outlook holds one, and gets the one that is nearest to the start. If somebody changes that one in Outlook, it counts.
- The colors that a person picks, for an event or for a calendar, stay in Regular Staff. `colour_here` is the one of an event. A change sets it, and an undo takes it back. No step to a service can hold it, so a change of only this color sends nothing and needs no permission of an account. `colour_in_service` is the color that the service has, and it is only shown. `colour_here` wins over it, and the color of the calendar counts when both are null.
- What a person can do with an event depends on who looks, so no table stores it. Each refusal says why.

## A change

A change of an event goes through the one way in of [`server/things/`](things.md), as each change does. That form says who, when and the state. `EventData` is the part inside: the fields that change, and which days of a series they mean. To make an event, `saw` is null and `wants` has the fields. To delete one, or one day, `wants` is null. If it is not clear which days or which account is meant, the writer asks, and the answer comes back as `EventWords`.

- "This and following" is one change with `days: 'this_and_following'`. The writer makes two lines from it, the new series and the end of the old one, with the same `together`. So an undo takes back both or none.
- `part` in the `about` of a change names the day of a series by its original start, as in an address. Null means the event itself, and for a series all of it. So two days that change in one act stay two lines, and each day has a state of its own. `part` is agreed, and comes with the next pull request of the shared record.

## A service

- It gets a `Speak` for each call, and asks only through it. So it does not know who asks, and it opens no login. The way to speak comes from Connections, whose `run` can also throw, for example when an account is not approved. Who makes the `Speak` turns that into a failed answer.
- Who allowed a change goes with the `Speak`. The waiting row keeps it with each entry, and makes the `Speak` for `send` and `find` of that entry from it. `set_calendar` gets its `Speak` from its caller in the same way. A service never asks for a permission, and never reads who gave it.
- `tools_for` names each tool that a change can use, so that Connections lets exactly these through. Changes that go out as one entry need the tools of all of them.
- `signed_out` and `try_later` mean that nothing went out. `cannot_tell` means that it perhaps did, and then nobody sends it again before `find` gave an answer.
- `changed_since` gives a mark only with the last part. Only then can the home take an event away because it did not come, and only inside the dates of the mark.
- What a service can never do stands in `cannot`, and a screen hides it. One of them is a warning: with `keep_changed_days`, a new time or rule of a series takes away its changed and deleted days, and a screen says so before. What one calendar cannot do stands at the calendar, such as `makes_calls`.

## The sample

"Now" is Tuesday 12 January 2027, as in the approved design, and January has the events of the design. The hard cases stand in the other months. `new SampleHome(ALL_WRONG)` has an account that is signed out, a first import, a calendar that does not sync, and each state of a change.

## Google calendars

The [Google service](../server/calendar/services/google/index.ts) takes one connected account at a time. The home supplies its account and combines the results. The [list of reads](../server/calendar/services/google/reads.ts) covers calendar entries and sharing, events and their colors, individual occurrences and busy times. The home asks when it needs them. The service keeps no copy, opens no login and runs no timer.

Read nearby dates separately. For a lasting mark, read everything, including deleted events, and follow each page to the last. If Google expires the mark, start again. The event version lets the home skip unchanged copies. A day that moves keeps its original start. If Google hides the series, the invitation to that day stands alone.

Saving sends individual steps. For "this and following" it makes the second series and shortens the first, or deletes the first if no day remains. For a move between accounts it makes a copy and deletes the old event. The Google service sends only changed fields. A reply contains one guest. A guest edit starts from a fresh list and keeps other replies. A version refusal returns the current event when it can be read.

Google accepts a chosen ID for a new event. For an [import](https://developers.google.com/workspace/calendar/api/v3/reference/events/import), Google needs the iCalendar UID, so a private property identifies the step. In both cases `find` can recover the event after a lost reply. After a successful write, a failed read never asks Saving to write again.

Google assigns the ID of a [new calendar](https://developers.google.com/workspace/calendar/api/v3/reference/calendars/insert) and has no private field for the step key. Google lists `repeat_calendar_creation` in `cannot`. After an uncertain result, Saving reads the list again. Exactly one new calendar with the requested name identifies the result. Otherwise the person decides whether to try again.

In tests, keep one [InventedGoogle](../server/calendar/services/google/invented.ts) per account across restarts. `stop_after_next_write()` interrupts the caller after the change takes effect. `lose_next_answer()` returns an uncertain result instead. `before` and `after_write` let a test arrange a competing edit or pause a particular step.

## Outlook

[Outlook](../server/calendar/services/outlook/index.ts) speaks to one connected account at a time through the same seven operations as Google. It keeps no login or copy. The first read asks for this month and next, nearest events first. It then reads a year on each side of the current month. An open date range can be anywhere. Only the main calendar tracks changes inside a range. When that range moves or the mark expires, the home reads it again. Other calendars need a full range each time.

A series includes the days that moved or disappeared. Its version includes their versions. Changing the time or rule can lose these exceptions. Saving splits “this and following” into two series. A move to another calendar, following by address and private import are unavailable. An event uses the calendar color or a local override. Outlook carries one reminder. Hidden event fields hold the others and the choice, message and start of an out-of-office reply. Saving decides which invitations to decline.

To remove a Teams meeting, Saving calls `prepare_replacement` for the organizer. Show its question before sending anything. Keep the plan and all steps under one act. Record each step before sending it. After `make`, use the new outside ID with `replacement_steps`. They copy changed days, cancel the missing ones and delete the original last. On an uncertain result, use `find` before continuing. On a version conflict, keep both meetings and tell the person. A cancellation and a new invitation reach guests. They must answer again.
