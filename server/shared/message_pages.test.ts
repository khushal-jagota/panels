import { expect, test } from 'vitest';
import { open_html_start } from '../tickets/logic/proposal_parts/content.ts';
import { is_page, message_pages, split_message_pages, words_of_message } from './message_pages.ts';

const message = `Look:

<title>Pick</title>
<form data-answers>

<button name="Size">Small</button></form>
<script>let a = 1 < 2;</script>

Done **now**.
<b>Note</b> that this is a sentence.

\`\`\`html
<div>code</div>
\`\`\`
A link ![Plan](/files/tickets/t_a/artifacts/plan.html) in a line.
![Plan](/files/tickets/t_a/artifacts/plan.html)
![Other site](https://example.com/files/tickets/t_a/artifacts/plan.html)`;

// Risk: the home and the web app find different pages, or a page shows half its HTML while the
// message arrives. Gap: no test covered HTML in a message.
test('a message gives the same pages in the same places, and code stays code', () => {
  expect(message_pages([message])).toEqual([
    { label: 'Pick', html: expect.stringMatching(/^<title>[^]*<\/script>$/) },
    { label: 'Plan', address: '/files/tickets/t_a/artifacts/plan.html' },
  ]);
  expect(words_of_message(message)).toMatch(/^Look:\n\nPick\n\nDone \*\*now\*\*\./);
  expect(words_of_message('<div>Hello <b>you</b></div>')).toBe('Hello you');
});

test('text that arrives never shows an incomplete page and never takes a part back', () => {
  let before = '';
  const seen = new Set<string>();
  for (let end = 0; end <= message.length; end += 1) {
    const text = message.slice(0, end);
    const shown = text.slice(0, open_html_start(text));
    expect(shown.startsWith(before)).toBe(true);
    before = shown;
    for (const part of split_message_pages(shown, () => null))
      if (is_page(part) && 'html' in part.page) seen.add(part.page.html);
  }
  expect(seen.size).toBe(1);
});
