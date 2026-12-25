/** Writes one page of the docs as HTML, and all pages as one text for an AI. */
/** @typedef {import("./docs.mjs").Page} Page */

/** Each group has one character and one colour. */
/** @type {Record<string, [character: string, eyes: string, colour: string]>} */
const LOOKS = {
  "Start here": ["flare", "joy", "colour-gold"],
  "Who does what": ["centurion", "deadpan", "colour-6"],
  "How work moves": ["racer", "stern", "colour-3"],
  "Guides": ["director", "deadpan", "colour-7"],
  "How to get good work": ["wizard", "skeptic", "colour-1"],
  "Using it": ["terminal", "round", "colour-4"],
  "Your setup": ["diver", "deadpan", "colour-11"],
  "Short answers": ["press", "deadpan", "colour-9"],
  "Help": ["headphones", "joy", "colour-8"],
};
/** The word list links to almost every page, so it says nothing about one of them. */
const NO_BACK_LINK = "Word list", MOST_CARDS = 6;
const SITE = "https://regularstaff.com/docs/";
const safe = (/** @type {string} */ text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
const long = (/** @type {string} */ title) => title.length > 30 ? ' class="longer"' : title.length > 12 ? ' class="long"' : "";

/** @param {Page} page @param {Page[]} pages */
function menu(page, pages) {
  return [...new Set(pages.map(({ group }) => group))].map((group) => `<section><h2>${safe(group)}</h2>${pages.filter((one) => one.group === group)
    .map((one) => `<a href="${one.address}"${one === page ? ' aria-current="page"' : ""}>${safe(one.title)}</a>`).join("")}</section>`).join("\n");
}

export function docs_page(/** @type {Page} */ page, /** @type {Page[]} */ pages) {
  const [character, eyes, colour] = LOOKS[page.group], back = pages.filter((one) => one !== page && one.title !== NO_BACK_LINK && one.links.includes(page.title));
  const address = new URL(page.address, SITE).href, title = `${safe(page.title)} · Regular Staff docs`, line = safe(page.description);
  const brand = '<a class="brand" href="../"><img src="./logo.webp" width="30" height="30" alt="">Regular Staff</a>';
  const headings = page.sections.map(({ id, title: name }) => `<a href="#${id}">${safe(name.replace(/^\d\. /, ""))}</a>`);
  if (back.length) headings.push('<a href="#back">Pages that link here</a>');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<meta name="description" content="${line}">
<link rel="canonical" href="${address}">
<meta property="og:type" content="article">
<meta property="og:site_name" content="Regular Staff">
<meta property="og:url" content="${address}">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${line}">
<meta property="og:image" content="https://regularstaff.com/og.jpg">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="../favicon.ico" sizes="any">
<link rel="icon" href="../favicon-32.png" type="image/png" sizes="32x32">
<link rel="apple-touch-icon" href="../apple-touch-icon.png">
<link rel="alternate" type="text/plain" href="./all.txt" title="All pages as one text">
<link rel="preload" as="fetch" crossorigin href="../characters/${character}.felt">
<link rel="stylesheet" href="./docs.css">
<script src="./docs.js" defer></script>
</head>
<body style="${["deep", "rest", "lit", "fill", "light"].map((step) => `--${step}:var(--${colour}-${step})`).join(";")}">
<div class="frame"></div>
<header class="top">${brand}<button class="bars" aria-label="Pages" aria-expanded="false"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="M4 8.5h16M4 15.5h16"/></svg></button></header>
<nav class="rail" aria-label="Docs">${brand}<div class="list">
${menu(page, pages)}
</div></nav>
<main class="sheet">
<header class="cover"><div class="cols"><div class="words"><div class="crumb">${safe(page.group)}</div><h1${long(page.title)}>${safe(page.title)}</h1><canvas data-character="${character}" data-eyes="${eyes}" data-colour="${colour}" aria-hidden="true"></canvas></div></div><a class="get" href="${pages.find((one) => one.title === "Install it")?.address ?? "../"}">Get Regular Staff</a></header>
<div class="cols body"><article><div class="intro">${page.intro}</div>
${page.sections.map(({ id, title: name, html }) => `<section id="${id}"><h2>${safe(name).replace(/^(\d)\. /, '<span class="n">$1</span>')}</h2><div class="in">${html}</div></section>`).join("\n")}
${back.length ? `<section class="back" id="back"><h2>Pages that link here</h2><ul${back.length > MOST_CARDS ? ' class="many"' : ""}>${back.map((one) => `<li><a href="${one.address}"><span><b>${safe(one.title)}</b>${back.length > MOST_CARDS ? "" : `<small>${safe(one.description)}</small>`}</span></a></li>`).join("")}</ul></section>` : ""}</article>
${headings.length > 1 ? `<aside class="out"><b>On this page</b>${headings.join("")}</aside>` : ""}</div>
</main>
</body>
</html>
`;
}

export const docs_text = (/** @type {Page[]} */ pages) => `# Regular Staff docs

This text holds every page of the docs of Regular Staff. First comes a list of the pages. If you cannot read this whole text, open the address of the page that you need. Each page starts with its name and its address. When you answer from a page, give its address.

${pages.map((page) => `- ${page.title} (${new URL(page.address, SITE).href}): ${page.description}`).join("\n")}

${pages.map((page) => `---\n\n# ${page.title}\n\nAddress: ${new URL(page.address, SITE).href}\n\n${page.text}`).join("\n\n")}
`;
