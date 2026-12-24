/** What the phone is told on one morning. Shared by the app and the server, so nothing else is imported here. */
export type AlertDay = {
  /** 'YYYY-MM-DD'. */
  day: string;
  title: string;
  body?: string;
  /** The screen it opens. */
  href: string;
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DAYS = 62;

/** A screen of this app: '/…', never '//host' or another scheme. */
export const isAppPath = (href: unknown): href is string =>
  typeof href === 'string' && /^\/(?![/\\])/.test(href) && href.length <= 200;

/** `plan` as sent by the app, only the known fields and one entry a day; null when it is not one. */
export function cleanPlan(plan: unknown): AlertDay[] | null {
  if (!Array.isArray(plan) || plan.length > MAX_DAYS) return null;
  const out = new Map<string, AlertDay>();
  for (const p of plan) {
    const a = p as Partial<AlertDay> | null;
    if (!a || typeof a.day !== 'string' || !DAY.test(a.day)) return null;
    if (typeof a.title !== 'string' || !a.title || !isAppPath(a.href)) return null;
    if (a.body !== undefined && typeof a.body !== 'string') return null;
    out.set(a.day, {
      day: a.day,
      title: a.title.slice(0, 120),
      ...(a.body ? { body: a.body.slice(0, 400) } : {}),
      href: a.href,
    });
  }
  return [...out.values()];
}
