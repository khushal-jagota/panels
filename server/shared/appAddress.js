"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isAppProtocol = exports.APP_ORIGINS = exports.appOrigin = exports.EARLIEST_APP_SCHEME = exports.APP_SCHEMES = void 0;
/** The scheme of the addresses inside the apps, newest first. Earlier apps know only the last one. */
exports.APP_SCHEMES = ['regularstaff', 'panels'];
/** What an app that does not name its scheme uses. */
exports.EARLIEST_APP_SCHEME = 'panels';
/** The Mac app shows its screens at this origin. */
const appOrigin = (scheme) => `${scheme}://app`;
exports.appOrigin = appOrigin;
exports.APP_ORIGINS = exports.APP_SCHEMES.map(exports.appOrigin);
/** Whether `location.protocol` belongs to a page of the Mac app. */
const isAppProtocol = (protocol) => exports.APP_SCHEMES.some((scheme) => protocol === `${scheme}:`);
exports.isAppProtocol = isAppProtocol;
