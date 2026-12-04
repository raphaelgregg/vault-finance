/**
 * VF-FEAT-02 — razão (`ledgerEntries`), saldo (`accountBalances`) e extrato (`accountStatement`).
 * Propriedades verificadas com dados aleatórios determinísticos e um ORÁCULO: a implementação anterior de
 * `accountBalances` (estorno = efeito líquido zero), copiada aqui — o saldo derivado do razão tem de ser IDÊNTICO a ela em
 * todos os cenários, inclusive estorno que cruza a data de abertura (regra revertida após dados reais: ver ledgerEntries).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { accountBalances, accountStatement, ledgerEntries, statementRange } from '../../js/core/model.js';

/** Implementação ANTERIOR de accountBalances (oráculo). */
function legacyBalances(accounts, { incomes = [], expenses = [], transfers = [], debtPayments = [], goalTransactions = [], invoices = [], reversals = [] } = {}) {
  const balances = new Map(); const opening = new Map();
  for (const a of accounts) { balances.set(a.id, Number(a.initialBalanceCents) || 0); if (a.openingDate) opening.set(a.id, a.openingDate); }
  const counts = (id, date) => { const f = opening.get(id); return !f || typeof date !== 'string' || date >= f; };
  const bump = (id, d, date) => { if (balances.has(id) && counts(id, date)) balances.set(id, balances.get(id) + d); };
  const reversed = new Set(reversals.map((r) => `${r.targetCollection}/${r.targetId}`));
  for (const i of incomes) if (i.status === 'received') bump(i.accountId, i.amountCents, i.receivedDate);
  for (const e of expenses) if (e.status === 'paid') bump(e.accountId, -e.amountCents, e.paidDate);
  for (const p of debtPayments) if (!reversed.has(`debtPayments/${p.id}`)) bump(p.accountId, p.amountCents, p.date);
  for (const v of invoices) if (v.status === 'paid' && v.accountId) bump(v.accountId, -(Number(v.paidCents ?? v.totalCents) || 0), v.paidAt);
  for (const g of goalTransactions) if (!reversed.has(`goalTransactions/${g.id}`)) bump(g.accountId, g.type === 'deposit' ? -g.amountCents : g.amountCents, g.date);
  for (const t of transfers) if (t.status === 'confirmed') { bump(t.fromAccountId, -t.amountCents, t.date); bump(t.toAccountId, t.amountCents, t.date); }
  return balances;
}

let seed = 20261204;
const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
const pick = (a) => a[Math.floor(rnd() * a.length)];
const day = () => `2026-${String(1 + Math.floor(rnd() * 11)).padStart(2, '0')}-${String(1 + Math.floor(rnd() * 28)).padStart(2, '0')}`;
const cents = () => 100 + Math.floor(rnd() * 90000);

/** Mundo aleatório; estornos reproduzem o que o servidor grava (status volta, documento de estorno guarda o original). */
function world({ withOpening, withReversals }) {
  const accounts = [1, 2, 3].map((n) => ({ id: `a${n}`, initialBalanceCents: Math.floor(rnd() * 100000), ...(withOpening ? { openingDate: '2026-04-01' } : {}) }));
  const A = () => pick(accounts).id; let n = 0; const nid = () => `x${++n}`;
  const d = { incomes: [], expenses: [], transfers: [], debtPayments: [], goalTransactions: [], invoices: [], reversals: [] };
  for (let i = 0; i < 40; i++) d.incomes.push({ id: nid(), accountId: A(), amountCents: cents(), status: pick(['received', 'received', 'pending']), receivedDate: day(), expectedDate: day() });
  for (let i = 0; i < 40; i++) d.expenses.push({ id: nid(), accountId: A(), amountCents: cents(), status: pick(['paid', 'paid', 'pending']), paidDate: day(), dueDate: day() });
  for (let i = 0; i < 15; i++) { const f = A(); let t = A(); if (t === f) t = f === 'a1' ? 'a2' : 'a1'; d.transfers.push({ id: nid(), fromAccountId: f, toAccountId: t, amountCents: cents(), status: pick(['confirmed', 'confirmed', 'cancelled']), date: day() }); }
  for (let i = 0; i < 10; i++) d.debtPayments.push({ id: nid(), accountId: A(), amountCents: cents(), date: day() });
  for (let i = 0; i < 10; i++) d.goalTransactions.push({ id: nid(), accountId: A(), amountCents: cents(), type: pick(['deposit', 'withdraw']), date: day() });
  for (let i = 0; i < 6; i++) d.invoices.push({ id: nid(), accountId: A(), status: 'paid', totalCents: cents(), paidAt: day() });
  if (withReversals) {
    const rev = (id, kind, coll, target, extra, originalDate) => d.reversals.push({ id, kind, targetCollection: coll, targetId: target.id, amountCents: target.amountCents ?? target.totalCents, originalDate, date: day(), ...extra });
    for (const x of d.incomes.filter((i) => i.status === 'received').slice(0, 4)) { rev(`incomes_${x.id}`, 'income', 'incomes', x, { accountId: x.accountId }, x.receivedDate); x.status = 'pending'; delete x.receivedDate; }
    for (const x of d.expenses.filter((e) => e.status === 'paid').slice(0, 4)) { rev(`expenses_${x.id}`, 'expense', 'expenses', x, { accountId: x.accountId }, x.paidDate); x.status = 'pending'; delete x.paidDate; }
    for (const x of d.transfers.filter((t) => t.status === 'confirmed').slice(0, 3)) { rev(`transfers_${x.id}`, 'transfer', 'transfers', x, { fromAccountId: x.fromAccountId, toAccountId: x.toAccountId }, x.date); x.status = 'cancelled'; }
    for (const x of d.invoices.slice(0, 2)) { rev(`invoices_${x.id}`, 'invoice', 'invoices', x, { accountId: x.accountId }, x.paidAt); x.status = 'closed'; delete x.accountId; delete x.paidAt; }
    for (const x of d.debtPayments.slice(0, 3)) rev(`debtPayments_${x.id}`, 'debtPayment', 'debtPayments', x, { accountId: x.accountId }, x.date);
    for (const x of d.goalTransactions.slice(0, 3)) rev(`goalTransactions_${x.id}`, 'goalTransaction', 'goalTransactions', x, { accountId: x.accountId, original: { type: x.type } }, x.date);
  }
  return { accounts, d };
}

describe('accountBalances sobre o razão (VF-FEAT-02)', () => {
  it('idêntico à implementação anterior em todas as combinações (com/sem abertura, com/sem estornos)', () => {
    for (const withOpening of [false, true]) for (const withReversals of [false, true]) for (let k = 0; k < 150; k++) {
      const { accounts, d } = world({ withOpening, withReversals });
      assert.deepEqual([...accountBalances(accounts, d)], [...legacyBalances(accounts, d)], `abertura=${withOpening} estornos=${withReversals}`);
    }
  });
  it('REGRESSÃO (dados reais): estorno POSTERIOR à abertura de transferência ANTERIOR à abertura não altera o saldo', () => {
    // Cadastro inicial errado: transferência de R$ 5.230,83 lançada em 23/11 (antes da abertura em 24/11) e estornada em 24/11 ("falha").
    const account = { id: 'nu', initialBalanceCents: 0, openingDate: '2026-11-24' };
    const rev = { id: 'transfers_t', kind: 'transfer', targetCollection: 'transfers', targetId: 't', fromAccountId: 'nu', toAccountId: 'cdi', amountCents: 523083, originalDate: '2026-11-23', date: '2026-11-24', reason: 'falha' };
    const data = { transfers: [{ id: 't', fromAccountId: 'nu', toAccountId: 'cdi', amountCents: 523083, status: 'cancelled', date: '2026-11-23' }], reversals: [rev] };
    const accounts = [account, { id: 'cdi', initialBalanceCents: 0, openingDate: '2026-11-24' }];
    assert.equal(accountBalances(accounts, data).get('nu'), 0);
    assert.equal(accountBalances(accounts, data).get('cdi'), 0);
  });
  it('estorno que cruza a abertura: o par inteiro fica de fora e aparece como não contado no extrato', () => {
    const account = { id: 'a1', initialBalanceCents: 100000, openingDate: '2026-04-01' };
    const rev = { id: 'incomes_i1', kind: 'income', targetCollection: 'incomes', targetId: 'i1', accountId: 'a1', amountCents: 30000, originalDate: '2026-03-10', date: '2026-06-01' };
    const data = { incomes: [{ id: 'i1', accountId: 'a1', amountCents: 30000, status: 'pending', expectedDate: '2026-03-10' }], reversals: [rev] };
    assert.equal(accountBalances([account], data).get('a1'), 100000);
    const rows = accountStatement(account, data).rows.filter((r) => r.role === 'reversed' || r.role === 'reversal');
    assert.equal(rows.length, 2);
    assert.ok(rows.every((r) => r.counts === false));
  });
  it('estorno com as DUAS datas depois da abertura (ou sem abertura): o par conta e o efeito líquido é zero', () => {
    const rev = { id: 'expenses_e1', kind: 'expense', targetCollection: 'expenses', targetId: 'e1', accountId: 'a1', amountCents: 5000, originalDate: '2026-05-10', date: '2026-06-01' };
    const data = { expenses: [{ id: 'e1', accountId: 'a1', amountCents: 5000, status: 'pending', dueDate: '2026-05-10' }], reversals: [rev] };
    for (const account of [{ id: 'a1', initialBalanceCents: 1000 }, { id: 'a1', initialBalanceCents: 1000, openingDate: '2026-04-01' }]) {
      assert.equal(accountBalances([account], data).get('a1'), 1000);
      const rows = accountStatement(account, data).rows.filter((r) => r.role === 'reversed' || r.role === 'reversal');
      assert.ok(rows.every((r) => r.counts === true));
    }
  });
});

describe('accountStatement — propriedades', () => {
  it('saldo final do extrato = accountBalances (todas as combinações, 2.700 contas)', () => {
    for (const withOpening of [false, true]) for (const withReversals of [false, true]) for (let k = 0; k < 150; k++) {
      const { accounts, d } = world({ withOpening, withReversals });
      const bal = accountBalances(accounts, d);
      for (const a of accounts) assert.equal(accountStatement(a, d).finalCents, bal.get(a.id));
    }
  });
  it('saldo corrido: cada linha parte da anterior e só muda quando o lançamento conta', () => {
    const { accounts, d } = world({ withOpening: true, withReversals: true });
    for (const a of accounts) {
      const s = accountStatement(a, d);
      let prev = s.beforeCents;
      for (const row of s.rows) { assert.equal(row.balanceCents, prev + (row.counts ? row.deltaCents : 0)); prev = row.balanceCents; }
      assert.equal(prev, s.endCents);
    }
  });
  it('período: saldo anterior + entradas − saídas = saldo no fim; e o recorte não altera o saldo final', () => {
    for (let k = 0; k < 100; k++) {
      const { accounts, d } = world({ withOpening: true, withReversals: true });
      for (const a of accounts) {
        const all = accountStatement(a, d);
        const p = accountStatement(a, d, { from: '2026-07-01', to: '2026-09-30' });
        assert.equal(p.beforeCents + p.inCents - p.outCents, p.endCents);
        assert.equal(p.finalCents, all.finalCents);
        assert.ok(p.rows.every((r) => r.date >= '2026-07-01' && r.date <= '2026-09-30'));
      }
    }
  });
  it('viagem no tempo (sem estornos): saldo do extrato na data D = saldo calculado só com lançamentos até D', () => {
    for (let k = 0; k < 100; k++) {
      const { accounts, d } = world({ withOpening: true, withReversals: false });
      const D = day();
      const upTo = (rows, f) => rows.filter((r) => typeof r[f] !== 'string' || r[f] <= D);
      const cut = { incomes: upTo(d.incomes, 'receivedDate'), expenses: upTo(d.expenses, 'paidDate'), transfers: upTo(d.transfers, 'date'), debtPayments: upTo(d.debtPayments, 'date'), goalTransactions: upTo(d.goalTransactions, 'date'), invoices: upTo(d.invoices, 'paidAt') };
      const bal = accountBalances(accounts, cut);
      for (const a of accounts) assert.equal(accountStatement(a, d, { to: D }).endCents, bal.get(a.id));
    }
  });
  it('previstos e cancelados aparecem como "pending" e NUNCA movem o saldo; includeNonMoving:false os oculta', () => {
    const a = { id: 'a', initialBalanceCents: 1000 };
    const d = { incomes: [{ id: 'i', accountId: 'a', amountCents: 500, status: 'pending', expectedDate: '2026-05-01' }], transfers: [{ id: 't', fromAccountId: 'a', toAccountId: 'z', amountCents: 300, status: 'cancelled', date: '2026-05-02' }] };
    const s = accountStatement(a, d);
    assert.deepEqual(s.rows.map((r) => r.role), ['pending', 'pending']);
    assert.equal(s.finalCents, 1000);
    assert.equal(accountStatement(a, d, { includeNonMoving: false }).rows.length, 0);
  });
  it('lançamento sem data entra no saldo e fica à parte (undated); o anterior à abertura aparece como não contado', () => {
    const a = { id: 'a', initialBalanceCents: 1000, openingDate: '2026-04-01' };
    const d = { incomes: [{ id: 'sem', accountId: 'a', amountCents: 200, status: 'received' }, { id: 'velho', accountId: 'a', amountCents: 900, status: 'received', receivedDate: '2026-01-10' }] };
    const s = accountStatement(a, d);
    assert.equal(s.undated.length, 1);
    assert.equal(s.finalCents, 1200);
    assert.equal(s.rows[0].counts, false);
    assert.equal(s.rows[0].balanceCents, 1200);
  });
  it('conta desconhecida/órfã não entra no razão', () => {
    assert.equal(ledgerEntries([{ id: 'a' }], { incomes: [{ id: 'i', accountId: 'fantasma', amountCents: 1, status: 'received', receivedDate: '2026-01-01' }] }).length, 0);
  });
});

describe('statementRange', () => {
  it('N dias corridos incluindo hoje; vazio/0 = todo o histórico', () => {
    assert.deepEqual(statementRange(30, '2026-12-04'), { from: '2026-11-05', to: '2026-12-04' });
    assert.deepEqual(statementRange(1, '2026-12-04'), { from: '2026-12-04', to: '2026-12-04' });
    assert.deepEqual(statementRange(7, '2026-03-03'), { from: '2026-02-25', to: '2026-03-03' });
    for (const v of [null, 0, '', undefined, -5, 'x']) assert.deepEqual(statementRange(v, '2026-12-04'), { from: null, to: null });
    assert.deepEqual(statementRange(30, 'invalida'), { from: null, to: null });
  });
});

describe('filterMovements (VF-FEAT-02)', () => {
  it('filterMovements: conta e período por campo de data', async () => {
    const { filterMovements } = await import('../../js/core/model.js');
    const rows = [{ id: 1, accountId: 'a', expectedDate: '2026-11-01' }, { id: 2, accountId: 'b', expectedDate: '2026-11-10' }, { id: 3, accountId: 'a', expectedDate: '2026-12-01' }, { id: 4, accountId: 'a' }];
    const ids = (f) => filterMovements(rows, f, { dateField: 'expectedDate' }).map((r) => r.id);
    assert.deepEqual(ids({ accountId: 'a' }), [1, 3, 4]);
    assert.deepEqual(ids({ from: '2026-11-05', to: '2026-11-30' }), [2]);
    assert.deepEqual(ids({ accountId: 'a', from: '2026-11-05' }), [3]);
    assert.deepEqual(ids({}), [1, 2, 3, 4]);
  });
});
