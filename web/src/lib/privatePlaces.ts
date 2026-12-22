/** Where the app shows or takes a secret: a key request's form, a backend sign-in and a machine's
 *  join steps. Anything that keeps a page's content or its fields leaves these out. A new screen
 *  with a secret adds itself here, or marks the field with `private-input`. */
export const PRIVATE_PLACES = "[data-credential-request] form, [data-backend-sign-in], [data-join-grant], .private-input, input[type='password']";
