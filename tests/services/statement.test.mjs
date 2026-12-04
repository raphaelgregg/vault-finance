/** VF-FEAT-02 — serviço do extrato: leitura por conta (consultas simples), truncamento, descrições e conciliação. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { loadAccountStatementData, buildStatement, describeEntry, READ_LIMIT } from '../../js/services/statement.js';

const account = { id: 'a', institution: 'Banco', name: 'Corrente', initialBalanceCents: 10000, openingDate: '2026-01-01' };
const store = {
  accounts: [account, { id: 'b', institution: 'Outro', name: 'Poupança' }],
  incomes: [{ id: 'i1', accountId: 'a', description: 'Salário', amountCents: 50000, status: 'received', receivedDate: '2026-11-05' }],
  expenses: [{ id: 'e1', accountId: 'a', description: 'Mercado', amountCents: 7000, status: 'paid', paidDate: '2026-11-20' }, { id: 'e2', accountId: 'a', description: 'Aluguel', amountCents: 90000, status: 'pending', dueDate: '2026-12-10' }],
  transfers: [{ id: 't1', fromAccountId: 'a', toAccountId: 'b', amountCents: 2000, status: 'confirmed', date: '2026-11-25', reason: 'Reserva' }],
  debtPayments: [{ id: 'p1', accountId: 'a', debtorId: 'd1', amountCents: 3000, date: '2026-11-28' }],
  goalTransactions: [], invoices: [{ id: 'v1', accountId: 'a', cardId: 'c1', referenceMonth: '2026-10', status: 'paid', totalCents: 4000, paidAt: '2026-11-10' }],
  reversals: [{ id: 'invoices_v9', kind: 'invoice', targetCollection: 'invoices', targetId: 'v9', accountId: 'a', amountCents: 1500, originalDate: '2026-02-01', date: '2026-11-12', reason: 'Pago em duplicidade' }],
  creditCards: [{ id: 'c1', name: 'Visa' }], debtors: [{ id: 'd1', name: 'João' }], goals: [],
  invoicesById: { v9: { id: 'v9', cardId: 'c1', referenceMonth: '2026-01', status: 'closed' } },
};
const calls = [];
const io = {
  getById: async (uid, coll, id) => (coll === 'accounts' ? store.accounts.find((x) => x.id === id) ?? null : coll === 'invoices' ? store.invoicesById[id] ?? null : null),
  list: async (uid, coll, { where = [], limit } = {}) => {
    calls.push({ coll, where, limit });
    const [[field, , value] = []] = where;
    const rows = store[coll] ?? [];
    return field ? rows.filter((r) => r[field] === value) : rows;
  },
};

describe('loadAccountStatementData', () => {
  it('lê só por igualdade em um campo (sem índice composto) e junta transferências das duas pontas', async () => {
    const loaded = await loadAccountStatementData('u', 'a', io);
    for (const c of calls.filter((x) => x.where.length)) { assert.equal(c.where.length, 1); assert.equal(c.where[0][1], '=='); assert.equal(c.limit, READ_LIMIT); }
    assert.equal(loaded.data.transfers.length, 1);
    assert.deepEqual(loaded.truncated, []);
  });
  it('conta inexistente → null', async () => { assert.equal(await loadAccountStatementData('u', 'zz', io), null); });
  it('leitura com teto atingido → truncated (a tela não afirma conciliação)', async () => {
    const big = { ...io, list: async (u, c, o) => (c === 'incomes' ? Array.from({ length: READ_LIMIT }, (_, i) => ({ id: `n${i}`, accountId: 'a', amountCents: 1, status: 'received', receivedDate: '2026-02-01' })) : io.list(u, c, o)) };
    const loaded = await loadAccountStatementData('u', 'a', big);
    assert.deepEqual(loaded.truncated, ['incomes']);
    assert.equal(buildStatement(loaded, { today: '2026-12-04' }).reconciled, false);
  });
  it('erro de leitura propaga (nunca extrato parcial)', async () => {
    await assert.rejects(loadAccountStatementData('u', 'a', { ...io, list: async () => { throw Object.assign(new Error('x'), { code: 'permission-denied' }); } }), /x/);
  });
});

describe('buildStatement / describeEntry', () => {
  it('todo o período: concilia com o saldo e descreve cada lançamento', async () => {
    const loaded = await loadAccountStatementData('u', 'a', io);
    const s = buildStatement(loaded, { today: '2026-12-04' });
    // Estorno da fatura (original em 01/02 e compensação em 12/11, ambos contam): efeito líquido zero.
    assert.equal(s.finalCents, s.balanceCents);
    assert.equal(s.balanceCents, 10000 + 50000 - 7000 - 2000 + 3000 - 4000);
    assert.equal(s.reconciled, true);
    const text = Object.fromEntries(s.rows.map((r) => [`${r.kind}:${r.id}`, describeEntry(r, loaded.lookups)]));
    assert.equal(text['income:i1'], 'Salário');
    assert.equal(text['transferOut:t1'], 'Para Outro — Poupança — Reserva');
    assert.equal(text['debtPayment:p1'], 'João');
    assert.equal(text['invoice:v1'], 'Visa — fatura 10/2026');
    assert.equal(text['reversal:invoices_v9'], 'Estorno de fatura de cartão: Pago em duplicidade');
    assert.equal(text['invoice:v9'], 'Visa — fatura 01/2026'); // fatura estornada buscada por id (perdeu o accountId)
  });
  it('últimos N dias: saldo anterior correto e previstos futuros fora do período', async () => {
    const loaded = await loadAccountStatementData('u', 'a', io);
    const s = buildStatement(loaded, { days: 10, today: '2026-11-30' }); // 21/11 a 30/11
    assert.deepEqual(s.rows.filter((r) => r.role === 'effective').map((r) => r.id), ['t1', 'p1']);
    assert.equal(s.beforeCents, 10000 + 50000 - 7000 - 4000);
    assert.equal(s.reconciled, true);
  });
});

describe('entryStatusLabel', () => {
  it('cada situação tem texto próprio e deixa claro quando NÃO conta no saldo', async () => {
    const { entryStatusLabel } = await import('../../js/services/statement.js');
    assert.equal(entryStatusLabel({ role: 'effective', counts: true }), 'Realizado');
    assert.equal(entryStatusLabel({ role: 'effective', counts: false }), 'Anterior à abertura (não conta)');
    assert.equal(entryStatusLabel({ role: 'pending', status: 'pending' }), 'Previsto (não conta)');
    assert.equal(entryStatusLabel({ role: 'pending', status: 'cancelled' }), 'Cancelado (não conta)');
    assert.equal(entryStatusLabel({ role: 'reversed', counts: true }), 'Estornado (original)');
    assert.equal(entryStatusLabel({ role: 'reversed', counts: false }), 'Estornado (original — par do estorno não conta no saldo)');
    assert.equal(entryStatusLabel({ role: 'reversal', counts: true }), 'Estorno');
    assert.equal(entryStatusLabel({ role: 'reversal', counts: false }), 'Estorno (não conta no saldo)');
  });
});

describe('descrição das linhas estornadas (dados reais)', () => {
  it('transferência e meta estornadas usam rótulo e descrição próprios (nada de "transfer" cru)', async () => {
    const { ENTRY_LABELS } = await import('../../js/services/statement.js');
    assert.equal(ENTRY_LABELS.transfer, 'Transferência');
    assert.equal(ENTRY_LABELS.goalTransaction, 'Meta');
    const lookups = { accounts: new Map([['a', { id: 'a', institution: 'Nubank', name: '001' }], ['b', { id: 'b', institution: 'Itaú', name: '001' }]]), docs: { transfers: new Map([['t', { id: 't', fromAccountId: 'a', toAccountId: 'b', reason: 'Movimentação' }]]) } };
    assert.equal(describeEntry({ kind: 'transfer', collection: 'transfers', id: 't', deltaCents: -100 }, lookups), 'Para Itaú — 001 — Movimentação');
    assert.equal(describeEntry({ kind: 'transfer', collection: 'transfers', id: 't', deltaCents: 100 }, lookups), 'De Nubank — 001 — Movimentação');
    assert.equal(describeEntry({ kind: 'reversal', of: 'transfer', reason: 'falha' }, lookups), 'Estorno de transferência: falha');
  });
});
