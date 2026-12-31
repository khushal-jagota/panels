const FOLD = ':is(details.sp-fold, html[data-regular-staff-parts] details:where(:not([class], [style], :has(> summary:is([class], [style])))))';
const APP_FOLD = 'html details.sp-fold';

/** The app draws only its own folding rows. The other half of the selector is for HTML in the sealed frame, which takes
 * the file as text. In the app that half makes each change of a class or a style restyle everything inside the element.
 * @returns {import("vite").Plugin}
 */
export function appFold() {
  return {
    name: 'app-fold',
    enforce: 'pre',
    transform(code, id) {
      if (!id.endsWith('/proposalCard/fold.css')) return;
      if (!code.includes(FOLD)) this.error('fold.css no longer starts with the selector that app-fold.mjs replaces.');
      return code.replace(FOLD, APP_FOLD);
    }
  };
}
