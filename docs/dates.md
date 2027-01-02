# Choosing a date

Every part that needs a date uses the same small month, the same reader of typed dates and the same three settings. None of it knows what the date is for. No screen uses it yet.

## On a screen

- `SmallMonth.svelte` shows one month. Its place says which days have a mark, which day has a ring and which days stand on a band, and gets back the day that a person pressed. The arrow keys move over days and weeks, Home and End go to the ends of the week, and Page Up and Page Down move a month, or a year with Shift.
- `DateField.svelte` is a field for a typed date with the small month under it. If its place takes a time, a line says which date and time it understood and which words it leaves out. Without a time, the month and its ring show the date. Enter takes the date. Escape goes from the month to the field, and from there to the place, which closes the popover that it put around the field.
- `createDateSettings` gives the settings of the person, the zone that counts on this screen and the time now in it. `saveDateSettings` changes them.

## The reader

`readDate` finds one date in a text, such as "lunch with Sam Friday at 1", and gives back the day, the time and the other words. Its place says what it can take: a day, a moment or a span with an end. What it cannot take stays in the other words. `guessed` says that the words left the day or the time open. Show `sayDate` of the answer before you take it.

It reads English, and dates are European: 3/5 is 3 May. A date without a year is the next one that comes. But if that date was in the last 60 days, it is that past one, also over New Year: on 3 January, 31/12 is three days ago. A date that no calendar has, such as 31 April, gives no answer, and no part of it counts. "friday" is the coming Friday, and "next friday" is the one in the next week of this person. "at 1" is 13:00 and "at 7" is 07:00.

Days are text such as `2027-01-15` and times are text such as `13:00`. They are the clock on the wall, with no time zone.

## What a person chose

`server/person_choices/` keeps one value for each person and name. The date settings are the first day of the week, 12 or 24 hours, and the time zone. The time zone is empty until the person chose one, and a person can make it empty again. Then a screen uses the zone of its device, and sees within a minute that the device moved.

The home also keeps the zone of the device that the person used last. A window tells it when the person uses the window again, and only if the home knows another zone. `time_zone_of` gives the zone that counts at home: the chosen one, or else the one of the last device. It is null until a device told its zone.

A part that must hear when this zone changes hands a listener to `date_settings_routes` in `server/areas.ts`. The listener runs in the same database write as the change, so both are saved or neither is.

A screen reads and changes the settings of its own person. The Boss can change them when that person wrote to it.

## Code

- `server/shared/dates.ts`: days, words for a date, and the reader. The home and the screens both use it.
- `server/person_choices/`: the store, `/api/date-settings`, and `/api/last-views` for the last view of [a list](lists-on-the-screen.md) in each place.
- `web/src/lib/dates/`: the small month, the field and the settings on a screen.

_Last verified: 2027-01-02._
