/** Full-screen flows (keypad, forms) that run without the bottom tab bar. */
const FULLSCREEN_PREFIXES = ['/add', '/tx', '/transfer', '/quick-add', '/settings/import'];

export const isFullscreenRoute = (pathname: string) =>
  FULLSCREEN_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));

/** Where the + button goes on a tap: entering an expense, the everyday case. */
export const ADD_HREF = '/add?type=expense';

/**
 * Screens opened with router.push (not a <Link>, so never prefetched on their
 * own): the entry flows, settings, and the money screens reached from the home
 * cards and the settings rows. The bottom bar warms them whenever the app
 * comes to the front.
 */
export const WARM_ROUTES: readonly string[] = [
  ADD_HREF,
  '/transfer',
  '/quick-add',
  '/tx',
  '/tx/edit',
  '/settings',
  '/check',
  '/holds',
  '/subscriptions',
  '/receivables',
  '/settings/principles',
  '/goals',
];
