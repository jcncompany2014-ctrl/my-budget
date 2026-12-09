import type { Transaction } from '@/lib/types';

/**
 * 다짐 — staying away from betting and crypto exchanges. One matcher for
 * home's 돈의 골격 and the monthly 돈 점검, so both count the same rows.
 *
 * Shop names only, each specific enough on its own: a bare '토토' is a common
 * dog's name (토토 애견미용, 토토로 키즈카페), so only 스포츠토토 and the
 * official betting site count; 코인노래방 or a 경정비 shop are never caught.
 */
export const PLEDGE_MERCHANT =
  /스포츠\s?토토|betman|베트맨|배트맨|마사회|렛츠런|경마|경륜|카지노|강원랜드|바카라|파워볼|업비트|upbit|두나무|빗썸|bithumb|코인원|coinone|코빗|korbit|고팍스|gopax|바이낸스|binance|바이비트|bybit|비트겟|bitget/i;

/**
 * The matched shop keyword of a personal money-out row at a betting or
 * crypto shop ('업비트', 'upbit' …), lower-cased; null for any other row. The
 * business ledger never counts: the 다짐 is personal.
 */
export function pledgeKeyword(
  t: Pick<Transaction, 'amount' | 'merchant' | 'scope'>,
): string | null {
  if (!(t.amount < 0) || (t.scope ?? 'personal') !== 'personal') return null;
  const m = PLEDGE_MERCHANT.exec(t.merchant ?? '');
  return m ? m[0].toLowerCase() : null;
}
