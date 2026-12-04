/** VF-FEAT-03: Disponível × Investido, agrupamento por banco e visão de um banco (puro + serviço + dashboard). */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { accountBalances } from '../../js/core/model.js';
import { balanceBreakdownCents, institutionKey, institutionGroups, totalBalanceCents } from '../../js/core/aggregates.js';
import { bankOverview } from '../../js/core/bankOverview.js';
import { loadBankOverview } from '../../js/services/bankOverview.js';
import { loadBalances } from '../../js/services/balances.js';
import { loadDashboard } from '../../js/services/dashboard.js';

const uid = 'u1';
const accounts = [
  { id: 'nc', institution: 'Nubank', name: 'Conta', type: 'checking', status: 'active', initialBalanceCents: 100000 },
  { id: 'n100', institution: ' nubank ', name: 'CDI 100', type: 'investment', status: 'active', initialBalanceCents: 882240 },
  { id: 'n120', institution: 'NÚBANK', name: 'CDI 120', type: 'investment', status: 'active', initialBalanceCents: 929616 },
  { id: 'it', institution: 'Itaú', name: 'Corrente', type: 'checking', status: 'active', initialBalanceCents: 252224 },
  { id: 'old', institution: 'Nubank', name: 'Antiga', type: 'checking', status: 'archived', initialBalanceCents: 99999 },
];
const movements = {
  incomes: [
    { id: 'i1', accountId: 'nc', status: 'received', amountCents: 500000, receivedDate: '2026-12-02', description: 'Salário' },
    { id: 'i2', accountId: 'it', status: 'received', amountCents: 10000, receivedDate: '2026-12-03', description: 'Outro banco' },
  ],
  expenses: [
    { id: 'e1', accountId: 'nc', status: 'paid', amountCents: 120000, paidDate: '2026-12-03', description: 'Aluguel' },
    { id: 'e2', accountId: 'nc', status: 'paid', amountCents: 5000, paidDate: '2026-11-10', description: 'Mercado' },
  ],
  transfers: [
    { id: 't1', status: 'confirmed', fromAccountId: 'nc', toAccountId: 'n100', amountCents: 200000, date: '2026-12-01', reason: 'Aporte' },
    { id: 't2', status: 'confirmed', fromAccountId: 'it', toAccountId: 'nc', amountCents: 30000, date: '2026-12-02', reason: '' },
  ],
  debtPayments: [], goalTransactions: [], invoices: [], reversals: [],
};
const balances = accountBalances(accounts, movements);

describe('balanceBreakdownCents / institutionGroups', () => {
  it('separa disponível (sem investimento) de investido e ignora contas não ativas', () => {
    const b = balanceBreakdownCents(accounts, balances);
    assert.equal(b.investedCents, 882240 + 200000 + 929616);
    assert.equal(b.availableCents, 100000 + 500000 - 120000 - 5000 - 200000 + 30000 + 252224 - 30000 + 10000);
    assert.equal(b.totalCents, b.availableCents + b.investedCents);
    assert.equal(b.totalCents, totalBalanceCents(accounts, balances));
  });
  it('institutionKey ignora acento, caixa e espaços', () => {
    assert.equal(institutionKey('  NÚBANK '), 'nubank');
    assert.equal(institutionKey(undefined), '');
  });
  it('agrupa por banco com disponível/investido/total, maior total primeiro, sem conta arquivada', () => {
    const groups = institutionGroups(accounts, balances);
    assert.deepEqual(groups.map((g) => g.key), ['nubank', 'itau']);
    const nu = groups[0];
    assert.equal(nu.accountCount, 3);
    assert.deepEqual(nu.accountIds, ['nc', 'n100', 'n120']);
    assert.equal(nu.availableCents, balances.get('nc'));
    assert.equal(nu.investedCents, balances.get('n100') + balances.get('n120'));
    assert.equal(nu.totalCents, nu.availableCents + nu.investedCents);
    assert.equal(nu.name, 'Nubank');
  });
});

describe('bankOverview (puro)', () => {
  const base = {
    institution: 'nubank', accounts, balances, movements, month: '2026-12', today: '2026-12-04',
    goals: [
      { id: 'g1', name: 'Reserva', status: 'active', accountId: 'n100', targetCents: 2000000 },
      { id: 'g2', name: 'Outro banco', status: 'active', accountId: 'it', targetCents: 100 },
      { id: 'g3', name: 'Cancelada', status: 'cancelled', accountId: 'n100', targetCents: 100 },
    ],
    cards: [{ id: 'c1', name: 'Nu Roxinho', brand: 'Mastercard', status: 'active', limitCents: 500000, accountId: 'nc' }, { id: 'c2', name: 'Itaú', status: 'active', limitCents: 1, accountId: 'it' }],
    invoices: [{ id: 'v1', cardId: 'c1', status: 'closed', referenceMonth: '2026-12', dueDate: '2026-12-20', totalCents: 30000 }],
    purchases: [{ id: 'p1', cardId: 'c1', invoiceId: 'v1', amountCents: 30000 }],
    pendingExpenses: [
      { id: 'e3', accountId: 'nc', status: 'pending', dueDate: '2026-12-10', amountCents: 7000, description: 'Internet' },
      { id: 'e4', accountId: 'it', status: 'pending', dueDate: '2026-12-11', amountCents: 9000, description: 'Outro banco' },
    ],
    subscriptions: [{ id: 's1', accountId: 'nc', status: 'active', nextChargeDate: '2026-12-15', name: 'Spotify', amountCents: 2000 }],
  };

  it('null quando o banco não tem conta ativa', () => {
    assert.equal(bankOverview({ ...base, institution: 'Inexistente' }), null);
  });

  it('totais do banco, contas ordenadas (corrente antes de investimentos) e ganho estimado só em investimento', () => {
    const o = bankOverview(base);
    assert.equal(o.name, 'Nubank');
    assert.equal(o.availableCents, balances.get('nc'));
    assert.equal(o.investedCents, balances.get('n100') + balances.get('n120'));
    assert.deepEqual(o.accounts.map((a) => a.id), ['nc', 'n100', 'n120']);
    const cdi100 = o.accounts.find((a) => a.id === 'n100');
    assert.equal(cdi100.netTransfersCents, 200000); // aporte (transferência recebida)
    assert.equal(cdi100.gainCents, 0); // saldo = abertura + aporte → sem ganho lançado
    assert.equal(o.accounts.find((a) => a.id === 'nc').gainCents, null);
    assert.equal(o.accounts.find((a) => a.id === 'nc').netTransfersCents, null);
  });

  it('resultado do mês só das contas do banco e série dos últimos 6 meses', () => {
    const o = bankOverview(base);
    assert.deepEqual(o.result, { incomeCents: 500000, expenseCents: 120000, resultCents: 380000 });
    assert.equal(o.series.length, 6);
    assert.deepEqual(o.series.map((s) => s.month), ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
    assert.equal(o.series[4].expenseCents, 5000);
    assert.equal(o.series[5].resultCents, 380000);
  });

  it('lançamentos recentes: só do banco, mais novos primeiro, transferência entre contas do banco aparece uma vez e marcada como interna', () => {
    const o = bankOverview(base);
    assert.ok(o.recent.every((r) => ['nc', 'n100', 'n120'].includes(r.accountId)));
    assert.equal(o.recent[0].date, '2026-12-03');
    const internal = o.recent.filter((r) => r.internal);
    assert.equal(internal.length, 1); // as duas pontas de nc → n100 viram UMA linha (a entrada, no CDI)
    assert.equal(internal[0].id, 't1');
    assert.equal(internal[0].accountId, 'n100');
    assert.equal(internal[0].accountLabel, 'nubank — CDI 100'); // rótulo usa a grafia da própria conta
    assert.equal(o.recent.filter((r) => r.id === 't1').length, 1);
    const fromOther = o.recent.find((r) => r.id === 't2'); // veio do Itaú: não é interna
    assert.equal(fromOther.internal, false);
    assert.equal(fromOther.accountId, 'nc');
  });

  it('vencimentos, cartões e metas só do banco (meta vinculada segue o saldo da conta; cancelada fora)', () => {
    const o = bankOverview(base);
    assert.deepEqual(o.upcoming.map((u) => u.label), ['Internet', 'Spotify']);
    assert.equal(o.pendingTotalCents, 9000);
    assert.deepEqual(o.cards.rows.map((c) => c.name), ['Nu Roxinho']);
    assert.equal(o.cards.dueCents, 30000);
    assert.deepEqual(o.goals.map((g) => g.id), ['g1']);
    assert.equal(o.goals[0].savedCents, balances.get('n100'));
    assert.equal(o.goals[0].linked, true);
    assert.equal(o.goals[0].percent, Math.floor((balances.get('n100') * 100) / 2000000));
  });

  it('meta com movimentos próprios usa aportes − resgates (modo legado)', () => {
    const m = { ...movements, goalTransactions: [{ id: 'x1', goalId: 'g1', accountId: 'nc', type: 'deposit', amountCents: 5000, date: '2026-12-01' }] };
    const o = bankOverview({ ...base, movements: m, balances: accountBalances(accounts, m) });
    assert.equal(o.goals[0].linked, false);
    assert.equal(o.goals[0].savedCents, 5000);
  });

  it('ganho estimado aparece quando o saldo supera abertura + aportes (rendimento via receita na conta de investimento)', () => {
    const m = { ...movements, incomes: [...movements.incomes, { id: 'i9', accountId: 'n100', status: 'received', amountCents: 7777, receivedDate: '2026-12-04', description: 'Rendimento' }] };
    const o = bankOverview({ ...base, movements: m, balances: accountBalances(accounts, m) });
    assert.equal(o.accounts.find((a) => a.id === 'n100').gainCents, 7777);
  });
});

describe('loadBankOverview (serviço)', () => {
  const tables = {
    accounts,
    incomes: movements.incomes, expenses: movements.expenses, transfers: movements.transfers,
    debtPayments: [], goalTransactions: [], invoices: [], reversals: [],
    goals: [{ id: 'g1', name: 'Reserva', status: 'active', accountId: 'n100', targetCents: 2000000 }],
    creditCards: [], cardPurchases: [], subscriptions: [], debtors: [],
  };
  const io = {
    now: () => new Date('2026-12-04T15:00:00Z'),
    list: async (u, c, opts = {}) => {
      const rows = tables[c] ?? [];
      return (opts.where ?? []).reduce((acc, [f, , v]) => acc.filter((r) => r[f] === v), rows);
    },
  };

  it('lê o que falta, reaproveita os saldos e entrega lookups para descrever lançamentos', async () => {
    const loaded = await loadBalances(uid, accounts, io);
    const { overview, lookups, truncated } = await loadBankOverview(uid, 'Nubank', { accounts, loaded }, io);
    assert.deepEqual(truncated, []);
    assert.equal(overview.month, '2026-12');
    assert.equal(overview.totalCents, overview.availableCents + overview.investedCents);
    assert.equal(overview.goals[0].name, 'Reserva');
    assert.equal(lookups.docs.incomes.get('i1').description, 'Salário');
    assert.equal(lookups.accounts.get('nc').name, 'Conta');
  });

  it('banco inexistente → overview null; teto de leitura aparece em truncated', async () => {
    const loaded = await loadBalances(uid, accounts, io);
    assert.equal((await loadBankOverview(uid, 'Zzz', { accounts, loaded }, io)).overview, null);
    const capped = { ...loaded, truncated: ['incomes'] };
    assert.deepEqual((await loadBankOverview(uid, 'Nubank', { accounts, loaded: capped }, io)).truncated, ['incomes']);
  });
});

describe('dashboard — disponível × investido', () => {
  it('Posição líquida e previsão usam só o disponível; total continua o patrimônio', async () => {
    const tables = {
      accounts: [
        { id: 'c', status: 'active', type: 'checking', institution: 'A', initialBalanceCents: 100000 },
        { id: 'i', status: 'active', type: 'investment', institution: 'A', initialBalanceCents: 900000 },
      ],
      incomes: [], expenses: [], transfers: [], debtPayments: [], goalTransactions: [],
    };
    const io = {
      now: () => new Date('2026-12-04T12:00:00Z'),
      list: async (u, c) => tables[c] ?? [],
    };
    const d = await loadDashboard(uid, io);
    assert.equal(d.totalBalanceCents, 1000000);
    assert.equal(d.availableBalanceCents, 100000);
    assert.equal(d.investedBalanceCents, 900000);
    assert.equal(d.netPositionCents, 100000); // 100.000 disponível + 0 devedores − 0 faturas
    assert.equal(d.monthlyForecast.balanceCents, 100000);
  });
});
