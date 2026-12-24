'use client';

import { Check, ChevronDown, ChevronRight, FileSpreadsheet } from 'lucide-react';
import { useDeferredValue, useMemo, useRef, useState } from 'react';
import Money from '@/components/Money';
import { AccountSheet, CategorySheet } from '@/components/PickerSheets';
import { useToast } from '@/components/Toast';
import TopBar from '@/components/TopBar';
import Button from '@/components/ui/Button';
import CardSection from '@/components/ui/CardSection';
import Dotted from '@/components/ui/Dotted';
import EmptyState from '@/components/ui/EmptyState';
import Field, { TextInput } from '@/components/ui/Field';
import Hero from '@/components/ui/Hero';
import ListCard from '@/components/ui/ListCard';
import Sheet from '@/components/ui/Sheet';
import Switch from '@/components/ui/Switch';
import { useAllAccounts } from '@/lib/accounts';
import { shownBalance } from '@/lib/balance-check';
import { CATEGORIES, categoriesForRow } from '@/lib/categories';
import { useCategoryRules } from '@/lib/category-rules';
import { isOwnExport, parseTransactionsCSV } from '@/lib/csv-import';
import { rowDate, slashDay } from '@/lib/dates';
import { readSheetFile, type SheetProblem } from '@/lib/files/sheet-file';
import { decodeText } from '@/lib/files/text-table';
import { fmt, minus } from '@/lib/format';
import { useLoans } from '@/lib/loans';
import { readProfile } from '@/lib/profile';
import { readStatement, type Statement } from '@/lib/statement';
import { applyStatement } from '@/lib/statement-apply';
import {
  type PlanItem,
  planDays,
  planStatement,
  settleStatement,
  statementAccount,
} from '@/lib/statement-plan';
import { addTransactions, removeTransactions, useAllTransactions } from '@/lib/storage';
import { KEYS } from '@/lib/storage-keys';
import { readStorageValue } from '@/lib/store-factory';
import type { Account, CustomCategory, Transaction } from '@/lib/types';

const PROBLEM: Record<Exclude<SheetProblem, 'locked' | 'wrong-password'>, string> = {
  sealed: '이 잠금은 여기서 못 풀어요. 비밀번호를 뺀 파일로 다시 받아 주세요',
  pdf: 'PDF는 못 읽어요. 엑셀로 받아 주세요',
  unreadable: '읽을 수 없는 파일이에요',
};
const ACCEPT =
  '.xls,.xlsx,.csv,.txt,.htm,.html,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv,text/plain,text/html';
/** Rows shown at a time: a year of a busy account is thousands. */
const PAGE = 40;

const signed = (n: number) => `${minus(n)}${fmt(n)}`;

export default function ImportPage() {
  const toast = useToast();
  const { accounts } = useAllAccounts();
  const { tx } = useAllTransactions();
  const { items: rules } = useCategoryRules();
  const { items: loans } = useLoans();
  const input = useRef<HTMLInputElement>(null);

  const [busy, setBusy] = useState(false);
  /** Files picked together, still to be looked at. */
  const [queue, setQueue] = useState<File[]>([]);
  const [locked, setLocked] = useState<{ file: File; wrong: boolean } | null>(null);
  const [password, setPassword] = useState('');
  const [st, setSt] = useState<Statement | null>(null);
  const [accId, setAccId] = useState<string>();

  const [skip, setSkip] = useState<ReadonlySet<number>>(new Set());
  const [cats, setCats] = useState<ReadonlyMap<number, string>>(new Map());
  const [drop, setDrop] = useState<ReadonlySet<string>>(new Set());
  const [match, setMatch] = useState(true);
  const [shown, setShown] = useState(PAGE);
  const [picking, setPicking] = useState<'acc' | number | null>(null);
  const [openOnly, setOpenOnly] = useState(false);

  const customs = useMemo(() => readStorageValue<CustomCategory[]>(KEYS.customCategories, []), []);
  const catName = (id: string) =>
    CATEGORIES[id]?.name ?? customs.find((c) => c.id === id)?.name ?? '기타';

  const clear = () => {
    setSt(null);
    setAccId(undefined);
    setSkip(new Set());
    setCats(new Map());
    setDrop(new Set());
    setMatch(true);
    setShown(PAGE);
    setOpenOnly(false);
  };

  /** Look at `file`, then keep `rest` waiting behind it. */
  const open = async (file: File, rest: File[], word?: string) => {
    setBusy(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const read = await readSheetFile(bytes, word);
      if (!read.ok) {
        if (read.reason === 'locked' || read.reason === 'wrong-password') {
          setQueue(rest);
          setLocked({ file, wrong: read.reason === 'wrong-password' });
          return;
        }
        toast.show(PROBLEM[read.reason], 'error');
        return next(rest);
      }
      setLocked(null);
      setPassword('');
      if (isOwnExport(read.tables[0]?.[0] ?? [])) {
        restore(decodeText(bytes));
        return next(rest);
      }
      const found = readStatement(read.tables);
      if (!found) {
        toast.show('거래 내역을 찾지 못했어요', 'error');
        return next(rest);
      }
      clear();
      setSt(found);
      setAccId(statementAccount(found, accounts, tx)?.id);
      setQueue(rest);
    } catch {
      toast.show(PROBLEM.unreadable, 'error');
    } finally {
      setBusy(false);
    }
  };
  const next = (rest: File[]) => {
    setQueue([]);
    if (rest.length > 0) void open(rest[0], rest.slice(1));
  };

  /** This app's own CSV: rows with their categories and accounts, balances left alone. */
  const restore = (text: string) => {
    const { rows, skipped } = parseTransactionsCSV(text, {
      accounts,
      scope: 'personal',
      existing: tx,
      customCategories: customs,
    });
    if (rows.length === 0) {
      toast.show(skipped > 0 ? '이미 다 있는 거래예요' : '거래를 찾지 못했어요', 'info');
      return;
    }
    addTransactions(rows);
    toast.show(`${rows.length}건 가져왔어요`, {
      variant: 'success',
      action: { label: '되돌리기', onClick: () => removeTransactions(rows.map((r) => r.id)) },
    });
  };

  const account = accounts.find((a) => a.id === accId);
  const plan = useMemo(
    () =>
      st && account
        ? planStatement(st, account, {
            accounts,
            history: tx,
            rules,
            customCategories: customs,
            loans,
            me: readProfile().name,
          })
        : null,
    [st, account, accounts, tx, rules, customs, loans],
  );
  const choices = useMemo(() => ({ skip, cats, drop, balance: match }), [skip, cats, drop, match]);
  const settled = useDeferredValue(choices);
  const write = useMemo(
    () => (plan ? settleStatement(plan, settled, tx) : null),
    [plan, settled, tx],
  );

  const fresh = useMemo(
    () => (plan ? plan.items.filter((i) => i.kind === 'new').reverse() : []),
    [plan],
  );
  const fixes = useMemo(() => (plan ? plan.items.filter((i) => i.fixes).reverse() : []), [plan]);
  const known = plan ? plan.items.filter((i) => i.kind === 'known').length : 0;
  const voided = plan ? plan.items.filter((i) => i.kind === 'void').length : 0;
  const taking = fresh.filter((i) => !skip.has(i.line.n)).length;
  const fixing = fixes.filter((i) => !skip.has(i.line.n)).length;

  const toggle = (n: number) => {
    const s = new Set(skip);
    if (!s.delete(n)) s.add(n);
    setSkip(s);
  };
  const toggleDrop = (id: string) => {
    const s = new Set(drop);
    if (!s.delete(id)) s.add(id);
    setDrop(s);
  };

  const save = () => {
    if (!plan || !account) return;
    const w = settleStatement(plan, choices, tx);
    const undo = applyStatement(account.id, w);
    toast.show(taking > 0 ? `${taking}건 적었어요` : '맞췄어요', {
      variant: 'success',
      durationMs: 8_000,
      action: { label: '되돌리기', onClick: undo },
    });
    clear();
    next(queue);
    window.scrollTo({ top: 0 });
  };

  const moved = write ? Math.round(write.balance.to) !== Math.round(write.balance.from) : false;
  const work = taking + fixing + drop.size;
  const target = typeof picking === 'number' ? fresh.find((i) => i.line.n === picking) : undefined;

  return (
    <>
      <TopBar title="은행·카드 내역" back={st ? clear : true} />
      <input
        ref={input}
        type="file"
        multiple
        accept={ACCEPT}
        className="hidden"
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = '';
          if (files.length > 0) void open(files[0], files.slice(1));
        }}
      />

      {!st && (
        <section className="px-5 pt-1">
          <EmptyState
            icon={FileSpreadsheet}
            title="은행·카드사에서 받은 내역"
            hint="엑셀 · CSV"
            cta={{
              label: busy ? '여는 중…' : '파일 고르기',
              onClick: () => !busy && input.current?.click(),
            }}
          />
        </section>
      )}

      {st && (
        <>
          <Hero
            label={plan ? '새로 적을 거래' : '파일에 있는 거래'}
            value={fmt(plan ? taking : st.lines.length)}
            unit="건"
            tag={
              plan
                ? planDays(plan)
                    .map((d) => slashDay(d))
                    .join(' – ')
                : undefined
            }
            stats={
              plan
                ? [
                    { label: '이미 적힘', value: `${fmt(known)}건` },
                    { label: '바로잡음', value: `${fmt(fixing)}건` },
                    { label: '취소된 결제', value: `${fmt(voided)}건` },
                  ]
                : undefined
            }
            sub={st.unread > 0 ? `날짜나 금액을 못 읽은 줄 ${st.unread}개` : undefined}
          />

          <ListCard>
            <button
              type="button"
              onClick={() => setPicking('acc')}
              className="tap flex min-h-14 w-full items-center gap-3 px-5 py-2 text-left"
            >
              <span style={{ color: 'var(--color-text-2)', fontSize: 'var(--text-sm)' }}>계좌</span>
              <span
                className="min-w-0 flex-1 truncate text-right"
                style={{
                  color: account ? 'var(--color-text-1)' : 'var(--color-primary-ink)',
                  fontSize: 'var(--text-base)',
                  fontWeight: 600,
                }}
              >
                {account?.name ?? '골라 주세요'}
              </span>
              <ChevronRight size={18} color="var(--color-text-4)" aria-hidden />
            </button>
            {plan?.closing && write && account && (
              <button
                type="button"
                role="switch"
                aria-checked={match}
                onClick={() => setMatch(!match)}
                className="tap flex min-h-14 w-full items-center gap-3 px-5 py-2 text-left"
              >
                <span className="min-w-0 flex-1">
                  <span
                    className="block"
                    style={{ color: 'var(--color-text-1)', fontSize: 'var(--text-base)' }}
                  >
                    은행 잔액에 맞추기
                  </span>
                  <span
                    className="tnum block"
                    style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)' }}
                  >
                    <Dotted
                      facts={[
                        moved
                          ? `${signed(shownBalance({ type: account.type, balance: write.balance.from }))} → ${signed(shownBalance({ type: account.type, balance: write.balance.to }))}원`
                          : `지금 잔액 ${signed(write.balance.from)}원 그대로`,
                        ...(Math.round(write.balance.correction) !== 0
                          ? [`잔액 보정 ${signed(write.balance.correction)}원`]
                          : []),
                      ]}
                    />
                  </span>
                </span>
                <Switch on={match} />
              </button>
            )}
          </ListCard>

          {fixes.length > 0 && (
            <CardSection title="바로잡을 기록" rows>
              {fixes.map((i) => (
                <LineRow
                  key={i.line.n}
                  on={!skip.has(i.line.n)}
                  onToggle={() => toggle(i.line.n)}
                  title={i.tx?.merchant ?? i.line.name}
                  facts={[
                    rowDate(i.line.date),
                    i.fixes === 'account'
                      ? `${i.other?.name} → ${account?.name}`
                      : '은행이 뺀 금액',
                  ]}
                  amount={i.line.amount}
                />
              ))}
            </CardSection>
          )}

          {fresh.length > 0 && (
            <CardSection
              title="새 거래"
              rows
              right={
                <button
                  type="button"
                  className="tap h-9 rounded-full px-2"
                  style={{
                    color: 'var(--color-text-3)',
                    fontSize: 'var(--text-sm)',
                    fontWeight: 600,
                  }}
                  onClick={() =>
                    setSkip(
                      taking > 0
                        ? new Set([...skip, ...fresh.map((i) => i.line.n)])
                        : new Set(fixes.map((i) => i.line.n).filter((n) => skip.has(n))),
                    )
                  }
                >
                  {taking > 0 ? '모두 빼기' : '모두 넣기'}
                </button>
              }
            >
              {fresh.slice(0, shown).map((i) => (
                <LineRow
                  key={i.line.n}
                  on={!skip.has(i.line.n)}
                  onToggle={() => toggle(i.line.n)}
                  onOpen={isMove(i) ? undefined : () => setPicking(i.line.n)}
                  title={i.other ? `${i.line.amount < 0 ? '→' : '←'} ${i.other.name}` : i.line.name}
                  facts={[
                    rowDate(i.line.date),
                    i.other?.type === 'receivable'
                      ? '빌려준 돈 상환'
                      : i.other?.type === 'card'
                        ? '카드대금'
                        : isMove(i)
                          ? '이체'
                          : catName(cats.get(i.line.n) ?? i.rows[0].cat),
                    ...(i.rows[0].reimburse ? ['사업 대납'] : []),
                  ]}
                  amount={i.line.amount}
                />
              ))}
              {fresh.length > shown && (
                <More n={fresh.length - shown} onClick={() => setShown(shown + PAGE * 3)} />
              )}
            </CardSection>
          )}

          {plan && plan.only.length > 0 && (
            <CardSection
              title={`${st.kind === 'card' ? '카드사' : '은행'}에는 없는 기록`}
              rows
              right={
                <button
                  type="button"
                  aria-expanded={openOnly}
                  onClick={() => setOpenOnly(!openOnly)}
                  className="tap tnum flex h-9 items-center gap-1 rounded-full px-2"
                  style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-sm)' }}
                >
                  {drop.size > 0 ? `${drop.size}건 지움` : `${plan.only.length}건`}
                  <ChevronDown
                    size={16}
                    aria-hidden
                    style={{ transform: openOnly ? 'rotate(180deg)' : undefined }}
                  />
                </button>
              }
            >
              {openOnly &&
                plan.only
                  .slice(0, shown)
                  .map((t: Transaction) => (
                    <LineRow
                      key={t.id}
                      on={drop.has(t.id)}
                      danger
                      onToggle={() => toggleDrop(t.id)}
                      title={t.merchant || catName(t.cat)}
                      facts={[rowDate(t.date), catName(t.cat)]}
                      amount={t.amount}
                    />
                  ))}
              {openOnly && plan.only.length > shown && (
                <More n={plan.only.length - shown} onClick={() => setShown(shown + PAGE * 3)} />
              )}
            </CardSection>
          )}

          <div
            className="sticky bottom-0 px-5 pt-2"
            style={{
              background: 'var(--color-bg)',
              paddingBottom: 'calc(env(safe-area-inset-bottom) + 16px)',
            }}
          >
            <Button size="lg" fullWidth disabled={!plan || (work === 0 && !moved)} onClick={save}>
              {!plan
                ? '계좌를 골라 주세요'
                : taking > 0
                  ? `${fmt(taking)}건 적기`
                  : work > 0 || moved
                    ? '맞추기'
                    : '새로 적을 거래가 없어요'}
            </Button>
          </div>
        </>
      )}

      <AccountSheet
        open={picking === 'acc'}
        onClose={() => setPicking(null)}
        choices={accounts.filter((a: Account) =>
          st?.kind === 'card' ? a.type === 'card' || a.type === 'bank' : a.type !== 'receivable',
        )}
        value={accId}
        onPick={(id) => {
          setAccId(id);
          setSkip(new Set());
          setCats(new Map());
          setDrop(new Set());
          setPicking(null);
        }}
      />
      <CategorySheet
        open={!!target}
        onClose={() => setPicking(null)}
        choices={
          target ? categoriesForRow(target.line.amount, target.rows[0].scope ?? 'personal') : []
        }
        value={target && (cats.get(target.line.n) ?? target.rows[0].cat)}
        onPick={(cat) => {
          if (!target) return;
          // The same shop further down is the same kind of spending.
          const m = new Map(cats);
          for (const i of fresh) {
            if (
              i.line.n === target.line.n ||
              (i.line.name === target.line.name &&
                Math.sign(i.line.amount) === Math.sign(target.line.amount) &&
                !cats.has(i.line.n) &&
                !isMove(i))
            ) {
              m.set(i.line.n, cat);
            }
          }
          setCats(m);
          setPicking(null);
        }}
      />
      <Sheet
        open={!!locked}
        onClose={() => {
          setLocked(null);
          setPassword('');
          next(queue);
        }}
        title="잠긴 파일"
        keep
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (locked && password && !busy) void open(locked.file, queue, password);
          }}
        >
          <Field
            label="비밀번호"
            hint="보통 생년월일 6자리"
            error={locked?.wrong ? '비밀번호가 달라요' : undefined}
          >
            <TextInput type="password" value={password} onChange={setPassword} autoFocus />
          </Field>
          <Button type="submit" size="lg" fullWidth disabled={!password || busy}>
            {busy ? '여는 중…' : '열기'}
          </Button>
        </form>
      </Sheet>
    </>
  );
}

/** Money that only moved: no category to choose. */
const isMove = (i: PlanItem) => i.rows.length > 1 || !!i.rows[0]?.transferPairId || !!i.other;

function More({ n, onClick }: { n: number; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="tap tnum h-12 w-full"
      style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-sm)', fontWeight: 600 }}
    >
      {fmt(n)}건 더 보기
    </button>
  );
}

function LineRow({
  on,
  danger,
  title,
  facts,
  amount,
  onToggle,
  onOpen,
}: {
  on: boolean;
  /** The tick means "take it out". */
  danger?: boolean;
  title: string;
  facts: string[];
  amount: number;
  onToggle: () => void;
  onOpen?: () => void;
}) {
  const fill = danger ? 'var(--color-danger)' : 'var(--color-primary)';
  return (
    <div className="flex items-center" style={{ opacity: on || danger ? 1 : 0.45 }}>
      <button
        type="button"
        role="checkbox"
        aria-checked={on}
        aria-label={title}
        onClick={onToggle}
        className="tap flex h-14 w-14 shrink-0 items-center justify-center"
      >
        <span
          className="flex h-6 w-6 items-center justify-center rounded-full"
          style={{
            background: on ? fill : 'transparent',
            boxShadow: on ? 'none' : 'inset 0 0 0 1.5px var(--color-gray-300)',
            color: '#fff',
          }}
        >
          {on && <Check size={14} strokeWidth={3} aria-hidden />}
        </span>
      </button>
      <button
        type="button"
        onClick={onOpen ?? onToggle}
        className="tap flex min-h-14 min-w-0 flex-1 items-center gap-3 py-2 pr-5 text-left"
      >
        <span className="min-w-0 flex-1">
          <span
            className="block truncate"
            style={{
              color: 'var(--color-text-1)',
              fontSize: 'var(--text-base)',
              fontWeight: 500,
            }}
          >
            {title}
          </span>
          <span
            className="tnum block"
            style={{ color: 'var(--color-text-3)', fontSize: 'var(--text-xs)' }}
          >
            <Dotted facts={facts} />
          </span>
        </span>
        <Money
          value={amount}
          sign={amount > 0 ? 'positive' : 'never'}
          className="shrink-0"
          style={{
            color: amount > 0 ? 'var(--color-primary-ink)' : 'var(--color-text-1)',
            fontSize: 'var(--text-base)',
            fontWeight: 600,
          }}
        />
      </button>
    </div>
  );
}
