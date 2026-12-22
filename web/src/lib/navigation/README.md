# Browser navigation

The shared view behind the sidebar, Manager and Chief lists, the Review queue and the Ticket masthead. `App.svelte` calls `provideNavigationApplication()` (`application.svelte.ts`), which creates one owner (`views/owner.ts`). Components read it with `navigationApplication()`.

The owner subscribes to `navigation` views on the page's one live socket ([live updates](../../../../docs/live-updates.md)). `contracts.ts` is maintained by hand and mirrors the server navigation contracts. The tests are `web/tests/navigation-views.test.ts` and `web/tests/navigation-application.test.ts`.
