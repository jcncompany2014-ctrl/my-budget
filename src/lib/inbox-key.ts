/** The secret in an auto-record address: 24–64 URL-safe characters. */
const KEY = /^[A-Za-z0-9_-]{24,64}$/;
/** `k=` as a query parameter — after `?`, `&`, or an HTML-escaped `&amp;`. */
const PARAM = /[?&;]k=([A-Za-z0-9_-]+)/;
/** Quotes and brackets a copied address can arrive wrapped in. */
const WRAP = /["'`“”‘’«»「」『』<>()[\]{}]/g;

/** Undo percent-encoding, as many layers as there are (an address inside another address). */
function decoded(s: string): string {
  let out = s;
  for (let i = 0; i < 3 && /%[0-9A-Fa-f]{2}/.test(out); i++) {
    try {
      out = decodeURIComponent(out);
    } catch {
      break;
    }
  }
  return out;
}

/**
 * The key in whatever was pasted: the whole address a Shortcut posts to
 * (`…/api/inbox?k=KEY` on any host, with other parameters or a fragment, or
 * percent-encoded), that address inside a sentence, or the bare key — quotes,
 * brackets and line breaks around it are ignored. Null when there is none.
 *
 * A bare key counts only when it is all there is: a long word inside other
 * text is far more likely a shop name than an address to switch to.
 */
export function extractInboxKey(raw: string): string | null {
  const s = decoded(raw.normalize('NFC')).replace(WRAP, ' ').trim();
  if (!s) return null;
  const m = PARAM.exec(s);
  if (m) return KEY.test(m[1]) ? m[1] : null;
  return KEY.test(s) ? s : null;
}

/** A pasted address is taken as soon as it is whole; a bare key waits for Enter. */
export function isInboxAddress(raw: string): boolean {
  return PARAM.test(decoded(raw)) && extractInboxKey(raw) !== null;
}
