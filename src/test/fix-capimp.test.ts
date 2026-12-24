import { describe, expect, it } from 'vitest';
import { notificationTwin } from '@/lib/dup-guard';
import {
  type ImportContext,
  type InboxItem,
  type InboxLogEntry,
  planImport,
} from '@/lib/inbox-import';
import { KEYS } from '@/lib/storage-keys';
import type { Account, Transaction } from '@/lib/types';

/**
 * Card-notice import: one charge is one row, however many notices announce it,
 * whoever recorded it first (a hand entry, a 정기결제 the app posted, another
 * notice), and a 승인취소 takes back exactly that charge.
 */

const acc = (over: Partial<Account>): Account => ({
  id: 'x',
  name: 'x',
  bank: '',
  type: 'bank',
  balance: 0,
  color: '#000',
  scope: 'personal',
  ...over,
});

const main = acc({ id: 'main', name: '주거래', bank: '토스뱅크', main: true });
const shinhan = acc({
  id: 'shinhan',
  name: '신한카드',
  bank: '신한카드',
  type: 'card',
  last4: '1234',
});
const amex = acc({
  id: 'amex',
  name: '아멕스카드',
  bank: '현대카드',
  type: 'card',
  cards: [{ issuer: '현대카드', last4: '5678' }],
});
const kb = acc({ id: 'kb', name: '국민은행', bank: 'KB국민은행' });
const cash = acc({ id: 'cash', name: '지갑', type: 'cash' });

function ctx(over: Partial<ImportContext> = {}): ImportContext {
  return {
    accounts: [main, shinhan, amex, kb, cash],
    history: [],
    rules: [],
    customCategories: [],
    fxRate: () => null,
    ...over,
  };
}

let seq = 0;
const item = (text: string, at: Date): InboxItem => ({
  id: `q${seq++}-0000abcd`,
  text,
  at: at.toISOString(),
});
/** Local time on a day of November 2026. */
const day = (d: number, h: number, m = 0, s = 0) => new Date(2026, 10, d, h, m, s);
/** A row typed on /add at `saved`: its id carries the moment it was saved. */
const typed = (saved: Date, over: Partial<Transaction> = {}): Transaction => ({
  id: `tn${saved.getTime().toString(36)}`,
  date: saved.toISOString(),
  amount: -4_500,
  cat: 'cafe',
  merchant: '스타벅스',
  acc: 'shinhan',
  scope: 'personal',
  ...over,
});
const statuses = (p: { log: InboxLogEntry[] }) => p.log.map((l) => l.status);
const claimedBy = (log: InboxLogEntry[]) =>
  log.flatMap((e) => (e.status === 'duplicate' && e.txId ? [e.txId] : []));
const usd = (rate: number) => (c: string) => (c === 'USD' ? rate : null);

const SHINHAN_4500 =
  '[Web발신]\n신한카드(1234)승인 홍*동 4,500원(일시불)11/08 14:23 스타벅스 역삼점';

describe('fix-capimp C00 — charges typed by hand while their notices waited on the server', () => {
  it('a row typed that evening is the charge the queued notice announces', () => {
    const hand = typed(day(8, 19, 30));
    const plan = planImport([item(SHINHAN_4500, day(8, 14, 24))], ctx({ history: [hand] }));
    expect(plan.add).toEqual([]);
    expect(plan.log[0]).toMatchObject({ status: 'duplicate', txId: hand.id });
  });

  it('so is a "어제 …" quick entry typed the next morning', () => {
    const saved = day(9, 8, 10);
    const hand = typed(saved, {
      id: `tn-${saved.getTime().toString(36)}`,
      date: day(8, 8, 10).toISOString(),
    });
    const plan = planImport([item(SHINHAN_4500, day(8, 14, 24))], ctx({ history: [hand] }));
    expect(plan.log[0]).toMatchObject({ status: 'duplicate', txId: hand.id });
  });

  it('within an hour either way it is the same purchase, whatever it was called', () => {
    const hand = typed(day(8, 15, 13), { merchant: '커피' });
    const plan = planImport([item(SHINHAN_4500, day(8, 14, 24))], ctx({ history: [hand] }));
    expect(plan.log[0]).toMatchObject({ status: 'duplicate', txId: hand.id });
  });

  it('a cash purchase written down before the card notice existed stays its own purchase', () => {
    const hand = typed(day(8, 9, 0), { acc: 'cash' });
    const plan = planImport(
      [
        item(
          '[Web발신]\n신한카드(1234)승인 홍*동 4,500원(일시불)11/08 15:00 스타벅스 역삼점',
          day(8, 15, 1),
        ),
      ],
      ctx({ history: [hand] }),
    );
    expect(statuses(plan)).toEqual(['added']);
  });

  it('a typed row at another shop that day is not the charge', () => {
    const hand = typed(day(8, 19, 30), { merchant: '이디야' });
    const plan = planImport([item(SHINHAN_4500, day(8, 14, 24))], ctx({ history: [hand] }));
    expect(statuses(plan)).toEqual(['added']);
  });

  it('one typed row answers for one notice', () => {
    const hand = typed(day(8, 19, 30));
    const plan = planImport(
      [
        item(SHINHAN_4500, day(8, 14, 24)),
        item(
          '[Web발신]\n신한카드(1234)승인 홍*동 4,500원(일시불)11/08 17:10 스타벅스 역삼점',
          day(8, 17, 11),
        ),
      ],
      ctx({ history: [hand] }),
    );
    expect(statuses(plan)).toEqual(['duplicate', 'added']);
    expect(plan.add).toHaveLength(1);
  });

  it('…but the SMS and the push for that one charge are both that row', () => {
    const hand = typed(day(8, 19, 30));
    const plan = planImport(
      [
        item(SHINHAN_4500, day(8, 14, 24)),
        item('신한 SOL페이\n4,500원 결제 완료 | 스타벅스 역삼점', day(8, 14, 24, 20)),
      ],
      ctx({ history: [hand] }),
    );
    expect(plan.add).toEqual([]);
    expect(plan.log.map((l) => [l.status, l.txId])).toEqual([
      ['duplicate', hand.id],
      ['duplicate', hand.id],
    ]);
  });

  it('a row typed in the business ledger on a business card does not take a personal notice', () => {
    const biz = acc({
      id: 'bizcard',
      name: '사업자카드',
      bank: '삼성카드',
      type: 'card',
      scope: 'business',
    });
    const hand = typed(day(8, 19, 30), { acc: 'bizcard', scope: 'business', cat: 'biz_meal' });
    const plan = planImport(
      [item(SHINHAN_4500, day(8, 14, 24))],
      ctx({ accounts: [main, shinhan, amex, kb, cash, biz], history: [hand] }),
    );
    expect(statuses(plan)).toEqual(['added']);
  });
});

describe('fix-capimp C01/C40 — a 정기결제 the app posted, announced twice', () => {
  const posted: Transaction = {
    id: 'recur-2026-10-netflix',
    date: day(9, 9).toISOString(),
    amount: -17_000,
    cat: 'subs',
    merchant: '넷플릭스',
    memo: '정기결제 (자동)',
    acc: 'amex',
    scope: 'personal',
    recurring: true,
  };
  const SMS = '[Web발신]\n현대카드(5678)승인 홍*동 17,000원 일시불 11/09 12:00 NETFLIX.COM';
  const PUSH = 'NETFLIX.COM에서 17,000원 결제했어요';

  it('the SMS and the push in one pull are both the posted row', () => {
    const plan = planImport(
      [item(SMS, day(9, 12, 0, 10)), item(PUSH, day(9, 12, 0, 40))],
      ctx({ history: [posted] }),
    );
    expect(plan.add).toEqual([]);
    expect(plan.log.map((l) => [l.status, l.txId])).toEqual([
      ['duplicate', posted.id],
      ['duplicate', posted.id],
    ]);
  });

  it('…and in two pulls', () => {
    const first = planImport([item(SMS, day(9, 12, 0, 10))], ctx({ history: [posted] }));
    const later = planImport(
      [item(PUSH, day(9, 12, 1))],
      ctx({ history: [posted], log: first.log, claimed: claimedBy(first.log) }),
    );
    expect(later.add).toEqual([]);
    expect(later.log[0]).toMatchObject({ status: 'duplicate', txId: posted.id });
  });

  it('the Shortcut sending one SMS twice', () => {
    const plan = planImport(
      [item(SMS, day(9, 12, 0, 10)), item(SMS, day(9, 12, 0, 12))],
      ctx({ history: [posted] }),
    );
    expect(plan.add).toEqual([]);
    expect(statuses(plan)).toEqual(['duplicate', 'duplicate']);
  });
});

describe('fix-capimp C09 — what the app posted vs what was charged', () => {
  it('a phone bill a little off the registered amount is the posted row, now at what was charged', () => {
    const skt: Transaction = {
      id: 'recur-2026-10-skt',
      date: day(9, 9).toISOString(),
      amount: -55_000,
      cat: 'telecom',
      merchant: 'SK텔레콤',
      memo: '정기결제 (자동)',
      acc: 'kb',
      scope: 'personal',
      recurring: true,
    };
    const plan = planImport(
      [item('[KB]11/09 10:12 123***456 출금 54,870 잔액 1,000,000 SK텔레콤', day(9, 10, 13))],
      ctx({ history: [skt] }),
    );
    expect(plan.log[0]).toMatchObject({ status: 'duplicate', txId: skt.id });
    expect(plan.remove).toEqual([skt.id]);
    expect(plan.add).toEqual([{ ...skt, amount: -54_870 }]);
  });

  it('a bill far off, or a fixed price that changed, is its own charge', () => {
    const skt: Transaction = {
      id: 'recur-2026-10-skt',
      date: day(9, 9).toISOString(),
      amount: -80_000,
      cat: 'telecom',
      merchant: 'SK텔레콤',
      acc: 'kb',
      scope: 'personal',
      recurring: true,
    };
    const far = planImport(
      [item('[KB]11/09 10:12 123***456 출금 54,870 잔액 1,000,000 SK텔레콤', day(9, 10, 13))],
      ctx({ history: [skt] }),
    );
    expect(statuses(far)).toEqual(['added']);

    const netflix: Transaction = {
      id: 'recur-2026-10-netflix',
      date: day(9, 9).toISOString(),
      amount: -13_500,
      cat: 'subs',
      merchant: '넷플릭스',
      acc: 'amex',
      scope: 'personal',
      recurring: true,
    };
    const priced = planImport(
      [
        item(
          '[Web발신]\n현대카드(5678)승인 홍*동 17,000원 일시불 11/09 12:00 NETFLIX.COM',
          day(9, 12, 1),
        ),
      ],
      ctx({ history: [netflix] }),
    );
    expect(statuses(priced)).toEqual(['added']);
  });

  it('a dollar item posted at one rate is its notice converted at another', () => {
    const claude: Transaction = {
      id: 'recur-2026-10-claude',
      date: day(9, 9).toISOString(),
      amount: -28_000,
      cat: 'subs',
      merchant: 'Claude',
      memo: 'USD 20 (환율 추정)',
      acc: 'amex',
      scope: 'personal',
      recurring: true,
      fxAmount: 20,
      fxCurrency: 'USD',
    };
    const plan = planImport(
      [
        item(
          '[Web발신]\n현대카드(5678)해외승인 홍*동 USD 20.00 11/09 12:00 ANTHROPIC',
          day(9, 12, 1),
        ),
      ],
      ctx({ history: [claude], fxRate: usd(1_468.5) }),
    );
    expect(plan.log[0]).toMatchObject({ status: 'duplicate', txId: claude.id });
    expect(plan.remove).toEqual([claude.id]);
    expect(plan.add).toEqual([{ ...claude, amount: -29_370, memo: 'USD 20' }]);
  });

  it('a loan payment the app posted is the bank’s withdrawal for it', () => {
    const interest: Transaction = {
      id: 'loan-2026-10-home',
      date: day(9, 9).toISOString(),
      amount: -250_000,
      cat: 'loan_payment',
      merchant: '주택담보대출',
      memo: '이자 (자동)',
      acc: 'kb',
      scope: 'personal',
      recurring: true,
    };
    const principal: Transaction = {
      ...interest,
      id: 'loan-2026-10-home-p',
      amount: -500_000,
      cat: 'loan_principal',
      memo: '원금 상환 (자동)',
    };
    const plan = planImport(
      [item('[KB]11/09 10:00 123***456 출금 750,000 잔액 1,000,000 주택담보대출', day(9, 10, 1))],
      ctx({ history: [interest, principal] }),
    );
    expect(plan.add).toEqual([]);
    expect(plan.remove).toEqual([]);
    expect(plan.log[0]).toMatchObject({ status: 'duplicate', txId: interest.id });
  });
});

describe('fix-capimp C10 — 사업 대납 rows and their card notices', () => {
  const HYUNDAI = '[Web발신]\n현대카드(5678)승인 홍*동 18,900원 일시불 11/08 19:21 쿠팡이츠';
  const due = typed(day(8, 19, 23), {
    amount: -18_900,
    merchant: '쿠팡이츠',
    acc: 'amex',
    scope: 'business',
    cat: 'biz_meal',
    reimburse: 'due',
  });

  it('a purchase typed as 사업 대납 is the purchase its card notice announces', () => {
    const plan = planImport([item(HYUNDAI, day(8, 19, 22))], ctx({ history: [due] }));
    expect(plan.add).toEqual([]);
    expect(plan.log[0]).toMatchObject({ status: 'duplicate', txId: due.id });
  });

  it('…also when the notice names no card and lands on the main account', () => {
    const plan = planImport(
      [item('쿠팡이츠에서 18,900원 결제했어요', day(8, 19, 22))],
      ctx({ history: [due] }),
    );
    expect(plan.add).toEqual([]);
    expect(plan.log[0]).toMatchObject({ status: 'duplicate', txId: due.id });
  });

  it('the entry screen finds a notice row filed as 대납 for a personal draft', () => {
    const row: Transaction = {
      id: 'ntf-a',
      date: day(8, 19, 21).toISOString(),
      amount: -18_900,
      cat: 'biz_meal',
      merchant: '쿠팡이츠',
      acc: 'amex',
      scope: 'business',
      reimburse: 'due',
      source: 'notification',
    };
    const draft = { amount: -18_900, date: day(8, 19, 30).toISOString() };
    expect(notificationTwin([row], { ...draft, scope: 'personal' })?.id).toBe('ntf-a');
  });

  it('a draft on the same account finds that account’s notice row in either ledger', () => {
    const row: Transaction = {
      id: 'ntf-b',
      date: day(8, 19, 21).toISOString(),
      amount: -18_900,
      cat: 'food',
      merchant: '쿠팡이츠',
      acc: 'amex',
      scope: 'personal',
      source: 'notification',
    };
    const draft = {
      amount: -18_900,
      date: day(8, 19, 30).toISOString(),
      scope: 'business' as const,
    };
    expect(notificationTwin([row], { ...draft, acc: 'amex' })?.id).toBe('ntf-b');
    expect(notificationTwin([row], { ...draft, acc: 'bizcard' })).toBeUndefined();
    expect(notificationTwin([row], draft)).toBeUndefined();
  });

  it('a draft dated from the calendar looks at that whole day', () => {
    const row: Transaction = {
      id: 'ntf-c',
      date: day(8, 12, 10).toISOString(),
      amount: -12_000,
      cat: 'food',
      merchant: '김밥천국',
      acc: 'shinhan',
      scope: 'personal',
      source: 'notification',
    };
    const draft = { amount: -12_000, scope: 'personal' as const };
    expect(
      notificationTwin([row], { ...draft, date: day(8, 21, 40).toISOString(), backdated: true })
        ?.id,
    ).toBe('ntf-c');
    expect(
      notificationTwin([row], { ...draft, date: day(9, 12, 10).toISOString(), backdated: true }),
    ).toBeUndefined();
    expect(notificationTwin([row], { ...draft, date: day(8, 21, 40).toISOString() })).toBe(
      undefined,
    );
  });
});

describe('fix-capimp C13 — a row moved to its card stays visible to the rest of the pull', () => {
  const saved: Transaction = {
    id: 'ntf-first',
    date: day(8, 14, 23, 5).toISOString(),
    amount: -5_600,
    cat: 'cafe',
    merchant: '스타벅스',
    acc: 'main',
    scope: 'personal',
    source: 'notification',
  };
  const SMS = '[Web발신]\n신한카드(1234)승인 홍*동 5,600원(일시불)11/08 14:23 스타벅스코리아';

  it('the SMS moves it, and the push for the same charge is that row', () => {
    const plan = planImport(
      [
        item(SMS, day(8, 14, 23, 50)),
        item('신한 SOL페이\n5,600원 결제 완료 | 스타벅스코리아', day(8, 14, 24, 10)),
      ],
      ctx({ history: [saved] }),
    );
    expect(plan.add).toEqual([{ ...saved, acc: 'shinhan' }]);
    expect(plan.remove).toEqual(['ntf-first']);
    expect(statuses(plan)).toEqual(['duplicate', 'duplicate']);
  });

  it('a 승인취소 in the same pull takes the moved row, and can be undone', () => {
    const plan = planImport(
      [
        item(SMS, day(8, 14, 23, 50)),
        item(
          '[Web발신]\n신한카드(1234)승인취소 홍*동 5,600원(일시불)11/08 14:40 스타벅스코리아',
          day(8, 14, 41),
        ),
      ],
      ctx({ history: [saved] }),
    );
    expect(plan.add).toEqual([]);
    expect(plan.remove).toEqual(['ntf-first']);
    expect(statuses(plan)).toEqual(['duplicate', 'cancelled']);
    expect(plan.log[1].removed?.[0]).toMatchObject({ id: 'ntf-first', acc: 'shinhan' });
  });
});

describe('fix-capimp C17 — a 승인취소 finds its charge under another spelling', () => {
  it('a posted 넷플릭스 row is cancelled by a NETFLIX.COM notice', () => {
    const posted: Transaction = {
      id: 'recur-2026-10-netflix',
      date: day(9, 9).toISOString(),
      amount: -17_000,
      cat: 'subs',
      merchant: '넷플릭스',
      acc: 'amex',
      scope: 'personal',
      recurring: true,
    };
    const first = planImport(
      [
        item(
          '[Web발신]\n현대카드(5678)승인 홍*동 17,000원 일시불 11/09 12:00 NETFLIX.COM',
          day(9, 12, 1),
        ),
      ],
      ctx({ history: [posted] }),
    );
    const plan = planImport(
      [
        item(
          '[Web발신]\n현대카드(5678)승인취소 홍*동 17,000원 일시불 11/12 10:00 NETFLIX.COM',
          day(12, 10, 1),
        ),
      ],
      ctx({ history: [posted], log: first.log, claimed: claimedBy(first.log) }),
    );
    expect(plan.add).toEqual([]);
    expect(plan.remove).toEqual([posted.id]);
    expect(plan.log[0]).toMatchObject({ status: 'cancelled', txId: posted.id });
  });

  it('a hand row its approval was matched to is cancelled, whatever it was called', () => {
    const lunch = typed(day(8, 12, 15), { amount: -12_000, merchant: '점심', cat: 'food' });
    const first = planImport(
      [
        item(
          '[Web발신]\n신한카드(1234)승인 홍*동 12,000원(일시불)11/08 12:10 김밥천국 역삼점',
          day(8, 12, 11),
        ),
      ],
      ctx({ history: [lunch] }),
    );
    expect(first.log[0]).toMatchObject({ status: 'duplicate', txId: lunch.id });
    const plan = planImport(
      [
        item(
          '[Web발신]\n신한카드(1234)승인취소 홍*동 12,000원(일시불)11/08 15:00 김밥천국 역삼점',
          day(8, 15, 1),
        ),
      ],
      ctx({ history: [lunch], log: first.log, claimed: claimedBy(first.log) }),
    );
    expect(plan.remove).toEqual([lunch.id]);
    expect(plan.log[0]).toMatchObject({ status: 'cancelled', txId: lunch.id });
  });

  const one = [main, acc({ id: 'amex', name: '아멕스카드', bank: '현대카드', type: 'card' })];
  const CANCEL = '[Web발신]\n현대카드 승인취소 홍*동 5,600원 일시불 11/08 14:40 스타벅스코리아';

  it('a wallet row named in English is cancelled by the card’s Korean name', () => {
    const wallet: Transaction = {
      id: 'ntf-wallet',
      date: day(8, 14, 23).toISOString(),
      amount: -5_600,
      cat: 'cafe',
      merchant: 'STARBUCKS',
      acc: 'amex',
      scope: 'personal',
      source: 'notification',
    };
    const plan = planImport(
      [item(CANCEL, day(8, 14, 41))],
      ctx({ accounts: one, history: [wallet] }),
    );
    expect(plan.remove).toEqual(['ntf-wallet']);
    expect(statuses(plan)).toEqual(['cancelled']);
  });

  it('a row of that amount at another shop stays; the cancel waits for the user', () => {
    const other: Transaction = {
      id: 'ntf-other',
      date: day(8, 14, 23).toISOString(),
      amount: -5_600,
      cat: 'cafe',
      merchant: '이디야',
      acc: 'amex',
      scope: 'personal',
      source: 'notification',
    };
    const plan = planImport(
      [item(CANCEL, day(8, 14, 41))],
      ctx({ accounts: one, history: [other] }),
    );
    expect(plan.remove).toEqual([]);
    expect(plan.add).toEqual([]);
    expect(plan.log[0]).toMatchObject({ status: 'unparsed', reason: 'no-charge' });
  });
});

describe('fix-capimp C43 — a 승인취소 takes the charge on the card it names', () => {
  const AMEX_CANCEL =
    '[Web발신]\n현대카드(5678)승인취소 홍*동 18,900원 일시불 11/08 19:40 쿠팡이츠';
  const KB_DEBIT = 'KB국민체크(9012)승인 홍*동 18,900원 11/08 19:21 쿠팡이츠';
  const onAmex: Transaction = {
    id: 'ntf-amex',
    date: day(8, 12, 5).toISOString(),
    amount: -18_900,
    cat: 'food',
    merchant: '쿠팡이츠',
    acc: 'amex',
    scope: 'personal',
    source: 'notification',
  };

  it('not a newer charge of the same amount on another account', () => {
    const plan = planImport(
      [item(KB_DEBIT, day(8, 19, 22)), item(AMEX_CANCEL, day(8, 19, 41))],
      ctx({ history: [onAmex] }),
    );
    expect(plan.remove).toEqual(['ntf-amex']);
    expect(plan.add.map((t) => [t.acc, t.amount])).toEqual([['kb', -18_900]]);
    expect(statuses(plan)).toEqual(['added', 'cancelled']);
  });

  it('with nothing on that card, a charge on another card is left alone', () => {
    const plan = planImport(
      [item(KB_DEBIT, day(8, 19, 22)), item(AMEX_CANCEL, day(8, 19, 41))],
      ctx(),
    );
    expect(plan.add.map((t) => t.acc)).toEqual(['kb']);
    expect(plan.log[1]).toMatchObject({ status: 'unparsed', reason: 'no-charge' });
  });

  it('never a transfer leg', () => {
    const leg: Transaction = {
      id: 'tn-1-a',
      date: day(8, 12).toISOString(),
      amount: -50_000,
      cat: 'transfer',
      merchant: '카카오페이',
      acc: 'amex',
      scope: 'personal',
      transferPairId: 'xfer-1',
    };
    const plan = planImport(
      [
        item(
          '[Web발신]\n현대카드(5678)승인취소 홍*동 50,000원 일시불 11/08 19:40 카카오페이',
          day(8, 19, 41),
        ),
      ],
      ctx({ history: [leg] }),
    );
    expect(plan.remove).toEqual([]);
    expect(plan.add).toEqual([]);
  });
});

describe('fix-capimp C44/C47 — foreign notices compared in their own currency', () => {
  const charge: Transaction = {
    id: 'ntf-usd',
    date: day(9, 12).toISOString(),
    amount: -29_000,
    cat: 'subs',
    merchant: 'ANTHROPIC',
    memo: 'USD 20',
    acc: 'amex',
    scope: 'personal',
    source: 'notification',
    fxAmount: 20,
    fxCurrency: 'USD',
  };
  const USD_CANCEL = '[Web발신]\n현대카드(5678)해외승인취소 홍*동 USD 20.00 11/15 10:00 ANTHROPIC';

  it('a USD cancel a week later, at another rate, removes the charge', () => {
    const plan = planImport(
      [item(USD_CANCEL, day(15, 10, 1))],
      ctx({ history: [charge], fxRate: usd(1_470) }),
    );
    expect(plan.add).toEqual([]);
    expect(plan.remove).toEqual(['ntf-usd']);
    expect(plan.log[0]).toMatchObject({ status: 'cancelled', txId: 'ntf-usd' });
  });

  it('the same cancel arriving again in a later pull changes nothing', () => {
    const first = planImport(
      [item(USD_CANCEL, day(15, 10, 1))],
      ctx({ history: [charge], fxRate: usd(1_470) }),
    );
    const again = planImport(
      [item(USD_CANCEL, day(15, 10, 2))],
      ctx({ history: [], log: first.log, fxRate: usd(1_472) }),
    );
    expect(again.add).toEqual([]);
    expect(again.log[0].status).toBe('duplicate');
  });

  it('a USD approval seen in two pulls at two rates is one charge', () => {
    const SMS = '[Web발신]\n현대카드(5678)해외승인 홍*동 USD 20.00 11/09 12:00 ANTHROPIC';
    const first = planImport([item(SMS, day(9, 12, 1))], ctx({ fxRate: usd(1_452.3) }));
    expect(first.add[0]).toMatchObject({ amount: -29_046, fxAmount: 20, fxCurrency: 'USD' });
    const later = planImport(
      [item(SMS, day(9, 12, 2))],
      ctx({ history: first.add, log: first.log, fxRate: usd(1_455.1) }),
    );
    expect(later.add).toEqual([]);
    expect(later.log[0]).toMatchObject({ status: 'duplicate', txId: first.add[0].id });
  });

  it('a won-only row for that dollar price is cancelled too', () => {
    const typedIn = typed(day(9, 12, 5), {
      amount: -29_000,
      merchant: 'Claude',
      cat: 'subs',
      acc: 'amex',
    });
    const plan = planImport(
      [item(USD_CANCEL, day(15, 10, 1))],
      ctx({ history: [typedIn], fxRate: usd(1_470) }),
    );
    expect(plan.remove).toEqual([typedIn.id]);
  });
});

describe('fix-capimp C48 — two cards of one issuer, and a notice without digits', () => {
  const personal = acc({
    id: 'sh-p',
    name: '신한 Deep Dream',
    bank: '신한카드',
    type: 'card',
    last4: '1234',
  });
  const business = acc({
    id: 'sh-b',
    name: '신한 사업자카드',
    bank: '신한카드',
    type: 'card',
    last4: '5678',
    scope: 'business',
  });
  const DIGITLESS = '신한카드 승인 홍*동 12,500원 일시불 11/08 14:23 스타벅스';
  const BILL = '[신한카드] 홍*동님 12/14 결제예정금액 1,234,567원';

  for (const order of [
    [personal, business],
    [business, personal],
  ]) {
    it(`an approval is asked about and sits on the personal card (${order[0].id} listed first)`, () => {
      const plan = planImport(
        [item(DIGITLESS, day(8, 14, 24))],
        ctx({ accounts: [main, ...order] }),
      );
      expect(plan.add[0]).toMatchObject({ acc: 'sh-p', scope: 'personal' });
      expect(plan.log[0].card).toEqual({ issuer: '신한카드' });
      expect(plan.learn).toEqual([]);
    });

    it(`a bill goes only to the card whose payment day it is (${order[0].id} listed first)`, () => {
      const unknown = planImport([item(BILL, day(20, 9))], ctx({ accounts: [main, ...order] }));
      expect(unknown.learn).toEqual([]);
      const days = order.map((a) => ({ ...a, billingDay: a.id === 'sh-p' ? 14 : 25 }));
      const known = planImport([item(BILL, day(20, 9))], ctx({ accounts: [main, ...days] }));
      expect(known.learn).toEqual([
        {
          id: 'sh-p',
          patch: {
            announcedBill: { amount: 1_234_567, due: '2026-12-14', at: day(20, 9).toISOString() },
          },
        },
      ]);
    });
  }

  it('with one card of the issuer, the bill is that card’s', () => {
    const plan = planImport([item(BILL, day(20, 9))], ctx({ accounts: [main, personal] }));
    expect(plan.learn[0]).toMatchObject({ id: 'sh-p', patch: { billingDay: 14 } });
  });
});

describe('fix-capimp CONT0 — a bank 출금 for money moved between my own accounts', () => {
  const kbSec = acc({ id: 'kbsec', name: 'KB증권', bank: 'KB증권', type: 'investment' });

  it('is the transfer already recorded', () => {
    const out: Transaction = {
      id: 'tn-x1-a',
      date: day(8, 9, 58).toISOString(),
      amount: -1_000_000,
      cat: 'transfer',
      merchant: '→ KB증권',
      acc: 'kb',
      scope: 'personal',
      transferPairId: 'xfer-x1',
      transferTo: 'kbsec',
    };
    const back: Transaction = {
      ...out,
      id: 'tn-x1-b',
      amount: 1_000_000,
      merchant: '← 국민은행',
      acc: 'kbsec',
      transferTo: 'kb',
    };
    const plan = planImport(
      [item('[KB]11/08 10:00 123***456 스마트출금 1,000,000 잔액 4,000,000 KB증권', day(8, 10, 1))],
      ctx({ accounts: [main, kb, kbSec], history: [out, back] }),
    );
    expect(plan.add).toEqual([]);
    expect(plan.log[0]).toMatchObject({ status: 'duplicate', txId: out.id });
  });

  it('is the 적금 transfer the app posted', () => {
    const leg: Transaction = {
      id: 'recur-2026-10-saving',
      date: day(8, 9).toISOString(),
      amount: -500_000,
      cat: 'saving',
      merchant: '청년적금',
      acc: 'kb',
      scope: 'personal',
      recurring: true,
      transferPairId: 'recur-2026-10-saving',
      transferTo: 'sav',
    };
    const plan = planImport(
      [item('[KB]11/09 10:00 123***456 출금 500,000 잔액 1,000,000 청년적금', day(9, 10, 1))],
      ctx({ accounts: [main, kb], history: [leg] }),
    );
    expect(plan.add).toEqual([]);
    expect(plan.log[0]).toMatchObject({ status: 'duplicate', txId: leg.id });
  });

  it('naming one of my accounts, with nothing recorded, is written as the transfer it is', () => {
    const plan = planImport(
      [item('[KB]11/08 10:00 123***456 출금 1,000,000 잔액 4,000,000 KB증권', day(8, 10, 1))],
      ctx({ accounts: [main, kb, kbSec] }),
    );
    expect(plan.add.map((t) => [t.acc, t.amount, t.cat, t.transferTo])).toEqual([
      ['kb', -1_000_000, 'transfer', 'kbsec'],
      ['kbsec', 1_000_000, 'transfer', 'kb'],
    ]);
    expect(plan.add[0].transferPairId).toBe(plan.add[1].transferPairId);
    expect(plan.log[0]).toMatchObject({ status: 'added', txId: plan.add[0].id });
  });

  it('to a shop is still spending', () => {
    const plan = planImport(
      [item('[KB]11/08 14:23 123***456 출금 12,500 잔액 3,601,381 GS25역삼', day(8, 14, 24))],
      ctx({ accounts: [main, kb, kbSec] }),
    );
    expect(plan.add.map((t) => [t.acc, t.amount])).toEqual([['kb', -12_500]]);
  });
});

describe('fix-capimp BACKLOG — notices the log accounts for, and 체크 cards', () => {
  it('a queued notice that left no row is not planned again (a restore cleared the seen list)', () => {
    const posted: Transaction = {
      id: 'recur-2026-10-netflix',
      date: day(9, 9).toISOString(),
      amount: -17_000,
      cat: 'subs',
      merchant: '넷플릭스',
      acc: 'amex',
      scope: 'personal',
      recurring: true,
    };
    const sms = item(
      '[Web발신]\n현대카드(5678)승인 홍*동 17,000원 일시불 11/09 12:00 NETFLIX.COM',
      day(9, 12, 1),
    );
    const first = planImport([sms], ctx({ history: [posted] }));
    const again = planImport(
      [sms],
      ctx({ history: [posted], log: first.log, claimed: claimedBy(first.log) }),
    );
    expect(again.add).toEqual([]);
    expect(again.log).toEqual([]);
  });

  it('a cancellation is not applied again, so its entry keeps 되돌리기', () => {
    const charge: Transaction = {
      id: 'ntf-old',
      date: day(7, 18).toISOString(),
      amount: -12_500,
      cat: 'cafe',
      merchant: 'GS25 역삼점',
      acc: 'shinhan',
      scope: 'personal',
      source: 'notification',
    };
    const cancel = item(
      '[Web발신]\n신한카드(1234)승인취소 홍*동 12,500원(일시불)11/08 14:30 GS25 역삼점',
      day(8, 14, 31),
    );
    const first = planImport([cancel], ctx({ history: [charge] }));
    expect(statuses(first)).toEqual(['cancelled']);
    const again = planImport([cancel], ctx({ history: [], log: first.log }));
    expect(again.log).toEqual([]);
    expect(again.add).toEqual([]);
  });

  it('a notice whose row a restore lost is still recorded again — it is no echo of itself', () => {
    const sms = item(SHINHAN_4500, day(8, 14, 24));
    const first = planImport([sms], ctx());
    const again = planImport([sms], ctx({ history: [], log: first.log }));
    expect(again.add.map((t) => t.id)).toEqual([`ntf-${sms.id}`]);
  });

  it('그래도 추가 still adds a notice that was matched to a typed row', () => {
    const hand = typed(day(8, 14, 30));
    const sms = item(SHINHAN_4500, day(8, 14, 24));
    const first = planImport([sms], ctx({ history: [hand] }));
    expect(first.log[0]).toMatchObject({ status: 'duplicate', txId: hand.id });
    const forced = planImport(
      [sms],
      ctx({ history: [hand], log: first.log, claimed: claimedBy(first.log) }),
      { allowDuplicate: true },
    );
    expect(forced.add.map((t) => t.id)).toEqual([`ntf-${sms.id}`]);
  });

  it('after a restore, the notices the log accounts for stay seen', async () => {
    const entry = (id: string, status: InboxLogEntry['status'], txId?: string) => ({
      id,
      at: day(8, 12).toISOString(),
      raw: 'x',
      status,
      summary: 'x',
      txId,
    });
    window.localStorage.setItem(
      KEYS.inboxLog,
      JSON.stringify([
        entry('a', 'cancelled', 'ntf-e'),
        entry('b', 'duplicate', 'recur-2026-10-netflix'),
        entry('c', 'added', 'ntf-c'),
        entry('d', 'skipped'),
        entry('e', 'added', 'ntf-e'),
      ]),
    );
    const { resetInboxSeen } = await import('@/lib/inbox-seen');
    resetInboxSeen();
    expect(JSON.parse(window.localStorage.getItem(KEYS.inboxSeen) ?? 'null')).toEqual([
      'a',
      'b',
      'd',
      'e',
    ]);
  });

  it('a 체크 card is learned as a card of the bank account, so the bank’s own notices still find it', () => {
    const kbMain = acc({ id: 'kb', name: '국민은행', bank: 'KB국민은행', main: true });
    const debit = planImport(
      [item('KB국민체크(9012)승인 홍*동 12,500원 11/08 14:23 스타벅스', day(8, 14, 24))],
      ctx({ accounts: [kbMain, amex] }),
    );
    expect(debit.learn).toEqual([
      { id: 'kb', patch: { cards: [{ issuer: 'KB국민카드', last4: '9012' }] } },
    ]);
    const learned = { ...kbMain, ...debit.learn[0].patch };
    const out = planImport(
      [item('[KB]11/08 15:00 123***456 출금 8,000 잔액 1,000,000 김밥천국', day(8, 15, 1))],
      ctx({ accounts: [learned, amex] }),
    );
    expect(out.add[0]).toMatchObject({ acc: 'kb' });
    expect(out.log[0].card).toBeUndefined();
  });
});

describe('fix-capimp R1 — the same amount approved again after a 승인취소 is a new charge', () => {
  const bizShinhan = acc({
    id: 'bizcard',
    name: '신한 사업자카드',
    bank: '신한카드',
    type: 'card',
    scope: 'business',
    last4: '4321',
  });
  const mine = () => ctx({ accounts: [main, amex, bizShinhan, kb, cash] });
  const APPROVE = '[Web발신]\n현대카드(5678)승인 홍*동 132,000원 일시불 11/08 12:00 한우마을';
  const CANCEL = '[Web발신]\n현대카드(5678)승인취소 홍*동 132,000원 일시불 11/08 12:01 한우마을';
  const ON_BIZ = '[Web발신]\n신한카드(4321)승인 홍*동 132,000원 일시불 11/08 12:02 한우마을';
  const IN_PARTS = '[Web발신]\n현대카드(5678)승인 홍*동 132,000원 3개월 11/08 12:02 한우마을';

  it('paid on the wrong card, cancelled, paid on the business card: the business charge is recorded', () => {
    const plan = planImport(
      [
        item(APPROVE, day(8, 12, 0, 20)),
        item(CANCEL, day(8, 12, 1, 20)),
        item(ON_BIZ, day(8, 12, 2, 20)),
      ],
      mine(),
    );
    expect(statuses(plan)).toEqual(['added', 'cancelled', 'added']);
    expect(plan.remove).toEqual([]);
    expect(plan.add.map((t) => [t.acc, t.scope, t.amount])).toEqual([
      ['bizcard', 'business', -132_000],
    ]);
  });

  it('rung up again on the same card (일시불 → 3개월): the new charge is recorded', () => {
    const plan = planImport(
      [
        item(APPROVE, day(8, 12, 0, 20)),
        item(CANCEL, day(8, 12, 1, 20)),
        item(IN_PARTS, day(8, 12, 2, 20)),
      ],
      mine(),
    );
    expect(statuses(plan)).toEqual(['added', 'cancelled', 'added']);
    expect(plan.add).toHaveLength(1);
    expect(plan.add[0]).toMatchObject({
      acc: 'amex',
      amount: -132_000,
      installment: { months: 3 },
    });
  });

  for (const [label, text, acct] of [
    ['the same card', IN_PARTS, 'amex'],
    ['the business card', ON_BIZ, 'bizcard'],
  ] as const) {
    it(`…also when the three notices come in three pulls (${label})`, () => {
      const first = planImport([item(APPROVE, day(8, 12, 0, 20))], mine());
      const second = planImport([item(CANCEL, day(8, 12, 1, 20))], {
        ...mine(),
        history: first.add,
        log: first.log,
        claimed: claimedBy(first.log),
      });
      expect(second.remove).toEqual([first.add[0].id]);
      const log = [...second.log, ...first.log];
      const third = planImport([item(text, day(8, 12, 2, 20))], {
        ...mine(),
        history: [],
        log,
        claimed: claimedBy(log),
      });
      expect(statuses(third)).toEqual(['added']);
      expect(third.add.map((t) => [t.acc, t.amount])).toEqual([[acct, -132_000]]);
    });
  }

  it('the cancelled approval sent again by the Shortcut stays cancelled', () => {
    const plan = planImport(
      [
        item(APPROVE, day(8, 12, 0, 20)),
        item(CANCEL, day(8, 12, 1, 20)),
        item(APPROVE, day(8, 12, 1, 40)),
      ],
      mine(),
    );
    expect(statuses(plan)).toEqual(['added', 'cancelled', 'duplicate']);
    expect(plan.add).toEqual([]);

    const first = planImport(
      [item(APPROVE, day(8, 12, 0, 20)), item(CANCEL, day(8, 12, 1, 20))],
      mine(),
    );
    const again = planImport([item(APPROVE, day(8, 12, 1, 40))], {
      ...mine(),
      history: [],
      log: first.log,
    });
    expect(statuses(again)).toEqual(['duplicate']);
    expect(again.add).toEqual([]);
  });

  it('a row the user deleted is not brought back by the push for that charge', () => {
    const first = planImport([item(SHINHAN_4500, day(8, 14, 23, 10))], ctx());
    const later = planImport(
      [item('신한 SOL페이\n4,500원 결제 완료 | 스타벅스 역삼점', day(8, 14, 24))],
      ctx({ history: [], log: first.log }),
    );
    expect(later.add).toEqual([]);
    expect(later.log[0]).toMatchObject({ status: 'duplicate', txId: first.add[0].id });
  });

  it('a repeated cancel on another card is its own cancellation', () => {
    const lunch = (acct: string): Transaction => ({
      id: `ntf-${acct}`,
      date: day(8, 12, 0).toISOString(),
      amount: -12_000,
      cat: acct === 'bizcard' ? 'biz_etc' : 'food',
      merchant: '진진바라',
      acc: acct,
      scope: acct === 'bizcard' ? 'business' : 'personal',
      source: 'notification',
    });
    const plan = planImport(
      [
        item(
          '[Web발신]\n현대카드(5678)승인취소 홍*동 12,000원 일시불 11/08 12:30 진진바라',
          day(8, 12, 30, 10),
        ),
        item(
          '[Web발신]\n신한카드(4321)승인취소 홍*동 12,000원 일시불 11/08 12:30 진진바라',
          day(8, 12, 30, 30),
        ),
      ],
      { ...mine(), history: [lunch('amex'), lunch('bizcard')] },
    );
    expect(statuses(plan)).toEqual(['cancelled', 'cancelled']);
    expect(plan.remove.sort()).toEqual(['ntf-amex', 'ntf-bizcard']);
  });
});

describe('fix-capimp — a split bill on two cards is two charges', () => {
  const bizShinhan = acc({
    id: 'bizcard',
    name: '신한 사업자카드',
    bank: '신한카드',
    type: 'card',
    scope: 'business',
    last4: '4321',
  });
  const mine = () => ctx({ accounts: [main, amex, bizShinhan, kb, cash] });
  const HALF_MINE = '[Web발신]\n현대카드(5678)승인 홍*동 12,000원 일시불 11/08 13:00 진진바라';
  const HALF_BIZ = '[Web발신]\n신한카드(4321)승인 홍*동 12,000원 일시불 11/08 13:01 진진바라';

  it('each card keeps its own half', () => {
    const plan = planImport(
      [item(HALF_MINE, day(8, 13, 0, 10)), item(HALF_BIZ, day(8, 13, 1, 10))],
      mine(),
    );
    expect(statuses(plan)).toEqual(['added', 'added']);
    expect(plan.add.map((t) => [t.acc, t.scope, t.amount])).toEqual([
      ['amex', 'personal', -12_000],
      ['bizcard', 'business', -12_000],
    ]);
  });

  it('…also after a wallet notice that named no card', () => {
    const plan = planImport(
      [
        item('Apple Pay\n진진바라\n₩12,000', day(8, 13, 0, 5)),
        item(HALF_MINE, day(8, 13, 0, 10)),
        item(HALF_BIZ, day(8, 13, 1, 10)),
      ],
      mine(),
    );
    expect(statuses(plan)).toEqual(['added', 'duplicate', 'added']);
    expect(plan.add.map((t) => [t.acc, t.amount])).toEqual([
      ['amex', -12_000],
      ['bizcard', -12_000],
    ]);
  });

  it('…and across pulls', () => {
    const first = planImport([item(HALF_MINE, day(8, 13, 0, 10))], mine());
    const later = planImport([item(HALF_BIZ, day(8, 13, 1, 10))], {
      ...mine(),
      history: first.add,
      log: first.log,
    });
    expect(later.remove).toEqual([]);
    expect(later.add.map((t) => [t.acc, t.amount])).toEqual([['bizcard', -12_000]]);
  });
});

describe('fix-capimp — a notice whose own row a restore lost', () => {
  it('is recorded again even when the push for that charge is in the log', () => {
    const sms = item(SHINHAN_4500, day(8, 14, 23, 10));
    const first = planImport(
      [sms, item('신한 SOL페이\n4,500원 결제 완료 | 스타벅스 역삼점', day(8, 14, 23, 30))],
      ctx(),
    );
    expect(statuses(first)).toEqual(['added', 'duplicate']);
    const again = planImport([sms], ctx({ history: [], log: first.log }));
    expect(again.add.map((t) => t.id)).toEqual([`ntf-${sms.id}`]);
  });
});

describe('fix-capimp — a typed row on another account', () => {
  const notice = () => item(SHINHAN_4500, day(8, 14, 24));

  it('typed at the till on another card or bank, it is the charge whatever its name', () => {
    const hand = typed(day(8, 14, 30), { acc: 'kb', merchant: '커피' });
    const plan = planImport([notice()], ctx({ history: [hand] }));
    expect(plan.log[0]).toMatchObject({ status: 'duplicate', txId: hand.id });
  });

  it('…in cash, only when it names no other shop', () => {
    const elsewhere = typed(day(8, 14, 30), { acc: 'cash', merchant: '김밥천국' });
    expect(statuses(planImport([notice()], ctx({ history: [elsewhere] })))).toEqual(['added']);
    const unnamed = typed(day(8, 14, 30), { acc: 'cash', merchant: '카페·간식' });
    expect(planImport([notice()], ctx({ history: [unnamed] })).log[0]).toMatchObject({
      status: 'duplicate',
      txId: unnamed.id,
    });
  });

  it('later within the hour, a cash row under another name is its own purchase', () => {
    const hand = typed(day(8, 15, 5), { acc: 'cash', merchant: '커피' });
    const plan = planImport([notice()], ctx({ history: [hand] }));
    expect(statuses(plan)).toEqual(['added']);
  });

  it('…but under the shop’s name it is the charge', () => {
    const hand = typed(day(8, 15, 5), { acc: 'cash', merchant: '스타벅스' });
    const plan = planImport([notice()], ctx({ history: [hand] }));
    expect(plan.log[0]).toMatchObject({ status: 'duplicate', txId: hand.id });
  });

  it('a row on the notice’s card is taken before a closer one in cash', () => {
    const inCash = typed(day(8, 14, 25), { acc: 'cash' });
    const onCard = typed(day(8, 14, 40), { acc: 'shinhan' });
    const plan = planImport([notice()], ctx({ history: [inCash, onCard] }));
    expect(plan.log[0]).toMatchObject({ status: 'duplicate', txId: onCard.id });
  });

  it('typed that evening without a shop: on the card it is the charge, in cash it is not', () => {
    const unnamed = { merchant: '카페·간식' };
    const onCard = typed(day(8, 19, 30), { ...unnamed, acc: 'shinhan' });
    expect(planImport([notice()], ctx({ history: [onCard] })).log[0]).toMatchObject({
      status: 'duplicate',
      txId: onCard.id,
    });
    const inCash = typed(day(8, 19, 30), { ...unnamed, acc: 'cash' });
    expect(statuses(planImport([notice()], ctx({ history: [inCash] })))).toEqual(['added']);
  });
});

describe('fix-capimp — a shop named with a cancel word', () => {
  it('an approval at 환불원정대 is a charge there and leaves the earlier one alone', () => {
    const earlier: Transaction = {
      id: 'ntf-earlier',
      date: day(7, 18).toISOString(),
      amount: -25_000,
      cat: 'etc',
      merchant: '환불원정대',
      acc: 'amex',
      scope: 'personal',
      source: 'notification',
    };
    const plan = planImport(
      [
        item(
          '[Web발신]\n현대카드(5678)승인 홍*동 25,000원 일시불 11/08 14:23 환불원정대',
          day(8, 14, 24),
        ),
      ],
      ctx({ history: [earlier] }),
    );
    expect(plan.remove).toEqual([]);
    expect(statuses(plan)).toEqual(['added']);
    expect(plan.add.map((t) => [t.acc, t.amount])).toEqual([['amex', -25_000]]);
  });
});

describe('fix-capimp — a 체크 card and its bank announce one payment', () => {
  const DEBIT = 'KB국민체크(9012)승인 홍*동 12,500원 11/08 14:23 GS25역삼';
  const BANK = '[KB]11/08 14:23 123***456 출금 12,500 잔액 3,601,381 GS25역삼';
  const mine = () => ctx({ accounts: [kb, amex, cash] });

  it('in one pull', () => {
    const plan = planImport(
      [item(DEBIT, day(8, 14, 23, 10)), item(BANK, day(8, 14, 23, 40))],
      mine(),
    );
    expect(statuses(plan)).toEqual(['added', 'duplicate']);
    expect(plan.add.map((t) => [t.acc, t.amount])).toEqual([['kb', -12_500]]);
  });

  it('…and in two', () => {
    const first = planImport([item(DEBIT, day(8, 14, 23, 10))], mine());
    const later = planImport([item(BANK, day(8, 14, 23, 40))], {
      ...mine(),
      history: first.add,
      log: first.log,
    });
    expect(later.add).toEqual([]);
    expect(later.log[0]).toMatchObject({ status: 'duplicate', txId: first.add[0].id });
  });
});

describe('fix-capimp — a card notice and a bank notice', () => {
  const ibk = acc({ id: 'ibk', name: '기업은행', bank: 'IBK기업은행' });
  const mine = () => ctx({ accounts: [kb, ibk, amex, cash] });

  it('a credit card and another bank’s 출금 of the same sum are two payments', () => {
    const plan = planImport(
      [
        item(
          '[Web발신]\n현대카드(5678)승인 홍*동 12,500원 일시불 11/08 14:23 GS25역삼',
          day(8, 14, 23, 10),
        ),
        item('[KB]11/08 14:23 123***456 출금 12,500 잔액 3,601,381 GS25역삼', day(8, 14, 23, 40)),
      ],
      mine(),
    );
    expect(statuses(plan)).toEqual(['added', 'added']);
    expect(plan.add.map((t) => t.acc)).toEqual(['amex', 'kb']);
  });

  it('a bank’s 체크 card and its own 출금 notice are one payment, whatever digits each prints', () => {
    const plan = planImport(
      [
        item(
          '[Web발신]\nIBK기업 체크(1234) 승인 홍*동 12,500원 11/08 14:23 GS25역삼',
          day(8, 14, 23, 10),
        ),
        item('[IBK]11/08 14:23 123***456 출금 12,500 잔액 3,601,381 GS25역삼', day(8, 14, 23, 40)),
      ],
      mine(),
    );
    expect(statuses(plan)).toEqual(['added', 'duplicate']);
    expect(plan.add.map((t) => [t.acc, t.amount])).toEqual([['ibk', -12_500]]);
  });

  it('a 체크 승인취소 and the bank’s 출금취소 take back one charge, not two', () => {
    const gs25 = (id: string, d: Date): Transaction => ({
      id,
      date: d.toISOString(),
      amount: -12_500,
      cat: 'living',
      merchant: 'GS25역삼',
      acc: 'kb',
      scope: 'personal',
      source: 'notification',
    });
    const plan = planImport(
      [
        item(
          '[Web발신]\nKB국민체크(9012)승인취소 홍*동 12,500원 11/08 14:30 GS25역삼',
          day(8, 14, 30, 10),
        ),
        item(
          '[KB]11/08 14:30 123***456 출금취소 12,500 잔액 3,613,881 GS25역삼',
          day(8, 14, 30, 40),
        ),
      ],
      { ...mine(), history: [gs25('ntf-before', day(5, 9)), gs25('ntf-now', day(8, 14, 23))] },
    );
    expect(statuses(plan)).toEqual(['cancelled', 'duplicate']);
    expect(plan.remove).toEqual(['ntf-now']);
  });

  it('the bank’s 출금취소 alone takes back its charge', () => {
    const now: Transaction = {
      id: 'ntf-now',
      date: day(8, 14, 23).toISOString(),
      amount: -12_500,
      cat: 'living',
      merchant: 'GS25역삼',
      acc: 'kb',
      scope: 'personal',
      source: 'notification',
    };
    const plan = planImport(
      [
        item(
          '[KB]11/08 14:30 123***456 출금취소 12,500 잔액 3,613,881 GS25역삼',
          day(8, 14, 30, 40),
        ),
      ],
      { ...mine(), history: [now] },
    );
    expect(statuses(plan)).toEqual(['cancelled']);
    expect(plan.remove).toEqual(['ntf-now']);
  });
});
