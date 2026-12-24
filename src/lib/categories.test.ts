import { describe, expect, it } from 'vitest';
import { suggestCategory } from './categories';

describe('suggestCategory', () => {
  it('files convenience stores under 생활, not 교통', () => {
    expect(suggestCategory('GS25 역삼점', 'personal')).toBe('living');
    expect(suggestCategory('CU 강남점', 'personal')).toBe('living');
    expect(suggestCategory('세븐일레븐 선릉', 'personal')).toBe('living');
  });

  it('knows the everyday places card alerts are full of', () => {
    expect(suggestCategory('본죽 역삼점', 'personal')).toBe('food');
    expect(suggestCategory('파리바게뜨 선릉', 'personal')).toBe('cafe');
    expect(suggestCategory('BHC 역삼점', 'personal')).toBe('food');
  });

  it('files phone and internet bills under 통신, even for carriers the brand table calls 생활', () => {
    expect(suggestCategory('SK텔레콤', 'personal')).toBe('telecom');
    expect(suggestCategory('SKT 요금', 'personal')).toBe('telecom');
    expect(suggestCategory('KT 통신요금', 'personal')).toBe('telecom');
    expect(suggestCategory('LG U+ 자동납부', 'personal')).toBe('telecom');
    expect(suggestCategory('LG유플러스', 'personal')).toBe('telecom');
    expect(suggestCategory('SK브로드밴드', 'personal')).toBe('telecom');
    expect(suggestCategory('KT엠모바일', 'personal')).toBe('telecom');
    expect(suggestCategory('헬로모바일', 'personal')).toBe('telecom');
    expect(suggestCategory('리브엠 요금', 'personal')).toBe('telecom');
    expect(suggestCategory('Liiv M', 'personal')).toBe('telecom');
    // Utilities stay 생활.
    expect(suggestCategory('아파트 관리비', 'personal')).toBe('living');
    expect(suggestCategory('도시가스', 'personal')).toBe('living');
  });

  it('files premiums under 보험, ahead of 의료·건강', () => {
    expect(suggestCategory('국민건강보험공단', 'personal')).toBe('insurance');
    expect(suggestCategory('삼성화재 다이렉트', 'personal')).toBe('insurance');
    expect(suggestCategory('KB손해보험', 'personal')).toBe('insurance');
    expect(suggestCategory('라이나생명', 'personal')).toBe('insurance');
    expect(suggestCategory('연세의원', 'personal')).toBe('health');
    expect(suggestCategory('온누리약국', 'personal')).toBe('health');
  });

  it('suggests nothing for the business ledger', () => {
    expect(suggestCategory('SK텔레콤', 'business')).toBeNull();
  });

  it('keeps short tokens from matching inside other words', () => {
    expect(suggestCategory('메가박스 코엑스', 'personal')).toBe('culture');
    expect(suggestCategory('메가MGC커피 역삼', 'personal')).toBe('cafe');
    expect(suggestCategory('KTX 서울-부산', 'personal')).toBe('transit');
    expect(suggestCategory('SECURITY SERVICE', 'personal')).toBeNull();
  });
});
