// The everyday paths, tapped through in a real browser on a phone-sized
// screen: what the screen says and what is saved, both.
//
//   npm run build && npm run e2e
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ACC, clean, newPhone, open, TX } from './app.mjs';
import { sleep } from './browser.mjs';
import { NOW, seed } from './seed.mjs';

const HOUR = 3_600_000;

describe('기록', { concurrency: 4 }, () => {
  it('지출을 입력하면 내역과 잔액에 남는다', async () => {
    const p = await open('/');
    await p.tap('추가');
    await p.key('8', '5', '00', '다음', '생활통장', '식비');
    await p.fill('이름', '분식집');
    await p.tap('저장하기');
    await p.waitFor('분식집');
    assert.equal(await p.path(), '/');
    const row = (await p.rows()).find((t) => t.merchant === '분식집');
    assert.equal(row.amount, -8_500);
    assert.equal(row.cat, 'food');
    assert.equal(await p.balance('bank'), 991_500);
    // Still there after the app is opened again.
    await p.goto('/list');
    assert.match(await p.text(), /분식집[\s\S]*−8,500원/);
    await clean(p);
  });

  it('고치면 잔액도 따라 바뀐다', async () => {
    const p = await open('/list');
    await p.tap('김밥집');
    await p.tap('편집');
    await p.fill('0', '20000');
    await p.key('카페·간식', '저장하기');
    const row = (await p.rows()).find((t) => t.id === 't1');
    assert.equal(row.amount, -20_000);
    assert.equal(row.cat, 'cafe');
    assert.equal(await p.balance('bank'), 992_000);
    await clean(p);
  });

  it('지운 거래는 되돌리기로 그대로 돌아온다', async () => {
    const p = await open('/list');
    const was = [await p.rows(), await p.balance('bank')];
    await p.tap('김밥집');
    await p.tap('삭제');
    assert.equal((await p.rows()).length, was[0].length - 1);
    assert.equal(await p.balance('bank'), 1_012_000);
    await p.tap('되돌리기');
    const byId = (list) => [...list].sort((a, b) => a.id.localeCompare(b.id));
    assert.deepEqual(byId(await p.rows()), byId(was[0]));
    assert.equal(await p.balance('bank'), was[1]);
    await clean(p);
  });

  it('이체는 두 계좌만 옮기고 지출로 세지 않는다', async () => {
    const p = await open('/');
    const spent = /쓴 돈\s*([\d.]+만?)/;
    const before = spent.exec(await p.text())[1];
    await p.goto('/transfer');
    await p.key('받을 계좌', '저축통장', '5', '00', '00', '이체하기');
    assert.equal(await p.balance('bank'), 950_000);
    assert.equal(await p.balance('save'), 550_000);
    await p.goto('/');
    assert.equal(spent.exec(await p.text())[1], before);
    assert.match(await p.text(), /→ 저축통장/);
    await clean(p);
  });

  it('한 줄로 적어도 금액과 소비처를 알아본다', async () => {
    const p = await open('/quick-add');
    await p.fill('스타벅스 5천', '스타벅스 5천');
    assert.match(await p.text(), /5,000/);
    await clean(p);
  });
});

describe('돈의 골격', { concurrency: 4 }, () => {
  it('예산을 정하면 홈과 예산 화면이 같은 말을 한다', async () => {
    const p = await open('/settings/budgets');
    await p.tap('식비 지난달');
    await p.fill('0', '300000');
    await p.tap('저장');
    await p.goto('/budget');
    assert.match(await p.text(), /식비[\s\S]*30만|300,000/);
    await p.goto('/');
    assert.doesNotMatch(await p.text(), /예산 없음 · 예전/);
    await clean(p);
  });

  it('큰 지출은 하루 보류했다가 사기로 하면 거래가 된다', async () => {
    const p = await open('/add?type=expense');
    await p.key('3', '5', '00', '00', '다음', '생활통장', '쇼핑');
    await p.fill('이름', '의자');
    await p.tap('24시간 보류');
    assert.equal((await p.rows()).length, seed()[TX].length);
    const holds = await p.saved('asset/holds/v1');
    assert.equal(holds[0].name, '의자');
    await clean(p);

    const next = await open('/', { more: { 'asset/holds/v1': holds }, now: NOW + 25 * HOUR });
    await next.waitFor('살지 정할 때예요');
    await next.goto('/holds');
    await next.tap('의자');
    await next.tap('살게요');
    await next.tap('저장하기');
    const row = (await next.rows()).find((t) => t.merchant === '의자');
    assert.equal(row.amount, -350_000);
    assert.equal(await next.balance('bank'), 650_000);
    await clean(next);
  });

  it('대신 낸 사업비를 정산하면 돈이 사업에서 개인으로 온다', async () => {
    const p = await open('/add?type=expense');
    await p.key('4', '00', '00', '다음', '생활통장', '사업 대납');
    await p.fill('이름', '포장재');
    await p.tap('저장하기');
    assert.equal(await p.balance('bank'), 960_000);
    await p.goto('/reimburse');
    assert.match(await p.text(), /40,000/);
    await p.tap('정산');
    assert.equal(await p.balance('bank'), 1_000_000);
    assert.equal(await p.balance('shop'), 1_960_000);
    await clean(p);
  });
});

describe('보기', { concurrency: 4 }, () => {
  it('개인과 사업의 내역은 섞이지 않는다', async () => {
    const p = await open('/list');
    assert.match(await p.text(), /월급/);
    assert.doesNotMatch(await p.text(), /온라인 매출/);
    await p.goto('/');
    await p.tap('사업');
    await p.tap('내역');
    assert.match(await p.text(), /온라인 매출/);
    assert.doesNotMatch(await p.text(), /월급/);
    await clean(p);
  });

  it('지난달로 넘기면 그 달 것만 보인다', async () => {
    const p = await open('/list');
    await p.tap('이전 달');
    assert.match(await p.text(), /옷가게/);
    assert.doesNotMatch(await p.text(), /월급/);
    await p.tap('다음 달');
    assert.match(await p.text(), /월급/);
    await clean(p);
  });

  it('검색은 이름으로 찾고 합계를 낸다', async () => {
    const p = await open('/search');
    await p.fill('소비처, 카테고리, 메모', '김밥');
    assert.match(await p.text(), /2건/);
    assert.match(await p.text(), /27,000/);
    await clean(p);
  });

  it('되살아난 화면은 그 사이 저장된 것을 보여준다', async () => {
    const p = await open('/');
    await p.goto('/tx?id=t1');
    await p.tap('삭제');
    await p.waitFor('동네마트');
    assert.doesNotMatch(await p.text(), /−12,000원/);
    await clean(p);
  });
});

describe('데이터', () => {
  it('백업 파일로 모든 것이 돌아온다', async () => {
    const p = await open('/settings');
    // The file is caught on its way to the phone's Downloads.
    await p.run(() => {
      const make = URL.createObjectURL;
      URL.createObjectURL = (b) => {
        b.text().then((t) => {
          window.__file = t;
        });
        return make.call(URL, b);
      };
      navigator.share = undefined;
      navigator.canShare = undefined;
    });
    await p.tap('백업 파일 저장');
    let file = null;
    for (let i = 0; i < 40 && !file; i++) {
      await sleep(50);
      file = await p.run(() => window.__file ?? null);
    }
    assert.ok(file, 'no file was made');
    const was = [await p.rows(), await p.saved(ACC), await p.saved('asset/budgets/v1')];

    const q = await newPhone();
    await q.goto('/settings');
    await q.run((text) => {
      const input = document.querySelector('input[type=file][accept*=json]');
      const d = new DataTransfer();
      d.items.add(new File([text], 'backup.json', { type: 'application/json' }));
      input.files = d.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, file);
    await q.settle();
    await q.tap('복원');
    await sleep(1200);
    await q.goto('/');
    assert.match(await q.text(), /김밥집/);
    assert.deepEqual(
      [await q.saved(TX), await q.saved(ACC), await q.saved('asset/budgets/v1')],
      was,
    );
    await clean(q);
  });
});

describe('아침 알림', () => {
  it('온 알림을 띄우고, 누르면 열려 있던 앱에서 그 화면으로 간다', async () => {
    const p = await open('/', { permissions: ['notifications'] });
    await p.run(async () => {
      await navigator.serviceWorker.ready;
      window.__same = true;
    });
    await p.push({ title: '내일 84만원 나가요', body: '카드값 84만', href: '/holds', tag: 'd' });
    const shown = () =>
      p.run(async () => {
        const reg = await navigator.serviceWorker.ready;
        const all = await reg.getNotifications();
        return all.map((n) => [n.title, n.body, n.data.href]);
      });
    for (let i = 0; i < 40 && (await shown()).length === 0; i++) await sleep(50);
    assert.deepEqual(await shown(), [['내일 84만원 나가요', '카드값 84만', '/holds']]);

    // What the worker does on a tap.
    await p.inWorker((href) => self.openScreen(href), '/holds');
    await p.waitFor('올해 참은 돈');
    assert.equal(await p.path(), '/holds');
    // Moved inside the open app, not loaded anew.
    assert.equal(await p.run(() => window.__same), true);
    await clean(p);
  });
});

describe('은행 내역 파일', () => {
  const FILE = [
    '거래일시,적요,출금액,입금액,거래후잔액',
    '2026-06-10 12:00:00,지하철,30000,0,1012000',
    '2026-06-14 12:00:00,김밥집,12000,0,1000000',
    '2026-06-14 18:30:00,새 서점,15000,0,985000',
    '2026-06-15 09:00:00,이자,0,120,985120',
  ].join('\n');
  const give = (p) =>
    p.run((text) => {
      const files = new DataTransfer();
      files.items.add(new File([text], '내역.csv', { type: 'text/csv' }));
      const input = document.querySelector('input[type=file]');
      input.files = files.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, FILE);

  it('없던 거래만 적고 은행 잔액에 맞추고, 되돌리면 그대로다', async () => {
    const p = await open('/settings/import');
    const was = await p.rows();
    await give(p);
    await p.waitFor('2건 적기');
    await p.tap('2건 적기');
    const added = (await p.rows()).filter((t) => !was.some((w) => w.id === t.id));
    assert.deepEqual(added.map((t) => t.amount).sort(), [-15_000, 120]);
    assert.equal(await p.balance('bank'), 985_120);
    await p.tap('되돌리기');
    assert.equal((await p.rows()).length, was.length);
    assert.equal(await p.balance('bank'), 1_000_000);
    await clean(p);
  });

  it('같은 파일을 두 번 넣어도 두 번 적히지 않는다', async () => {
    const p = await open('/settings/import');
    for (const label of ['2건 적기', '새로 적을 거래가 없어요']) {
      await give(p);
      await p.waitFor(label);
      if (label === '2건 적기') await p.tap(label);
    }
    await clean(p);
  });
});
