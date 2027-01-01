// What the setting for his training app may be: only an app's own link, scheme://open. Never a page, or anything a browser or
// phone runs itself. The site (moves.ts) and the check of its build (scripts/check-dist.mjs) both ask here.
const NOT_AN_APP = /^(https?|wss?|ftp|file|filesystem|blob|data|about|javascript|vbscript|view-source|intent|mailto|tel|sms):/i;
export const isTrainLink = (base: string) => /^[a-z][a-z0-9+.-]*:\/\/open$/i.test(base) && !NOT_AN_APP.test(base);
