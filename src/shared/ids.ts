/** Canvas ids name files and URL segments, so they follow the board id rule. A leaf module: validate and canvas both need it. */
export const CANVAS_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** Board ids name files and URL segments, so they follow the same rule as canvas ids. */
export const BOARD_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** The longest board id `BOARD_ID` allows. */
export const BOARD_ID_MAX = 63;

/**
 * A name as an id: lower case, runs of anything but letters and digits as one "-", at most 55 characters, so a
 * `-<n>` suffix still fits the 63 of an id; `fallback` for a name with no letters or digits.
 */
export const slugOf = (name: string, fallback: string): string =>
  name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 55)
    .replace(/-$/, '') || fallback;

/** The `newId` of a replay: logged commands are resolved, so none may need an id. */
export function noNewId(): never {
  throw new Error('resolved command needs no ids');
}

/** The shape of a user id on an access list (board admins and editors, canvas admins); it follows the area id rule. */
export const USER_ID = /^[A-Za-z0-9_-]{1,64}$/;
