# Choosing a date

Every part that needs a date uses the same small month, the same reader of typed dates and the same three settings. None of it knows what the date is for. No screen uses it yet.

## On a screen

- `SmallMonth.svelte` shows one month. Its place says which days have a mark, which day has a ring and which days stand on a band, and gets back the day that a person pressed. The arrow keys move over days and weeks, Home and End go to the ends of the week, and Page Up and Page Down move a month, or a year with Shift.
- `DateField.svelte` is a field for a typed date with the small month under it. It says which date it understood and which words it leaves out. Enter takes the date. Its place puts it into a popover and closes that popover.
- `createDateSettings` gives the settings of the person and the time now in their zone. `saveDateSettings` changes them.

## The reader

`readDate` finds one date in a text, such as "lunch with Sam Friday at 1", and gives back the day, the time and the other words. Its place says what it can take: a day, a moment or a span with an end. What it cannot take stays in the other words. `guessed` says that the words left the day or the time open. Show `sayDate` of the answer before you take it.

It reads English, and dates are European: 3/5 is 3 May. A date without a year is the next one, but a day of the last 60 days stays in the past. "at 1" is 13:00 and "at 7" is 07:00.

Days are text such as `2027-01-15` and times are text such as `13:00`. They are the clock on the wall, with no time zone.

## What a person chose

`server/person_choices/` keeps one value for each person and name. The date settings are the first day of the week, 12 or 24 hours, and the time zone. The time zone is empty until the person chose one, and then screens use the zone of the device.

A part that must hear a change, such as a new time zone, hands a listener to `person_choices` in `server/areas.ts`. The listener runs in the same database write as the change, so both are saved or neither is.

A screen reads and changes the settings of its own person. The Boss can change them when that person wrote to it.

## Code

- `server/shared/dates.ts`: days, words for a date, and the reader. The home and the screens both use it.
- `server/person_choices/`: the store, and `/api/date-settings`.
- `web/src/lib/dates/`: the small month, the field and the settings on a screen.

_Last verified: 2027-01-02._
