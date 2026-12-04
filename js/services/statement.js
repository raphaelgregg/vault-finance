/**
 * Extrato auditável de uma conta (VF-FEAT-02): lê TODOS os lançamentos que tocam a conta (receitas, despesas — em
 * qualquer status, para mostrar também o previsto —, transferências nas duas pontas, recebimentos de devedores, metas,
 * faturas pagas e estornos) e monta o extrato com o mesmo razão que calcula o saldo (`ledgerEntries`).
 * Só consultas por igualdade em UM campo (`accountId`/`fromAccountId`/`toAccountId`): índices automáticos, sem índice
 * composto novo. Cada coleção é lida até `READ_LIMIT`; `truncated` lista as que atingiram o teto (extrato incompleto →
 * a tela não afirma conciliação). Leitura negada/erro propaga: nunca se exibe extrato parcial como se fosse completo.
 */
import { COLLECTIONS } from '../utils/constants.js';
import { list, getById } from './firestore.js';
import { READ_LIMIT } from './balances.js';
import { accountLabel, accountBalances, accountStatement, statementRange } from '../core/model.js';
import { monthIsoToBr } from '../utils/dateText.js';
import { centsToMoneyString } from '../utils/money.js';
import { toCsv } from '../utils/csv.js';

export { READ_LIMIT, statementRange };

/** Rótulos dos tipos de lançamento (extrato). */
export const ENTRY_LABELS = Object.freeze({
  income: 'Receita',
  expense: 'Despesa',
  transferIn: 'Transferência recebida',
  transferOut: 'Transferência enviada',
  debtPayment: 'Recebimento de devedor',
  goal: 'Meta',
  invoice: 'Fatura de cartão',
  transfer: 'Transferência',
  goalTransaction: 'Meta',
  reversal: 'Estorno',
});

const unique = (rows) => [...new Map(rows.map((r) => [r.id, r])).values()];

/**
 * Carrega os dados do extrato de `accountId`. Retorna { account, data, truncated, lookups } ou lança erro de leitura.
 * `io.list`/`io.getById` injetáveis (testes).
 */
export async function loadAccountStatementData(uid, accountId, io = {}) {
  const fetchList = io.list ?? list;
  const fetchById = io.getById ?? getById;
  const account = await fetchById(uid, COLLECTIONS.accounts, accountId);
  if (!account) return null;
  const by = (collection, field) => fetchList(uid, collection, { where: [[field, '==', accountId]], limit: READ_LIMIT });
  const [incomes, expenses, invoices, debtPayments, goalTransactions, out, inn, revAccount, revFrom, revTo, accounts, cards, debtors, goals] = await Promise.all([
    by(COLLECTIONS.incomes, 'accountId'),
    by(COLLECTIONS.expenses, 'accountId'),
    by(COLLECTIONS.invoices, 'accountId'),
    by(COLLECTIONS.debtPayments, 'accountId'),
    by(COLLECTIONS.goalTransactions, 'accountId'),
    by(COLLECTIONS.transfers, 'fromAccountId'),
    by(COLLECTIONS.transfers, 'toAccountId'),
    by(COLLECTIONS.reversals, 'accountId'),
    by(COLLECTIONS.reversals, 'fromAccountId'), // estornos de transferência não têm `accountId`
    by(COLLECTIONS.reversals, 'toAccountId'),
    fetchList(uid, COLLECTIONS.accounts, { limit: 200 }),
    fetchList(uid, COLLECTIONS.creditCards, { limit: 200 }),
    fetchList(uid, COLLECTIONS.debtors, { limit: 200 }),
    fetchList(uid, COLLECTIONS.goals, { limit: 200 }),
  ]);
  const reads = { incomes, expenses, invoices, debtPayments, goalTransactions, transfersOut: out, transfersIn: inn, reversalsByAccount: revAccount, reversalsFrom: revFrom, reversalsTo: revTo };
  const truncated = Object.entries(reads).filter(([, rows]) => rows.length >= READ_LIMIT).map(([name]) => name);
  const reversals = unique([...revAccount, ...revFrom, ...revTo]);
  // Fatura estornada perde `accountId` (volta a "fechada"): o documento não vem pela consulta da conta — busca só as estornadas.
  const known = new Set(invoices.map((v) => v.id));
  const reversedInvoices = (await Promise.all(reversals.filter((r) => r.targetCollection === COLLECTIONS.invoices && !known.has(r.targetId)).map((r) => fetchById(uid, COLLECTIONS.invoices, r.targetId).catch(() => null)))).filter(Boolean);
  const data = { incomes, expenses, invoices, debtPayments, goalTransactions, transfers: unique([...out, ...inn]), reversals };
  const lookups = {
    accounts: new Map(accounts.map((a) => [a.id, a])),
    cards: new Map(cards.map((c) => [c.id, c])),
    debtors: new Map(debtors.map((d) => [d.id, d])),
    goals: new Map(goals.map((g) => [g.id, g])),
    docs: {
      incomes: new Map(incomes.map((r) => [r.id, r])),
      expenses: new Map(expenses.map((r) => [r.id, r])),
      transfers: new Map(data.transfers.map((r) => [r.id, r])),
      debtPayments: new Map(debtPayments.map((r) => [r.id, r])),
      goalTransactions: new Map(goalTransactions.map((r) => [r.id, r])),
      invoices: new Map([...invoices, ...reversedInvoices].map((r) => [r.id, r])),
    },
  };
  return { account, data, truncated, lookups };
}

/** Descrição legível de um lançamento do extrato (pura): usa o documento de origem quando existe. */
export function describeEntry(entry, lookups = {}) {
  const doc = lookups.docs?.[entry.collection]?.get(entry.id);
  const nameOf = (map, id, field = 'name') => (id && map?.get(id)?.[field]) || '';
  const accountName = (id) => { const a = lookups.accounts?.get(id); return a ? accountLabel(a) : '(conta removida)'; };
  switch (entry.kind) {
    case 'income':
    case 'expense':
      return doc?.description || '—';
    case 'transfer':
      if (entry.deltaCents >= 0) return `De ${accountName(doc?.fromAccountId)}${doc?.reason ? ` — ${doc.reason}` : ''}`;
      return `Para ${accountName(doc?.toAccountId)}${doc?.reason ? ` — ${doc.reason}` : ''}`;
    case 'transferOut':
      return `Para ${accountName(doc?.toAccountId)}${doc?.reason ? ` — ${doc.reason}` : ''}`;
    case 'transferIn':
      return `De ${accountName(doc?.fromAccountId)}${doc?.reason ? ` — ${doc.reason}` : ''}`;
    case 'debtPayment':
      return [nameOf(lookups.debtors, doc?.debtorId) || 'Devedor', doc?.notes].filter(Boolean).join(' — ');
    case 'goal':
    case 'goalTransaction':
      return [nameOf(lookups.goals, doc?.goalId) || 'Meta', doc?.type === 'deposit' ? 'aporte' : 'resgate'].join(' — ');
    case 'invoice': {
      const card = nameOf(lookups.cards, doc?.cardId) || 'Cartão';
      return doc?.referenceMonth ? `${card} — fatura ${monthIsoToBr(doc.referenceMonth)}` : card;
    }
    case 'reversal':
      return `Estorno de ${(ENTRY_LABELS[entry.of] ?? entry.of ?? 'lançamento').toLowerCase()}${entry.reason ? `: ${entry.reason}` : ''}`;
    default:
      return '—';
  }
}

/**
 * Extrato pronto para a tela: recorta o período (`days` = N dias corridos até `today`, ou null = todo o histórico) e
 * confere o resultado com `accountBalances` (mesmo razão). `reconciled` só é verdadeiro com leitura COMPLETA.
 */
export function buildStatement(loaded, { days = null, today, includeNonMoving = true } = {}) {
  const { account, data, truncated } = loaded;
  const range = statementRange(days, today);
  const statement = accountStatement(account, data, { ...range, includeNonMoving });
  const balanceCents = accountBalances([account], data).get(account.id) ?? 0;
  const complete = truncated.length === 0;
  return {
    ...statement,
    range,
    balanceCents,
    truncated,
    // O extrato explica o saldo: abertura + lançamentos que contam = saldo atual (identidade aritmética; não substitui a
    // Central de validação, que recalcula do cru). Falso se a leitura foi cortada.
    reconciled: complete && statement.finalCents === balanceCents && statement.beforeCents + statement.inCents - statement.outCents === statement.endCents,
  };
}

/** Texto da situação do lançamento no extrato. */
export function entryStatusLabel(entry) {
  if (entry.role === 'pending') return entry.status === 'cancelled' ? 'Cancelado (não conta)' : 'Previsto (não conta)';
  // Par de estorno: efeito líquido zero; fora do saldo quando alguma das datas é anterior à abertura.
  if (entry.role === 'reversed') return entry.counts ? 'Estornado (original)' : 'Estornado (original — par do estorno não conta no saldo)';
  if (entry.role === 'reversal') return entry.counts ? 'Estorno' : 'Estorno (não conta no saldo)';
  return entry.counts ? 'Realizado' : 'Anterior à abertura (não conta)';
}

const signedMoney = (cents) => `${cents < 0 ? '-' : ''}${centsToMoneyString(Math.abs(cents))}`;

/** Destino (página) do lançamento de origem, para o link "ver" do extrato. */
export const ENTRY_PAGES = Object.freeze({ incomes: 'receitas.html', expenses: 'despesas.html', transfers: 'transferencias.html', debtPayments: 'devedores.html', goalTransactions: 'metas.html', invoices: 'cartoes.html' });

/** CSV do extrato (mesmas linhas da tela, valores com sinal e vírgula decimal; saldo anterior na primeira linha). Puro. */
export function statementToCsv(statement, lookups = {}) {
  const headers = ['Data', 'Tipo', 'Descrição', 'Situação', 'Valor', 'Conta para o saldo', 'Saldo'];
  const rows = [['', 'Saldo anterior', '', '', '', '', signedMoney(statement.beforeCents)]];
  for (const e of statement.rows) {
    rows.push([e.date, ENTRY_LABELS[e.kind] ?? ENTRY_LABELS[e.of] ?? e.kind, describeEntry(e, lookups), entryStatusLabel(e), signedMoney(e.deltaCents), e.counts ? 'sim' : 'não', signedMoney(e.balanceCents)]);
  }
  for (const e of statement.undated) rows.push(['(sem data)', ENTRY_LABELS[e.kind] ?? e.kind, describeEntry(e, lookups), entryStatusLabel(e), signedMoney(e.deltaCents), e.counts ? 'sim' : 'não', '']);
  rows.push(['', 'Saldo no fim do período', '', '', '', '', signedMoney(statement.endCents)]);
  return toCsv(headers, rows);
}
