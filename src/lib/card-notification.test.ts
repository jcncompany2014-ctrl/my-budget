import { describe, expect, it } from 'vitest';
import {
  accountTail,
  billSummary,
  type CardNotice,
  issuerKind,
  mentionsMoney,
  noticeSummary,
  parseCardNotification,
} from './card-notification';

const NOW = new Date(2026, 10, 8, 15, 0); // 2026-11-08 15:00 local

function parse(text: string, now = NOW): CardNotice {
  const r = parseCardNotification(text, now);
  if (!r.ok) throw new Error(`expected a transaction, got ${r.reason}: ${text}`);
  return r.notice;
}

describe('parseCardNotification — card SMS formats', () => {
  it('신한 single line with running total', () => {
    const n = parse(
      '[Web발신]\n신한카드(1234)승인 홍*동 12,500원(일시불)11/08 14:23 GS25 역삼점 누적1,234,567원',
    );
    expect(n).toMatchObject({
      kind: 'approval',
      amount: 12_500,
      currency: 'KRW',
      merchant: 'GS25 역삼점',
      issuer: '신한카드',
      last4: '1234',
      installment: undefined,
      overseas: false,
    });
    expect(n.date).toEqual(new Date(2026, 10, 8, 14, 23));
  });

  it('KB국민 multi-line', () => {
    const n = parse(
      '[Web발신]\nKB국민카드1234승인\n홍*동님\n12,500원 일시불\n11/08 14:23\nGS25역삼점\n누적1,234,567원',
    );
    expect(n).toMatchObject({
      amount: 12_500,
      merchant: 'GS25역삼점',
      issuer: 'KB국민카드',
      last4: '1234',
    });
  });

  it('삼성 with digits glued to the name', () => {
    const n = parse(
      '[Web발신]\n삼성1234승인 홍*동\n12,500원 일시불\n11/08 14:23 GS25역삼점\n누적1,234,567원',
    );
    expect(n).toMatchObject({ merchant: 'GS25역삼점', issuer: '삼성카드', last4: '1234' });
  });

  it('현대 with a product name line before the timestamp', () => {
    const n = parse(
      '[Web발신]\n현대카드 ZERO 승인\n홍*동\n12,500원 일시불\n11/08 14:23\nGS25역삼점\n누적1,234,567원',
    );
    expect(n).toMatchObject({ merchant: 'GS25역삼점', issuer: '현대카드' });
  });

  it('롯데 masked digits, 우리/하나/BC parenthesized digits', () => {
    expect(
      parse('[Web발신]\n롯데카드 2*3* 승인 홍*동님 12,500원 일시불 11/08 14:23 GS25역삼점'),
    ).toMatchObject({ issuer: '롯데카드', last4: '2*3*', merchant: 'GS25역삼점' });
    expect(
      parse('[Web발신]\n우리(1234)승인\n홍*동님\n8,900원 일시불\n11/08 09:01\n스타벅스 강남R점'),
    ).toMatchObject({
      issuer: '우리카드',
      last4: '1234',
      amount: 8_900,
      merchant: '스타벅스 강남R점',
    });
    expect(
      parse('[Web발신]\n하나(1*2*)승인 홍*동님 12,500원 일시불 11/08 14:23 GS25역삼점'),
    ).toMatchObject({ issuer: '하나카드', last4: '1*2*' });
    expect(
      parse('[Web발신]\nBC(1234)승인 홍*동 12,500원 일시불 11/08 14:23 GS25역삼점'),
    ).toMatchObject({ issuer: 'BC카드', last4: '1234', merchant: 'GS25역삼점' });
  });

  it('NH 총누적 and 신한 체크 with holder(digits)', () => {
    expect(
      parse(
        '[Web발신]\nNH카드1*2*승인\n홍*동\n12,500원 일시불\n11/08 14:23\nGS25역삼점\n총누적1,234,567원',
      ),
    ).toMatchObject({
      issuer: 'NH농협카드',
      last4: '1*2*',
      merchant: 'GS25역삼점',
      amount: 12_500,
    });
    expect(
      parse('[Web발신]\n신한체크승인 홍*동(1234) 12,500원 11/08 14:23 GS25역삼점 잔액123,456원'),
    ).toMatchObject({ issuer: '신한카드', last4: '1234', merchant: 'GS25역삼점', amount: 12_500 });
  });

  it('does not mistake merchants that start with an issuer word', () => {
    expect(
      parse('[Web발신]\n신한카드(1234)승인 홍*동 32,000원 일시불 11/08 10:12 삼성서울병원'),
    ).toMatchObject({ issuer: '신한카드', merchant: '삼성서울병원' });
    expect(
      parse(
        '[Web발신]\n현대카드 승인\n홍*동\n89,000원 일시불\n11/08 14:23\n현대백화점 본점\n누적1,234,567원',
      ),
    ).toMatchObject({ issuer: '현대카드', merchant: '현대백화점 본점', amount: 89_000 });
  });

  it('keeps pay-app / PG names when they are the merchant of a card charge', () => {
    expect(
      parse('[Web발신]\n신한카드(1234)승인 홍*동 12,500원 일시불 11/08 14:23 네이버페이'),
    ).toMatchObject({ issuer: '신한카드', merchant: '네이버페이' });
    expect(
      parse('[Web발신]\n삼성1234승인 홍*동\n30,000원 일시불\n11/08 14:23 토스페이먼츠'),
    ).toMatchObject({ issuer: '삼성카드', merchant: '토스페이먼츠' });
    expect(
      parse('[Web발신]\n신한카드(1234)승인 홍*동 59,000원 일시불 11/08 14:23 KCP*무신사'),
    ).toMatchObject({ merchant: 'KCP*무신사' });
    // A pay-app title in front of a card SMS body is dropped, not used as merchant.
    expect(
      parse('KB Pay\nKB국민카드1234승인 홍*동님 12,500원 일시불 11/08 14:23 GS25역삼점'),
    ).toMatchObject({ issuer: 'KB국민카드', merchant: 'GS25역삼점' });
  });

  it('reads installments', () => {
    const n = parse(
      '[Web발신]\n삼성1234승인 홍*동\n1,200,000원 3개월\n11/08 14:23 하이마트\n누적2,434,567원',
    );
    expect(n).toMatchObject({ amount: 1_200_000, installment: 3, merchant: '하이마트' });
    expect(
      parse('[Web발신]\n현대카드(5678)승인 홍*동 2,400,000원 할부 12개월 11/08 14:23 애플스토어'),
    ).toMatchObject({ installment: 12, merchant: '애플스토어' });
    expect(
      parse('[Web발신]\n현대카드(5678)승인 홍*동 12,000원 일시불 11/08 14:23 GS25').installment,
    ).toBeUndefined();
  });

  it('the digits after an account number’s masked part', () => {
    expect(accountTail('123***456')).toBe('456');
    expect(accountTail('110-***-123456')).toBe('123456');
    expect(accountTail('***1234')).toBe('1234');
  });

  it('bank-style alert without 원', () => {
    const n = parse(
      '[Web발신]\n[신한] 11/08 14:23 110-***-123456 출금 12,500 잔액 1,234,567 GS25역삼',
    );
    expect(n).toMatchObject({
      amount: 12_500,
      merchant: 'GS25역삼',
      issuer: '신한은행',
      sender: 'bank',
      account: '110-***-123456',
      last4: '3456',
    });
  });
});

describe('parseCardNotification — a bank’s own notice', () => {
  it('a leading bank tag with 출금 and no card word is the bank, about its account', () => {
    const n = parse('[KB]11/08 14:23 123***456 출금 12,500 잔액 3,601,381 GS25역삼');
    expect(n).toMatchObject({
      kind: 'approval',
      amount: 12_500,
      issuer: 'KB국민은행',
      sender: 'bank',
      debit: true,
      account: '123***456',
      last4: '456',
      merchant: 'GS25역삼',
    });
    expect(n.date).toEqual(new Date(2026, 10, 8, 14, 23));
  });

  it('knows each bank’s tag', () => {
    const issuer = (tag: string) =>
      parse(`[${tag}] 11/08 14:23 123-***-4567 출금 30,000 잔액 100,000 다이소`).issuer;
    expect(issuer('국민은행')).toBe('KB국민은행');
    expect(issuer('IBK기업은행')).toBe('IBK기업은행');
    expect(issuer('신한은행')).toBe('신한은행');
    expect(issuer('우리은행')).toBe('우리은행');
    expect(issuer('하나은행')).toBe('하나은행');
    expect(issuer('NH농협')).toBe('NH농협은행');
    expect(issuer('카카오뱅크')).toBe('카카오뱅크');
    expect(issuer('토스뱅크')).toBe('토스뱅크');
    expect(issuer('케이뱅크')).toBe('케이뱅크');
  });

  it('with no withdrawal amount title, names the bank in the merchant', () => {
    expect(parse('[KB]11/08 14:23 123***456 출금 12,500 잔액 3,601,381')).toMatchObject({
      merchant: 'KB국민은행 출금',
      sender: 'bank',
    });
  });

  it('a 체크 card notice is still a card notice — the tag says whose bank account', () => {
    const n = parse('[KB]11/08 14:23 체크카드 승인 4,500원 스타벅스');
    expect(n.sender).toBeUndefined();
    expect(n).toMatchObject({ issuer: 'KB국민은행', debit: true, merchant: '스타벅스' });
  });

  it('the bank paying a card company’s bill is a transfer, not spending', () => {
    const r = parseCardNotification(
      '[KB]12/14 09:02 123***456 출금 1,234,567 잔액 2,000,000 현대카드',
      NOW,
    );
    expect(r.ok ? 'ok' : r.reason).toBe('transfer');
  });

  it('a card company’s tag is not a bank, and 입금 is money in', () => {
    const r = parseCardNotification(
      '[신한카드] 신한카드(1234)승인 4,500원 11/08 14:23 이디야',
      NOW,
    );
    expect(r.ok && r.notice).toMatchObject({ issuer: '신한카드', last4: '1234' });
    expect(r.ok && r.notice.sender).toBeUndefined();
    const dep = parseCardNotification('[KB]11/08 14:23 123***456 입금 500,000 잔액 3,613,881', NOW);
    expect(dep.ok && dep.notice).toMatchObject({ kind: 'deposit', amount: 500_000, last4: '456' });
  });
});

describe('parseCardNotification — card bill announcements', () => {
  const bill = (text: string, now = NOW) => {
    const r = parseCardNotification(text, now);
    if (r.ok || r.reason !== 'bill')
      throw new Error(`expected a bill, got ${r.ok ? 'ok' : r.reason}`);
    return r.bill;
  };

  it('현대카드 — "12/01(월) 결제 예정 금액"', () => {
    expect(
      bill(
        '[현대카드] 홍*동님, 12/01(월) 결제 예정 금액은 2,337,650원입니다. 결제계좌 잔액을 확인해 주세요.',
      ),
    ).toEqual({ issuer: '현대카드', last4: undefined, amount: 2_337_650, due: '2026-12-01' });
  });

  it('신한카드 — the as-of date never counts as the due day', () => {
    expect(
      bill('[신한카드] 홍*동님 12/14 결제예정금액 1,234,567원 (11/13 기준) 최소결제금액 123,456원'),
    ).toMatchObject({ issuer: '신한카드', amount: 1_234_567, due: '2026-12-14' });
  });

  it('KB국민카드 — "결제하실 금액 … 결제일 12/15"', () => {
    expect(
      bill('[KB국민카드] 홍*동님 12월 결제하실 금액 845,000원 결제일 12/15 이용한도 5,000,000원'),
    ).toMatchObject({ issuer: 'KB국민카드', amount: 845_000, due: '2026-12-15' });
  });

  it('롯데카드 — 청구금액 and an 출금예정 day', () => {
    expect(bill('[롯데카드] 홍*동님 12월 청구금액 412,300원 12/14 출금예정')).toMatchObject({
      issuer: '롯데카드',
      amount: 412_300,
      due: '2026-12-14',
    });
  });

  it('full dates, Korean dates and card digits', () => {
    expect(bill('삼성카드(4321) 2026.12.14 결제예정 98,000원')).toMatchObject({
      issuer: '삼성카드',
      last4: '4321',
      due: '2026-12-14',
    });
    expect(bill('[우리카드] 홍*동님 12월 25일 결제예정금액 456,000원')).toMatchObject({
      issuer: '우리카드',
      due: '2026-12-25',
    });
  });

  it('a January due day read in late December is next year’s', () => {
    expect(
      bill('[현대카드] 01/14 결제예정금액 1,000,000원', new Date(2026, 11, 28, 9, 0)),
    ).toMatchObject({ due: '2027-01-14' });
  });

  it('without a day, or not a card’s, it stays a plain notice', () => {
    const reason = (t: string) => {
      const r = parseCardNotification(t, NOW);
      return r.ok ? 'ok' : r.reason;
    };
    expect(reason('[KB국민카드] 홍*동님 12월 결제예정금액 1,234,567원')).toBe('notice');
    expect(reason('[KT] 11월 통신요금 52,000원 12/20 납부예정')).toBe('notice');
    expect(reason('[KB]12/25 적금 출금예정 500,000원')).toBe('notice');
  });

  it('summarizes as "현대카드 12/01 결제예정 2,337,650원"', () => {
    expect(billSummary({ issuer: '현대카드', amount: 2_337_650, due: '2026-12-01' })).toBe(
      '현대카드 12/01 결제예정 2,337,650원',
    );
    expect(billSummary({ amount: 5_000, due: '2027-01-09' })).toBe('카드 01/09 결제예정 5,000원');
  });

  it('a purchase that mentions its own payment time is still a purchase', () => {
    const r = parseCardNotification(
      '[PAYCO] 결제 완료 결제일시: 11/08 14:23 결제금액: 12,500원 가맹점: GS25',
      NOW,
    );
    expect(r.ok && r.notice.amount).toBe(12_500);
  });
});

describe('parseCardNotification — push / pay-app formats', () => {
  it('카카오뱅크 체크카드', () => {
    const n = parse('카카오뱅크\n체크카드 승인 12,500원 GS25역삼점 잔액 123,456원');
    expect(n).toMatchObject({ issuer: '카카오뱅크', amount: 12_500, merchant: 'GS25역삼점' });
    expect(n.date).toBeUndefined();
  });

  it('토스 sentence, even with a promo footer', () => {
    expect(parse('GS25 역삼점에서 12,500원 결제했어요')).toMatchObject({ merchant: 'GS25 역삼점' });
    expect(parse('GS25 역삼점에서 12,500원 결제했어요\n이번 달 혜택 확인하기')).toMatchObject({
      merchant: 'GS25 역삼점',
      amount: 12_500,
    });
  });

  it('네이버페이 / 카카오페이 separators', () => {
    expect(parse('네이버페이 12,500원 결제 완료 - 무신사')).toMatchObject({
      issuer: '네이버페이',
      merchant: '무신사',
    });
    expect(parse('카카오페이\n결제 완료 12,500원 | GS25 역삼점')).toMatchObject({
      issuer: '카카오페이',
      merchant: 'GS25 역삼점',
    });
  });

  it('Apple Pay transaction automation text', () => {
    expect(parse('현대카드\n₩12,500\nGS25 역삼점')).toMatchObject({
      issuer: '현대카드',
      amount: 12_500,
      merchant: 'GS25 역삼점',
    });
  });
});

describe('parseCardNotification — foreign, cancel, rejects', () => {
  it('overseas charge in USD only', () => {
    const n = parse('[Web발신]\n신한카드(1234)해외승인 홍*동 USD 12.50 11/08 14:23 AMAZON.COM');
    expect(n).toMatchObject({
      amount: 12.5,
      currency: 'USD',
      merchant: 'AMAZON.COM',
      overseas: true,
    });
  });

  it('overseas charge that also shows won', () => {
    const n = parse(
      '[Web발신]\nKB국민카드1234 해외승인 홍*동님 USD 12.50 (17,320원) 11/08 14:23 AMAZON',
    );
    expect(n).toMatchObject({
      amount: 17_320,
      currency: 'KRW',
      fx: { amount: 12.5, currency: 'USD' },
      merchant: 'AMAZON',
      overseas: true,
    });
  });

  it('cancellation', () => {
    const n = parse(
      '[Web발신]\n신한카드(1234)승인취소 홍*동 12,500원(일시불)11/08 14:30 GS25 역삼점',
    );
    expect(n).toMatchObject({ kind: 'cancel', amount: 12_500, merchant: 'GS25 역삼점' });
  });

  it('a shop whose name holds a cancel word is an approval there', () => {
    expect(
      parse('[Web발신]\n현대카드(5678)승인 홍*동 25,000원 일시불 11/08 14:23 환불원정대'),
    ).toMatchObject({ kind: 'approval', merchant: '환불원정대', amount: 25_000 });
    expect(parse('환불원정대에서 25,000원 결제했어요')).toMatchObject({ kind: 'approval' });
    expect(parse('현대카드\n₩12,000\n취소불가호텔')).toMatchObject({ kind: 'approval' });
    expect(
      parse('[Web발신]\n현대카드(5678)승인취소 홍*동 25,000원 일시불 11/08 14:30 환불원정대'),
    ).toMatchObject({ kind: 'cancel', merchant: '환불원정대' });
  });

  it('cancel words wherever a notice prints them', () => {
    for (const text of [
      '[Web발신]\n삼성1234취소 홍*동 12,500원 일시불 11/08 14:23 GS25역삼점',
      '[Web발신]\nKB국민카드1234취소\n홍*동님\n12,500원 일시불\n11/08 14:23\nGS25역삼점',
      '[Web발신]\n신한체크취소 홍*동(1234) 12,500원 11/08 14:23 GS25역삼점 잔액123,456원',
      '[Web발신]\n신한카드(1234)부분취소 홍*동 5,000원 11/08 14:30 쿠팡',
      '[Web발신]\n신한카드(1234)해외승인취소 홍*동 USD 20.00 11/08 10:00 ANTHROPIC',
      'GS25에서 12,500원 결제가 취소됐어요',
      '네이버페이 12,500원 결제 취소 - 무신사',
      '토스페이 12,500원 환불됐어요 GS25',
      '[KB]11/08 14:23 123***456 출금취소 12,500 잔액 3,601,381 GS25역삼',
    ]) {
      expect(parse(text).kind, text).toBe('cancel');
    }
  });

  it('rejects declines, ads, statements, transfers and chatter', () => {
    const reason = (t: string) => {
      const r = parseCardNotification(t, NOW);
      return r.ok ? 'ok' : r.reason;
    };
    expect(reason('[Web발신]\n신한카드(1234)승인거절 홍*동 12,500원 잔액부족 GS25역삼점')).toBe(
      'declined',
    );
    expect(reason('(광고)[신한카드] 11월 혜택 안내 최대 10,000원 할인')).toBe('ad');
    expect(reason('[KB국민카드] 홍*동님 12월 결제예정금액 1,234,567원')).toBe('notice');
    expect(reason('[현대카드] 홍*동님 10월 이용금액 1,234,567원')).toBe('notice');
    expect(reason('홍길동님에게 50,000원을 보냈어요')).toBe('transfer');
    expect(reason('홍길동님이 50,000원을 입금했어요')).toBe('transfer');
    expect(reason('[신한카드] 홍*동님, 오늘 하루도 좋은 하루 보내세요')).toBe('no-amount');
  });
});

describe('parseCardNotification — dates', () => {
  it('rolls "12/31" back a year when read on New Year', () => {
    const n = parse(
      '신한카드(1234)승인 홍*동 12,500원(일시불)12/31 23:50 GS25 역삼점',
      new Date(2027, 0, 1, 0, 5),
    );
    expect(n.date).toEqual(new Date(2026, 11, 31, 23, 50));
  });

  it('time-only just after midnight means yesterday', () => {
    const n = parse('현대카드 승인 12,500원 23:58 GS25역삼점', new Date(2026, 10, 9, 0, 5));
    expect(n.date).toEqual(new Date(2026, 10, 8, 23, 58));
    expect(n.merchant).toBe('GS25역삼점');
  });
});

describe('noticeSummary', () => {
  it('formats won and foreign amounts', () => {
    expect(noticeSummary(parse('GS25 역삼점에서 12,500원 결제했어요'))).toBe(
      '12,500원 · GS25 역삼점',
    );
    expect(
      noticeSummary(
        parse('[Web발신]\n신한카드(1234)해외승인 홍*동 USD 12.50 11/08 14:23 AMAZON.COM'),
      ),
    ).toBe('USD 12.50 · AMAZON.COM');
  });
});

describe('amount vs. a name that starts with a unit', () => {
  const now = new Date(2026, 10, 8, 14, 24);
  const ok = (text: string) => {
    const r = parseCardNotification(text, now);
    if (!r.ok) throw new Error(`not parsed: ${r.reason}`);
    return r.notice;
  };

  it('minutes before "원할머니보쌈" are not the amount', () => {
    const n = ok('[Web발신]\n신한카드(1234)승인 홍*동 32,000원(일시불)11/08 14:23 원할머니보쌈');
    expect(n).toMatchObject({ amount: 32_000, currency: 'KRW', merchant: '원할머니보쌈' });
  });

  it('"엔제리너스" after the time is a shop, not yen', () => {
    const n = ok('[Web발신]\n신한카드(1234)승인 홍*동 4,500원(일시불)11/08 14:23 엔제리너스');
    expect(n).toMatchObject({ amount: 4_500, currency: 'KRW', merchant: '엔제리너스' });
    expect(n.fx).toBeUndefined();
    expect(n.overseas).toBe(false);
  });

  it('a particle glued to the unit is still an amount', () => {
    expect(ok('스타벅스에서 5,600원을 결제했어요')).toMatchObject({ amount: 5_600 });
    expect(ok('해외승인 신한카드(1234) 1,200엔 11/08 14:23 LAWSON')).toMatchObject({
      amount: 1_200,
      currency: 'JPY',
    });
  });
});

describe('mentionsMoney / issuerKind', () => {
  it('tells a text about money from one that is not', () => {
    expect(mentionsMoney('[KB]11/17 16:04 입금 500,000 잔액 3,613,881')).toBe(true);
    expect(mentionsMoney('홍길동님에게 5000원을 보냈어요')).toBe(true);
    expect(mentionsMoney('USD 9.99 NETFLIX.COM')).toBe(true);
    expect(mentionsMoney('[신한카드] 인증번호 [482913]을 입력해 주세요')).toBe(false);
    expect(mentionsMoney('새 기기에서 로그인했어요 11/17 16:04')).toBe(false);
  });

  it('sorts senders into card companies, banks and pay apps', () => {
    expect(issuerKind('현대카드')).toBe('card');
    expect(issuerKind('카카오뱅크')).toBe('bank');
    expect(issuerKind('IBK기업은행')).toBe('bank');
    expect(issuerKind('네이버페이')).toBe('pay');
    expect(issuerKind('Apple Pay')).toBe('pay');
  });

  it('marks a 체크 card notice as debit', () => {
    const r = parseCardNotification('KB국민체크(5678)승인 홍*동 4,500원 11/17 16:04 스타벅스', NOW);
    expect(r.ok && r.notice.debit).toBe(true);
    const c = parseCardNotification('현대카드 승인 홍*동 4,500원 일시불 11/17 16:04 스타벅스', NOW);
    expect(c.ok && c.notice.debit).toBeUndefined();
  });
});
