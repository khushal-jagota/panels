import { app, dialog } from 'electron';

export async function prepareApplicationLocation(): Promise<boolean> {
  if (process.platform !== 'darwin' || !app.isPackaged) return true;
  if (app.isInApplicationsFolder()) return true;

  const { response } = await dialog.showMessageBox({
    type: 'question',
    message: 'Move Regular Staff to Applications?',
    detail: 'Install Regular Staff in Applications for normal Mac app updates.',
    buttons: ['Move to Applications', 'Not Now'],
    defaultId: 0,
    cancelId: 1,
  });
  if (response !== 0) return true;

  try {
    return !app.moveToApplicationsFolder();
  } catch (error) {
    await dialog.showMessageBox({
      type: 'error',
      message: 'Regular Staff could not move to Applications.',
      detail: `${error instanceof Error ? error.message : String(error)}\n\nYou can quit Regular Staff and drag it into Applications from the disk image.`,
      buttons: ['Continue'],
    });
    return true;
  }
}
