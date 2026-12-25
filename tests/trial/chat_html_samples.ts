/** Invented chats for the trial of live HTML in chat. */
export type Line = { from: 'agent' | 'user'; text: string };
export type Chat = { title: string; files?: Record<string, string>; lines: (ticket: string) => Line[] };
const agent = (text: string): Line => ({ from: 'agent', text });
const user = (text: string): Line => ({ from: 'user', text });

const choices = (title: string, name: string, items: [string, string][]) => `<title>${title}</title>
<style>.c{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px}.c button{min-height:64px;padding:10px 12px;text-align:left;background:var(--fill)}.c small{display:block;margin-top:2px}</style>
<form data-answers><div class="c">
${items.map(([label, why]) => `<button name="${name}" value="${label}"><b>${label}</b><small>${why}</small></button>`).join('\n')}
</div></form>`;

const slider = `<title>Price for a team</title>
<style>.p{display:flex;justify-content:space-between;align-items:baseline}.p b{font-size:26px;letter-spacing:-.3px}</style>
<div class="p"><span id="n">8 people</span><b id="p">£96</b></div>
<input type="range" id="s" min="1" max="50" value="8" aria-label="People">
<small id="w">£12 for each person in a month</small>
<script>
const s=document.getElementById('s');
s.oninput=()=>{const n=+s.value,each=n>=30?8:n>=10?10:12;
document.getElementById('n').textContent=n+(n===1?' person':' people');
document.getElementById('p').textContent='£'+n*each;
document.getElementById('w').textContent='£'+each+' for each person in a month'};
</script>`;

const color = `<title>Button color</title>
<style>.b{height:96px;border-radius:8px;display:grid;place-items:center;background:var(--fill);margin-bottom:10px}.b span{padding:10px 20px;border-radius:99px;color:#fff;background:hsl(210 70% 45%);font-weight:600}</style>
<div class="b"><span id="t">Book a table</span></div>
<input type="range" id="h" min="0" max="360" value="210" aria-label="Color">
<script>document.getElementById('h').oninput=e=>{document.getElementById('t').style.background='hsl('+e.target.value+' 70% 45%)'};</script>`;

const form = `<title>The booking page</title>
<style>label{display:block;margin-bottom:12px}label span{display:block;margin-bottom:4px;color:var(--quiet);font-size:12.5px}input,select{width:100%}</style>
<form data-answers>
<label><span>Name of the restaurant</span><input name="Restaurant" placeholder="For example, The Oak"></label>
<label><span>Largest group</span><select name="Largest group"><option value="">Choose one</option><option>4 people</option><option>8 people</option><option>12 people</option></select></label>
<label><span>What must a guest know first?</span><input name="Guests must know" placeholder="One sentence"></label>
</form>`;

const bars = (title: string, rows: [string, number][]) => `<title>${title}</title>
<style>.r{display:grid;grid-template-columns:92px 1fr 40px;gap:10px;align-items:center;margin-bottom:8px}.r i{height:10px;border-radius:5px;background:var(--series-1)}.r b{text-align:right}</style>
${rows.map(([name, n]) => `<div class="r"><span>${name}</span><i style="width:${n}%"></i><b>${n}</b></div>`).join('\n')}`;

const report = `<title>Bookings in the autumn</title>
<h1>Bookings in the autumn</h1>
<p>An invented report, to feel a long page in a chat. Bookings grew each month, and most of the growth came from groups.</p>
${Array.from({ length: 14 }, (_, n) => `<h2>${n + 1}. Week ${n + 36}</h2>
<p>Guests made ${220 + n * 17} bookings in this week. ${n % 2 ? 'Friday was the busiest day, and Monday was quiet.' : 'Saturday was full at noon, so some guests went to another place.'} The kitchen had enough people on each day.</p>
<table><tr><th>Day</th><th>Bookings</th><th>Groups</th></tr><tr><td>Friday</td><td>${60 + n * 4}</td><td>${8 + n}</td></tr><tr><td>Saturday</td><td>${74 + n * 5}</td><td>${11 + n}</td></tr></table>`).join('\n')}`;

const wholePage = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>The Oak</title>
<style>body{margin:0;font:16px/1.6 Georgia,serif;color:#23301f;background:#f4f1e8}header{padding:72px 24px;text-align:center;background:#2f4a36;color:#f4f1e8}h1{margin:0 0 8px;font-size:44px}section{max-width:720px;margin:0 auto;padding:36px 24px}.g{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:18px}.g div{padding:18px;background:#fff;border-radius:10px}button{font:inherit;padding:10px 22px;border:0;border-radius:99px;background:#d98b3a;color:#fff}</style></head>
<body><header><h1>The Oak</h1><p>Slow food beside the river</p><button onclick="this.textContent='Table for two, 19:30'">Book a table</button></header>
<section><h2>On the menu</h2><div class="g">${['Roast beetroot', 'River trout', 'Barley and mushroom', 'Lamb shoulder', 'Pear tart', 'Oat ice cream'].map((d, n) => `<div><b>${d}</b><br>£${8 + n * 3}</div>`).join('')}</div></section>
<section><h2>How to find us</h2><p>We are ten minutes on foot from the station. Follow the river to the old mill.</p></section>
<section><h2>Opening hours</h2><p>Wednesday to Sunday, 12:00 to 22:00.</p></section></body></html>`;

const question: [string, string][] = [
  ['Morning', 'Quiet, but few guests see it'],
  ['Noon', 'Most guests, more risk'],
  ['Evening', 'The team is there to help'],
];
const talk = [
  'The first pages are ready. I checked them on a phone and on a wide screen. The text is easy to read on both.',
  'I found one slow query on the list of tables. It now takes 40 milliseconds. Before, it took almost a second.',
  'The new menu shows the prices beside the names. On a small screen the price goes under the name.',
  'Two guests asked for a way to change a booking. I wrote it down as an idea and did not start it.',
  'The test for the calendar passes again. The clock change in October was the reason that it failed.',
];

export const chats: Chat[] = [
  { title: 'One question with three choices', lines: () => [
    user('When can we open the new booking page?'),
    agent('Everything is ready. One thing is yours to choose.\n\n**When do we open the new booking page?** Press one, and it comes to me as a message.\n\n' + choices('Opening time', 'Opening time', question)),
  ] },
  { title: 'The same question in plain text', lines: () => [
    user('When can we open the new booking page?'),
    agent('Everything is ready. One thing is yours to choose.\n\n**When do we open the new booking page?**\n\n1. **Morning.** Quiet, but few guests see it.\n2. **Noon.** Most guests, more risk.\n3. **Evening.** The team is there to help.\n\nWrite the one that you want.'),
  ] },
  { title: 'Sliders for a price and color', lines: () => [
    user('What does it cost for a bigger team?'),
    agent('The price for each person goes down as the team grows. Move the slider to see it.\n\n' + slider + '\n\nThe steps are at 10 and at 30 people.'),
    user('And the color of the button?'),
    agent('Try it here.\n\n' + color + '\n\nTell me the one that you like.'),
  ] },
  { title: 'A small form', lines: () => [
    user('What do you need from me to start?'),
    agent('Three short answers are enough.\n\n' + form + '\n\nI can start as soon as I have them.'),
  ] },
  { title: 'Large pages in a chat', files: { 'the-oak.html': wholePage, 'report.html': report }, lines: (ticket) => [
    user('Show me the report, please.'),
    agent('Here is the whole report, straight in the message.\n\n' + report + '\n\nThe growth comes from groups.'),
    user('And the page for The Oak?'),
    agent(`This one is a file, with its own look.\n\n![The Oak](/files/tickets/${ticket}/artifacts/the-oak.html)\n\nPress full screen to see it large.`),
  ] },
  { title: 'A page that never loads', lines: (ticket) => [
    user('Can you show the old plan again?'),
    agent(`Here is the old plan.\n\n![The old plan](/files/tickets/${ticket}/artifacts/gone.html)\n\nIf it does not open, I can write it again.`),
  ] },
  { title: 'A long chat with many pages', files: { 'the-oak.html': wholePage }, lines: (ticket) => {
    const pages = [
      choices('Opening time', 'Opening time', question), slider,
      bars('Bookings for each day', [['Wednesday', 38], ['Thursday', 52], ['Friday', 84], ['Saturday', 97], ['Sunday', 71]]),
      form, color, report,
      bars('Guests by age', [['Under 30', 44], ['30 to 50', 78], ['Over 50', 36]]),
      choices('Photo on the first page', 'Photo', [['The river', 'Calm'], ['The kitchen', 'Busy'], ['No photo', 'Fast']]),
      `![The Oak](/files/tickets/${ticket}/artifacts/the-oak.html)`, slider,
    ];
    return pages.flatMap((page, n) => [
      user(`What is next, part ${n + 1}?`),
      agent(talk[n % 5]! + '\n\n' + talk[(n + 2) % 5]!),
      agent(`Here is part ${n + 1}.\n\n${page}\n\n${talk[(n + 1) % 5]!}`),
      agent(talk[(n + 3) % 5]! + '\n\n' + talk[(n + 4) % 5]!),
    ]);
  } },
];
