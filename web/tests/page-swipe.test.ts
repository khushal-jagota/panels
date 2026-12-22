import { expect, it } from "vitest";
import { createSwipeGesture, swipeGoes } from "../src/lib/pageSwipe/logic/gesture";

// A scroll taken for a swipe throws the reader off the page, and a lift that is missed leaves the
// page hanging halfway. Both are decided here, from the scroll alone.
it("tells a page swipe from a scroll, and ends it as the fingers lift", () => {
  let time = 0;
  /** One gesture: steps of [deltaX, deltaY, momentum?, pause before it]. */
  function scroll(steps: [number, number, boolean?, number?][], allowed = { back: true, forward: true }, thenLift = false, changesFor = 0) {
    const seen = { begun: [] as number[], travel: 0, goes: null as boolean | null, asked: 0 };
    const gesture = createSwipeGesture({
      allows: () => { seen.asked += 1; return seen.asked > changesFor ? allowed : null; },
      begin: (direction) => { seen.begun.push(direction); },
      travel: (px) => { seen.travel = px; },
      lift: (speed) => { seen.goes = swipeGoes(seen.travel / 1000, speed); },
    });
    for (const [deltaX, deltaY, momentum = false, pause = 8] of steps) gesture.wheel({ deltaX, deltaY, momentum, time: time += pause, wheelSteps: deltaX !== 0 && deltaX % 40 === 0 });
    if (thenLift) gesture.lifted(time += 400);
    return seen;
  }
  const times = <T>(count: number, step: T): T[] => Array.from({ length: count }, () => step);

  // A quick flick goes, from the first event that runs on after the lift. The rest is ignored.
  expect(scroll([...times(8, [-25, 1] as [number, number]), [-30, 0, true], [-20, 0, true]])).toMatchObject({ begun: [-1], travel: 175, goes: true });
  // A scroll runs on only from moving fingers, so a busy moment before that event is no rest.
  expect(scroll([...times(8, [-25, 1] as [number, number]), [-30, 0, true, 120]])).toMatchObject({ goes: true });
  // A page that was busy gets the whole flick as one event, and it is still a flick.
  expect(scroll([...times(3, [-31, 0] as [number, number]), [-186, 0, false, 110], [-27, 0, true]])).toMatchObject({ travel: 248, goes: true });
  // Fingers that rest and lift have no speed: past half it goes, before half it returns.
  expect(scroll(times(60, [10, 0]), undefined, true)).toMatchObject({ begun: [1], goes: true });
  expect(scroll(times(30, [10, 0]), undefined, true)).toMatchObject({ begun: [1], goes: false });
  // Past half and on the way back as the fingers lift: the reader changed their mind.
  expect(scroll([...times(70, [-10, 0] as [number, number]), ...times(5, [12, 0] as [number, number]), [5, 0, true]])).toMatchObject({ goes: false });
  // A drift in a scroll down is no swipe, and it stays none however it goes on.
  expect(scroll([...times(4, [-3, 12] as [number, number]), ...times(20, [-30, 0] as [number, number])])).toMatchObject({ begun: [], asked: 1 });
  // A wide table with room that way keeps the whole gesture. After the lift, a new one asks again.
  expect(scroll([...times(20, [-30, 0] as [number, number]), [-9, 0, true], ...times(3, [-30, 0] as [number, number])], { back: false, forward: true })).toMatchObject({ begun: [], asked: 2 });
  // A swipe that lands while the last page still changes waits for it, and is not lost.
  expect(scroll([...times(14, [-25, 0] as [number, number]), [-30, 0, true]], undefined, false, 5)).toMatchObject({ begun: [-1], goes: true });
  // Fast fingers can move exactly as far as whole mouse wheel steps, and lose none of it.
  expect(scroll([[-6, 0], ...times(4, [-40, 0] as [number, number]), [-30, 0, true]])).toMatchObject({ begun: [-1], travel: 120, goes: true });
  // A mouse wheel turned sideways never starts a swipe.
  expect(scroll(times(20, [-40, 0]))).toMatchObject({ begun: [], asked: 0 });
  // What runs on after a scroll never starts a swipe.
  expect(scroll(times(20, [-30, 0, true]))).toMatchObject({ begun: [], asked: 0 });
});
