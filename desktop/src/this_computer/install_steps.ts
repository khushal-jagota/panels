/** What the installer of a home prints as each of its steps starts, in order (`server/installation/home.ts`). */
export const HOME_INSTALL_STEPS = [
  'Unpacking.',
  'Making a place for your work.',
  'Getting ready for agents.',
  'Starting Regular Staff.',
  'Connecting this computer.',
] as const;
export type HomeInstallStep = (typeof HOME_INSTALL_STEPS)[number];

/** The home and the app have separate versions, so a line can be unknown here. The step never goes back. */
export function laterStep(now: HomeInstallStep | null, line: string): HomeInstallStep | null {
  const started = HOME_INSTALL_STEPS.findIndex((step) => step === line);
  return started > (now === null ? -1 : HOME_INSTALL_STEPS.indexOf(now)) ? HOME_INSTALL_STEPS[started]! : now;
}
