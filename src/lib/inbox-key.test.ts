import { describe, expect, it } from 'vitest';
import { extractInboxKey, isInboxAddress } from '@/lib/inbox-key';

const KEY = 'AbCdEfGhIjKlMnOpQrStUvWx-_012345';

describe('extractInboxKey', () => {
  it('reads the key out of a pasted address', () => {
    expect(extractInboxKey(`https://my-budget.example/api/inbox?k=${KEY}`)).toBe(KEY);
    expect(extractInboxKey(`  https://x.test/api/inbox?k=${KEY}\n`)).toBe(KEY);
    expect(extractInboxKey(`https://x.test/api/inbox?deep=1&k=${KEY}&z=1`)).toBe(KEY);
  });

  it('a Shortcut URL on any host, with other parameters or a fragment', () => {
    expect(extractInboxKey(`https://budget-abc123.vercel.app/api/inbox?k=${KEY}`)).toBe(KEY);
    expect(extractInboxKey(`http://192.168.0.10:3000/api/inbox?k=${KEY}`)).toBe(KEY);
    expect(extractInboxKey(`https://x.test/api/inbox?k=${KEY}#copied`)).toBe(KEY);
    expect(extractInboxKey(`https://x.test/api/inbox?src=shortcut&k=${KEY}&v=2#top`)).toBe(KEY);
    expect(extractInboxKey(`https://x.test/api/inbox?a=1&amp;k=${KEY}`)).toBe(KEY);
  });

  it('takes a bare key', () => {
    expect(extractInboxKey(KEY)).toBe(KEY);
  });

  it('ignores whitespace, line breaks and quotes around it', () => {
    expect(extractInboxKey(`\n\t ${KEY} \r\n`)).toBe(KEY);
    expect(extractInboxKey(`"${KEY}"`)).toBe(KEY);
    expect(extractInboxKey(`'https://x.test/api/inbox?k=${KEY}'`)).toBe(KEY);
    expect(extractInboxKey(`“https://x.test/api/inbox?k=${KEY}”`)).toBe(KEY);
    expect(extractInboxKey(`<https://x.test/api/inbox?k=${KEY}>`)).toBe(KEY);
    expect(extractInboxKey(`(${KEY})`)).toBe(KEY);
  });

  it('undoes percent-encoding, even an address inside another address', () => {
    expect(extractInboxKey(`https://x.test/api/inbox%3Fk%3D${KEY}`)).toBe(KEY);
    expect(
      extractInboxKey(
        `https://share.example/open?url=${encodeURIComponent(`https://x.test/api/inbox?k=${KEY}`)}`,
      ),
    ).toBe(KEY);
    expect(
      extractInboxKey(encodeURIComponent(encodeURIComponent(`https://x.test/api/inbox?k=${KEY}`))),
    ).toBe(KEY);
    // A stray % that is not an escape does not break it.
    expect(extractInboxKey(`100% https://x.test/api/inbox?k=${KEY}`)).toBe(KEY);
  });

  it('finds the address inside other words', () => {
    expect(extractInboxKey(`내 단축어 주소: https://x.test/api/inbox?k=${KEY} 이거예요`)).toBe(KEY);
    expect(
      extractInboxKey(`URL의 콘텐츠 가져오기\nhttps://x.test/api/inbox?k=${KEY}\n방법: POST`),
    ).toBe(KEY);
  });

  it('refuses anything that is not a key', () => {
    expect(extractInboxKey('')).toBeNull();
    expect(extractInboxKey('   ')).toBeNull();
    expect(extractInboxKey('https://x.test/api/inbox')).toBeNull();
    expect(extractInboxKey('https://x.test/api/inbox?k=short')).toBeNull();
    expect(extractInboxKey(`https://x.test/api/inbox?k=${'a'.repeat(65)}`)).toBeNull();
    expect(extractInboxKey('스타벅스 5,000원 승인')).toBeNull();
    // A long word inside a sentence is a shop name far more often than an address.
    expect(extractInboxKey(`결제 ${KEY} 완료`)).toBeNull();
    expect(extractInboxKey(`https://x.test/api/inbox?pk=${KEY}`)).toBeNull();
  });
});

describe('isInboxAddress', () => {
  it('is true only for a whole address', () => {
    expect(isInboxAddress(`https://x.test/api/inbox?k=${KEY}`)).toBe(true);
    expect(isInboxAddress(`"https://x.test/api/inbox?k=${KEY}"`)).toBe(true);
    expect(isInboxAddress(`https://x.test/api/inbox%3Fk%3D${KEY}`)).toBe(true);
    expect(isInboxAddress(KEY)).toBe(false);
    expect(isInboxAddress('https://x.test/api/inbox?k=abc')).toBe(false);
  });
});
