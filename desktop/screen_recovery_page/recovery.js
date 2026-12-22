// This page belongs to the native shell, outside the failed screen copy.
const workspace = location.search === '?workspace';
document.querySelector('h1').textContent = workspace
  ? 'Regular Staff could not reopen the workspace'
  : 'Regular Staff could not open the update';
document.getElementById('message').textContent = workspace
  ? 'Try again to return to the last screen.'
  : 'Work stays here. Try the updated screens again.';
const retry = document.getElementById('retry');
const result = document.getElementById('result');
retry.addEventListener('click', async () => {
  retry.disabled = true;
  result.textContent = workspace ? 'Reopening the workspace…' : 'Opening the updated Regular Staff…';
  try {
    if (await window.panels.retryScreens()) return;
    result.textContent = workspace ? 'Workspace is not ready. Try again.' : 'The updated screens are not ready. Try again.';
  } catch {
    result.textContent = workspace ? 'Regular Staff could not reopen the workspace. Try again.' : 'Regular Staff could not check the updated screens. Try again.';
  }
  retry.disabled = false;
});
