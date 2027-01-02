import type { Day } from "../../../../server/shared/dates.ts";
import type { Field, Filter } from "../../../../server/shared/notebook.ts";
import type { ThingAddress } from "../../../../server/shared/thing_address.ts";
import { sayDay, sayNumber } from "./sayValue";

/** Such as "Agreed, Filming", "from 1 Mar" or "empty". */
export function sayFilter(field: Field, { test, or_empty }: Filter, nameOf: (thing: ThingAddress) => string, today: Day): string {
  const between = <End>(from: End | null, to: End | null, say: (end: End) => string): string =>
    from !== null && to !== null ? `${say(from)} to ${say(to)}` : from !== null ? `from ${say(from)}` : to !== null ? `up to ${say(to)}` : "";
  const says = !test ? ""
    : test.is === "has_words" ? test.words.trim() && `“${test.words.trim()}”`
    : test.is === "numbers" ? between(test.from, test.to, (number) => sayNumber(field.type, number))
    : test.is === "days" ? between(test.from, test.to, (day) => sayDay(field.type, day, today))
    : test.is === "one_of" ? field.choices.filter(({ id }) => test.choice_ids.includes(id)).map(({ name }) => name).join(", ")
    : test.is === "checked" ? (test.checked ? "checked" : "not checked")
    : test.things.map(nameOf).join(", ");
  return [says, or_empty ? "empty" : ""].filter(Boolean).join(", ");
}
