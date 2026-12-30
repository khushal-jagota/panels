/**
 * GBrain keeps a deleted page for some days and refuses a new one in its place. A page that the check
 * took back must not hold its address that long, so it is emptied before it goes. Its type tells it
 * apart from a page that a person took away: that one never comes back by this way.
 */
export const TAKEN_BACK = `---
type: taken-back
title: Taken back
---

The check took this page back, so it is empty.
`;
export const IS_TAKEN_BACK = /^---\n(?:(?!---).*\n)*?type: ["']?taken-back["']?\n/m;
