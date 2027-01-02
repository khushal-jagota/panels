import { getContext, onDestroy, onMount, setContext } from 'svelte';
import type { ScopedNavigationOwnerState } from './owner';
import { createScopedNavigationOwner } from './views/owner';
import { navigationConfiguration } from './configuration';
import { createNavigationPresentationCache } from './presentation';
import { fromStore } from 'svelte/store';
import { connectionStatus, retryLiveSocket } from '../liveSocket';
import { noteNavigationView, savedNavigationView } from '../savedSession';

const applicationContext = Symbol('navigation application');

export function provideNavigationApplication(transport?: import("./views/transport").ViewTransport) {
  const owner = createScopedNavigationOwner({ transport, saved: savedNavigationView() });
  let state = $state.raw<ScopedNavigationOwnerState>(owner.getState());
  const unsubscribe = owner.subscribe((next) => {
    state = next;
    noteNavigationView(next.publication, next.effective?.runtimeCurrent === true);
  });
  const connection = fromStore(connectionStatus);
  const disconnected = () => connection.current === 'unreachable' || connection.current === 'offline';
  const selectors = {
    get publication(){return state.publication ?? null;},
    get records(){return state.publication?.records ?? [];},
    /** The live feed is down, so the rows that it was asked for do not come. */
    get unavailable(){return state.health!==null || disconnected();},
    get effective(){return state.effective ?? null;},
    recordsOfKind(kind:string){return state.publication?.records.filter(record=>record.kind===kind) ?? [];},
  };
  const presentationFor=createNavigationPresentationCache();
  const application = {
    owner, selectors, get state() { return state; },
    presentationFor,
    retry() {
      if (disconnected()) retryLiveSocket();
      else void owner.recover().catch(() => undefined);
    },
  };
  setContext(applicationContext, application);
  onMount(() => { void owner.start().catch(() => undefined); });
  onDestroy(() => {
    owner.dispose();
    unsubscribe();
  });
  return application;
}

export type NavigationApplication = ReturnType<typeof provideNavigationApplication>;

export function navigationApplication(): NavigationApplication | undefined {
  return getContext<NavigationApplication | undefined>(applicationContext);
}
