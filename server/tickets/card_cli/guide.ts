/** What `panels structure schema` prints. An author reads only this before the first structure. */
export const STRUCTURE_EXAMPLE = {
  structure: [
    {
      id: 'pick',
      kind: 'text',
      label: 'My pick',
      guidance: 'Which flat you would take, and the one reason.',
      max_characters: 240,
    },
    {
      id: 'flats',
      kind: 'items',
      label: 'Flats',
      guidance: 'The best flats, best first.',
      min: 1,
      max: 3,
      parts: [
        { id: 'name', kind: 'text', label: 'Flat', guidance: 'The street.', max_characters: 40 },
        { id: 'rent', kind: 'number', unit: '€', label: 'Rent', guidance: 'Per month.' },
      ],
    },
  ],
  design: { layout: ['flats', { part: 'pick', label: false }] },
};

const HOW_TO_WRITE = `A structure says what a proposal holds. A design says how its card looks. Both are optional keys on a Stage.
A Stage with no structure takes anything: text, pictures, films and HTML, in any mix, as one text.
One part of the kind text makes a Stage that takes words and Markdown links only. One text needs no === line.
A structure with no design gets the standard look, which is good for most work.

{
  "structure": [PART, ...],
  "design": DESIGN
}

PART, in the order that the agent writes them:
  id         Short name, for example "reason". Letters, digits, "_" and "-".
  kind       text | number | choice | table | images | file | html | items | anything | draft
  label      What the reader sees above the part.
  guidance   One or two sentences for the agent: what goes here, and what makes it good.
  optional   true if the agent can leave the part out. An empty part takes no space on the card.
  and, for some kinds only:
  max_characters   for text.   Optional. A longer text is refused.
  unit             for number. Optional. "$", "%" or a word such as "minutes".
  options          for choice. The allowed answers.
  columns          for table.  The column names. Two to four read best on a phone, where long cells stand below each other.
  min, max         for images and items. Optional. How many.
  parts            for items.  The parts that each item has. Use items for things of the same sort that the reader
                   compares: three flats, four options, five candidates. The agent fills the same parts for each one.
text holds words and Markdown links, and nothing else. anything holds text with pictures, films and HTML between the
words. It cannot stand inside items or in a design of your own HTML.
images become a row to swipe. html is any HTML from the agent, live in the card. It is sealed: it cannot act on
Regular Staff, and it forgets what the reader did when the card
closes, except the answers in a <form data-answers>, which go to the agent with the decision. It loads other files over https only, it sends no form,
and a link in it opens another site only.
draft is an email that the User sends from the proposal. Only the author of a Stage can ask for it, and not a card for one
proposal. It is the last part of its Stage. Text, numbers, choices, tables,
pictures, files and items can stand before it. html and anything cannot, also not inside items, because an answer on the
card changes nothing in the email. Such a Stage has no design of its own, and only the User reviews it. The agent files the ID of an email that it
saved with panels service draft.
Two parts can have the same kind. Limits are for text that must stay short, not for all text.
Example:
${JSON.stringify(STRUCTURE_EXAMPLE)}

THE STANDARD LOOK
  Parts stand in order. The first part leads: a choice is large, a text is larger. The text after a leading choice joins it.
  Items with pictures become cards to swipe. Items without pictures stand below each other. The first text of an item is its title.
  Neighbouring numbers and choices share one row. Each other part has its label above it.

A Stage with no structure and no design has no look of its own. Its Worker designs the card of each proposal that the User
reviews, and brings the parts. "design": {"by": "worker"} asks for this whoever reviews, also on a Stage with parts.

DESIGN 1, arrange the standard parts:
  {"layout": [ITEM, ...]}
  ITEM is a part id, or one of:
    {"part": "screens", "as": "grid"}          images: strip (default) | grid. items: strip | stack
    {"part": "reason", "label": false}         hide the label, or give another one
    {"columns": ["demo", ["reason", "risk"]]}  side by side on a wide screen, stacked on a phone
    {"fold": "Details", "parts": ["log"]}      closed until the reader opens it
  Parts that you do not name come last, in order.

DESIGN 2, draw the card yourself:
  {"html": "@card.html"}      a file beside your JSON. Pictures beside it go into it. In it:
    {{reason}}                              the value of a part, as plain text
    {{#risk}} ... {{/risk}}                 only if the part is filled
    {{^risk}} ... {{/risk}}                 only if it is empty
    {{#rows}} {{Name}} {{Cost}} {{/rows}}   once for each table row, by column name
    {{#screens}} <img src="{{file}}"> {{caption}} {{/screens}}   once for each picture
    {{#flats}} {{name}} {{rent}} {{#photo}}<img src="{{file}}">{{/photo}} {{/flats}}   once for each item
    {{number}}                              inside a row, picture or item: 1, 2, 3
    <part name="demo"></part>               a part in its standard look, for example an html part. Its label is not in it.
  The section of a table shows each column that has words, and each picture shows its caption. An alt text does not count.
  Plain h1, h2, p, small, table, button, input and select already look like Regular Staff. Write them plain. Add CSS only for
  what they cannot do. The card is the frame: put no box, border, band or shadow around your content or around a part,
  no outer padding and no page background. Give each kind of content its own size: one thing large, the text at 14px,
  labels in small. A large number always has its label above it: <small>Visitors each day</small><h1>1,240</h1>.
  Start everything at the left edge. Set widths only for columns, not for text, controls and tables. Parts beside each
  other have no space of their own, so give the columns a gap.
  Separate with space. A hairline is only for a list.
  Colours, which follow light and dark: var(--strong) for what matters most, var(--text), var(--quiet), var(--line) for a
  hairline, var(--fill) behind a chosen item, var(--good) and var(--bad) for a result, var(--series-1) to var(--series-4)
  in a chart. A picture of a real thing, such as a shop sign, has its own colours. Set all of them.
  Make it work at 340 pixels wide, and use the space when it is 720 pixels wide.
  Scripts work. A mark cannot stand in a script or in onclick: put it in data-value="{{reason}}" and read that attribute
  there. Other files load over https only, and no form is sent. A link opens another site or a file on the card.
  The note field, Send back and Approve stay outside your design. The limit is 100 KB.`;

/** One taste for both ways to design a card. */
const TASTE = `WHAT MAKES A CARD GOOD
  The reader decides from this card in a few seconds, often on a phone. Help with the decision, and stop there.
  1. One thing leads: what you ask the reader to accept, in one plain sentence. Everything else is smaller.
  2. Let the content give the form. Options that compete are the columns of one table, and each fact is a row with
     its name once, also on a phone. More than three options: they are the rows, with two or three facts.
     A change shows before and after. A result shows its number, what the number means, and a chart only if the
     shape of the data matters. A sequence of steps is a list. If no form fits, use the standard look.
  3. Leave out. A fact that is the same for all options, or that changes nothing for the decision, goes. Say what is
     equal in one sentence, or not at all. Write numbers short: 1,180 €, 48 m². No title that repeats the Ticket, no icons, no badges, no small capitals, no words about the card
     itself, no middle dot between two texts. Do not say a thing twice.
  4. Space groups things. Use no boxes, no lines between sections and no filled bands.
  5. Colour has a meaning or is not there: good, bad, or a series in a chart. Never one for decoration. A date or a
     risk is not "bad": words say it. Mark your pick with var(--strong) and weight, not with a filled band.
  6. The words of the proposal are in the parts. The design adds short labels only, so that the text stays complete
     without it.
  7. Put the proof beside the claim: the picture beside the change, the source beside the number.
  8. If the reader can choose, let them press the choice. Put <form data-answers> in the design with one button for each
     option, for example {{#options}}<button name="Take" value="{{name}}">{{name}}</button>{{/options}}. Give the
     buttons an edge of 1px var(--line), so that they look like buttons. Say what an approval without a press means.
  Then look at each picture and ask: what do I see first, and is it the decision? What can go? Does the phone still
  have the same order? Correct the design until the answers are good. Two rounds are normal.`;

const FOR_A_STAGE = `ONE LOOK FOR A STAGE
  Each later proposal of the Stage uses it, so it must fit content that you have not seen. Take this as its own work:
  1. Read the last approved results of the Stage: panels ticket list --all --worker-type NAME, then panels ticket show ID RESULT.
     Take three that differ: a short one, a long one, and one with something missing or bad.
  2. Name what the reader decides from them each time. Make a part for each thing that comes back. What comes only
     sometimes is optional. Free words go in one text part, not in ten small ones.
  3. Write each of the three results again as a filing, in files such as one.txt, with the === lines.
  4. Draw the card and run structure preview with each file. Correct the design until all three are good. A long name,
     a missing part and one item more must not break it.
  5. Show the User the pictures of all three. Save after a yes.

COMMANDS
  panels structure preview --input-json shape.json --out DIR [--content filing.txt]
      Checks the file. Draws the card on web and phone, light and dark. Prints what the agent will read.
      Without --content it fills the parts with sample content.
  panels ticket create --input-json ticket.json
      Put "structure" and "design" on any Stage of a custom workflow.
  panels worker-type show NAME --out DIR
      Start here to change the card of a saved Worker type. NAME.json holds the "structure" and the "design" that each
      Stage has now, and each HTML design is a file beside it. Copy both keys of your Stage to shape.json, in that folder.
  panels structure save --worker-type NAME --stage STAGE --input-json shape.json
      Puts shape.json in place of both keys of that Stage. If shape.json has no design, the Stage loses the one that it had.
      New Tickets get the new card. Existing Tickets keep what they have.
      First show the User the images and say what changes. Save only after the User says yes. If the file changes
      after that yes, ask again.`;

const FOR_ONE_PROPOSAL = `THE LOOK OF YOUR OWN PROPOSAL
  1. Write the words as a filing in filing.txt, with a === line above each part. Pictures and pages are in artifacts/.
  2. Write card.json with "structure" and "design". If your Stage has parts already, write only "design".
     The design is for this one proposal, so it can use what is special in it.
  3. panels structure preview --input-json card.json --content filing.txt --out DIR
     draws web and phone, light and dark. Open the pictures and correct the design. Nothing is filed.
  4. panels ticket propose --card card.json --body-file filing.txt
     files the words and the look together. It refuses a design that does not show a part that has words.
  After Send back, your parts and your design are still there. File only the parts that change, and send --card
  again only if the look changes. "design": null in it gives the standard look. A text without === lines and without
  --card takes the place of everything.`;

export const card_guide = (what: 'stage' | 'proposal'): string =>
  [HOW_TO_WRITE, TASTE, what === 'stage' ? FOR_A_STAGE : FOR_ONE_PROPOSAL].join('\n\n');
