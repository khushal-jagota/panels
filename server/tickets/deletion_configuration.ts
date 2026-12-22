/** How many Workers stop at one time when a Manager goes with its Tickets. */
export const WORKERS_STOPPED_TOGETHER = 32;
/**
 * A machine that is away never proves a stop. After this time the delete gives up and its Tickets
 * take work again. With the limit for the Manager's own stop, the answer comes inside the 300 s
 * that the browser waits.
 */
export const WORKERS_STOP_LIMIT_SECONDS = 200;
