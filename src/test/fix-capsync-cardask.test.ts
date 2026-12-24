import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {} }) }));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ show: () => {} }) }));
// The business ledger is on screen.
vi.mock('@/components/ModeProvider', () => ({
  useMode: () => ({ mode: 'business', setMode: () => {} }),
}));

describe('CardAsk — adding the card a notice named', () => {
  it('names the ledger on the chip instead of using the one on screen', async () => {
    const { default: CardAsk } = await import('@/components/CardAsk');
    const html = renderToStaticMarkup(
      createElement(CardAsk, {
        pending: { card: { issuer: '현대카드', last4: '5678' }, entries: [] },
      }),
    );
    expect(html).toContain('개인 카드');
    expect(html).toContain('사업 카드');
    expect(html).not.toContain('새 카드');
  });

  it('says 계좌 for a bank', async () => {
    const { default: CardAsk } = await import('@/components/CardAsk');
    const html = renderToStaticMarkup(
      createElement(CardAsk, {
        pending: { card: { issuer: '토스뱅크', last4: '1234' }, entries: [] },
      }),
    );
    expect(html).toContain('개인 계좌');
    expect(html).toContain('사업 계좌');
  });
});
