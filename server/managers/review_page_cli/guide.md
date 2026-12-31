# The final page of Review

Review shows this page when no card is on the screen. You can make it as one HTML file. It is yours to design: the words, the layout, the pictures, all of it. Only The Boss can save it.

1. Start from the standard page. The last line of this guide says where it is.
2. Write your page as `artifacts/NAME.html` in your home folder.
3. Look at it: `panels review-page preview <<< '{"page": {"file": "artifacts/NAME.html"}}'`. This saves nothing. It makes five pictures with the cards that wait now: light, dark, a small window, a large window, and no card. Open each picture. Correct the page if a line under the pictures names a problem.
4. Save it with the same JSON: `panels review-page save`. The User sees it at once.

`panels review-page show` prints what is saved. `{"page": null}` with `save` removes the page. Then the User sees the standard page.

## What the page must have

```html
<button data-panels="review-new">Review new</button>
<button data-panels="review-skipped">Review skipped</button>
```

- Each button must show these words. More words are fine, for example `Review new (14)`. Regular Staff makes a button gray when it has no card.
- Both must be visible in the window. If one is not, the User sees the standard page.
- The page never scrolls. If it is a little too tall, Regular Staff draws it smaller, down to 80%. If it is taller than that, the User sees the standard page. Use `vh`, `clamp()` and flexible rows, and show fewer items when there is not much room. Many cards can wait. If a part cuts off its content, give it a `max-height`, because Regular Staff counts the whole content of a flexible row.
- Regular Staff draws its own buttons over the top right corner, also "Standard page". Leave the top `var(--clear-top)` free there, about 340px wide.
- It shows only on a computer. A phone has the standard page.

## Live facts

Do not write a number in the HTML. It is wrong after the next decision. Regular Staff sends the facts when the page opens and after each change.

The easy way: `<b data-panels-text="new"></b>`. The names are `new`, `skipped`, `total` and `working` (how many staff work).

The full way:

```html
<script>
  addEventListener('review', ({ detail: facts }) => {
    /* draw the page again */
  });
</script>
```

```
facts = {
  new, skipped, total, working,
  cards: [{ key, title, kind, skipped, waiting_since, from }],
  staff: [{ id, name, face, cards }],
}
```

- `kind` is `proposal`, `question`, `message`, `working_text` or `claims`. The one card of `working_text` is the first text on how The Boss and the Managers work with the User. The one card of `claims` holds what the memory found in the night, and it is always last. `waiting_since` is in Unix seconds. `from` is the `id` of one of the staff.
- `staff` has The Boss (`"chief"`) and each active Manager. `cards` is how many of their cards wait. `face` is their character for `<img src>`. It is empty until it is drawn.
- You can write your own words about a card, for example what it asks. Find the card by its `title`, draw it only while it is in `facts.cards`, and give the cards that you do not know a place too.

## Buttons

`<button data-panels="NAME" value="VALUE">`. A button can hold a picture or a whole row. Only a real press works, a script cannot press.

| `data-panels`         | `value`            | A press                                     |
| --------------------- | ------------------ | ------------------------------------------- |
| `review-staff`        | an `id` of `staff` | shows all cards of that Manager one by one  |
| `open-staff`          | an `id` of `staff` | opens the page of that Manager, or yours    |
| `open-card`           | a `key` of `cards` | opens that card. The other new cards follow |
| the name of an action |                    | creates a Ticket or sends a message         |

- Actions are saved with the page: `{"page": {"file": …, "actions": […]}}`. They are the same as in a block of buttons on your own page, and `panels page schema` describes them. The button must show the `label` of its action.
- Here an action can also have `"to": "MANAGER_ID"`, next to its `do`. That Manager then gets the message or the Ticket. Without it, you do.
- An `<a href>` opens a website.
- A button without `data-panels` can change only the page itself, for example sort a list.
- No button can approve, send back or skip a card. Do not draw one that says so.

## The message box

```html
<div data-panels="message"></div>
```

Set only the position and width of this empty element. Do not style it or set its height. Regular Staff draws the chat box at its usual size even when the page shrinks. When the text gets longer, your element gets higher with it. In a low window, a longer text scrolls inside the box, so that it does not cover your buttons. Your page cannot read what the User writes there.

`message_to` says who gets the message: `["chief"]` is you and the default, `["chief", "MANAGER_ID"]` lets the User pick one, and `"all"` offers you and all active Managers. If more than one recipient is available, Panels reserves a row just above the box for the choice.

## Charts

```html
<div data-panels="chart" data-chart="visits"></div>
<p>We made <b data-panels="figure" data-chart="ideas"></b> new ideas.</p>
```

```
{"page": {"file": …, "charts": [
  {"type": "chart", "id": "visits", "kind": "line", "title": "Visits", "measure_id": "…"},
  {"type": "chart", "id": "ideas", "kind": "number", "measure_id": "…"}]}}
```

- Regular Staff draws the charts of a Manager page over these places, and they update by themselves. `panels page schema` describes a chart. A dataset works too.
- To show one figure in a sentence or a row, use a chart of kind `number` in a `figure` place. It takes the font and color of the words around it, and says when its number is missing or old.
- The place grows to the height of its chart. To show fewer charts in a small window, hide a place with a media query. Do not put a place in a part that scrolls.
- Your HTML gets the height of a chart and the width of a figure, and never a number. A chart that takes input (`manual`) is refused.
- `preview` shows the real numbers, and names a chart without a place.

## The design

- Use the colors of Regular Staff, so that the page is right in light and dark: `--strong`, `--text`, `--quiet`, `--line`, `--fill`, `--field`, `--on-strong` (words on `--strong`), `--page`, `--good`, `--bad`. The background is the page of Regular Staff until you set one.
- Plain buttons, fields, folds (`<details>`) and tables already have the look of Regular Staff. `class="main"`, `class="quiet"` and `class="danger"` are the other buttons. `panels structure schema` lists all of these parts.
- The page cannot load from the internet. Pictures that stand next to the HTML file go with it.
