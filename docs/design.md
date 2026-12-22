# Design

Regular Staff's interface is meant to feel like a quiet desktop: near-black surfaces or warm paper, almost no chrome, and content that is the thing itself. [`DESIGN.md`](../DESIGN.md) holds the principles and `assets/tokens.css` the values. This page says where screens are assembled.

## The page kit

Screens are built from a small shared kit in `web/src/components/`: `ScreenHeader`, `ListRow`, `Disclosure`, `SkeletonRegion`, `Button` and `StageMark`. Some screens add layout rules in `assets/app.css`, keyed by a `data-screen` name. Chief and Manager pages use a separate kit for their documents in `web/src/components/pageKit/`.

## The Stage

Every wide page, in a browser and in the desktop app, stands in one frame: the sidebar beside one inset page, on a darker ground that can take the color of a Manager or the Chief. The page has a top line, the title and the body, with the conversation opening from the bottom. The icons of the sidebar never leave the window: a card with too much content scrolls inside. A phone keeps a bottom bar instead. The code is in `web/src/components/stage/` and `web/src/lib/stage/`.

## Keys

The web app and the desktop app answer the same keys, from one table: `web/src/lib/keyboard/shortcuts.ts`. The command menu (⌘K), the shortcut sheet (? or ⌘/), tooltips and key caps read from it. On Windows and Linux, Ctrl takes the place of ⌘.

## The head of a work page

Ticket, Manager and Chief pages open the same way: a line that says where the page lives, with a ••• menu for its actions, then the title, the recap and the ask for a new recap. The code is in `web/src/components/pageHeader/`.

## The conversation is the strictest screen

A conversation has three stops, Focus, Team and Full, which are a lens on one transcript. One server rule decides what Focus and Team hold, for the web and the iPhone ([Conversations](conversations.md)). Other screens borrow the conversation's rules, so it is the best place to see a violation. Its components are in `web/src/components/conversation/`, and its `--cv-*` tokens are in `assets/tokens.css`.

## Motion

Moves use named timings, not their own durations or curves ([`DESIGN.md`](../DESIGN.md), "Motion"). The web engine is `web/src/lib/motion/`. Its `timings.ts` is copied into `tokens.css` by `web/scripts/write-timing-tokens.ts`. The iPhone timings are in `ios/Panels/Core/Theme/PanelsTiming.swift`.
