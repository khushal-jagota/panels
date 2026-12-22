export const ARRIVING = '.arriving-files';
export const EARLIER_FILES = 'earlier-files';
/** The words for the new Worker and the person, until a Worker has them. */
export const ARRIVAL_NOTICE = '.arrival-notice';
/** The move whose files are here. A Worker start and a command run of one move both ask for them. */
export const ARRIVED_MOVE = '.arrived-move';
/** What an arrival keeps in the folder for itself. It never goes to another machine. */
export const ARRIVAL_NAMES: readonly string[] = [
  ARRIVING,
  EARLIER_FILES,
  ARRIVAL_NOTICE,
  ARRIVED_MOVE,
  ARRIVED_MOVE + '-next',
];
/** A Mac takes "Earlier-Files" and "earlier-files" for one name. */
export function is_arrival_name(name: string): boolean {
  return ARRIVAL_NAMES.includes(name.toLowerCase());
}
