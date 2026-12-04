/**
 * Visão de UM banco (instituição) — PURO (sem DOM, sem rede). Nada é gravado: tudo deriva dos documentos recebidos.
 * Um banco = todas as contas ATIVAS com a mesma instituição (`institutionKey`): corrente, carteira, investimentos etc.
 * Recebe listas já lidas (todas as contas; movimentos realizados do usuário; metas, cartões, faturas, compras, despesas
 * pendentes e assinaturas) e filtra o que pertence às contas do banco.
 */
import {
  accountLabel, ACCOUNT_TYPES, addMonths, allocateLinkedGoalBalances, cardLimitUsage, goalProgressPercent, goalSavedCents, ledgerEntries,
} from './model.js';
import {
  INVESTMENT_ACCOUNT_TYPE, balanceBreakdownCents, cardsOverview, institutionKey, monthlySeries, periodResult, upcomingDue,
} from './aggregates.js';
import { monthBounds } from '../utils/dates.js';

const TYPE_LABELS = Object.fromEntries(ACCOUNT_TYPES.map((t) => [t.value, t.label]));
const cents = (value) => (Number.isInteger(value) ? value : Number(value) || 0);
const RECENT_LIMIT = 10;
const SERIES_MONTHS = 6;

/**
 * @param {object} input
 * @param {string} input.institution   nome (ou chave) da instituição escolhida
 * @param {object[]} input.accounts    TODAS as contas do usuário
 * @param {Map<string, number>} input.balances  saldo derivado de cada conta (`accountBalances`)
 * @param {object} input.movements     { incomes, expenses, transfers, debtPayments, goalTransactions, invoices, reversals } realizados
 * @param {string} input.month         mês de referência "AAAA-MM"
 * @param {string} input.today         "AAAA-MM-DD"
 * Retorna null se o banco não tem conta ativa; senão o resumo do banco (ver campos abaixo).
 */
export function bankOverview({
  institution, accounts = [], balances = new Map(), movements = {}, goals = [], cards = [], invoices = [], purchases = [],
  pendingExpenses = [], subscriptions = [], month, today,
} = {}) {
  const key = institutionKey(institution);
  const bankAccounts = accounts.filter((a) => a?.status === 'active' && institutionKey(a.institution) === key);
  if (!bankAccounts.length) return null;
  const ids = new Set(bankAccounts.map((a) => a.id));
  const own = (row) => ids.has(row?.accountId);
  const { incomes = [], expenses = [], transfers = [], debtPayments = [], goalTransactions = [], invoices: paidInvoices = [], reversals = [] } = movements;

  const breakdown = balanceBreakdownCents(bankAccounts, balances);

  // Razão só das contas do banco: a outra ponta de uma transferência para outro banco fica de fora (conta desconhecida).
  const entries = ledgerEntries(bankAccounts, { incomes, expenses, transfers, debtPayments, goalTransactions, invoices: paidInvoices, reversals });
  const transferById = new Map(transfers.map((t) => [t.id, t]));
  const netTransfers = new Map();
  for (const e of entries) {
    if (!e.counts || e.role !== 'effective' || (e.kind !== 'transferIn' && e.kind !== 'transferOut')) continue;
    netTransfers.set(e.accountId, (netTransfers.get(e.accountId) ?? 0) + e.deltaCents);
  }

  const accountRows = bankAccounts.map((a) => {
    const openingCents = cents(a.initialBalanceCents);
    const balanceCents = balances.get(a.id) ?? 0;
    const investment = a.type === INVESTMENT_ACCOUNT_TYPE;
    const netTransfersCents = netTransfers.get(a.id) ?? 0;
    return {
      id: a.id, label: accountLabel(a), type: a.type, typeLabel: TYPE_LABELS[a.type] ?? '', openingCents, balanceCents,
      investment,
      // Só investimento: aportes líquidos (transferências) e o ganho estimado = saldo − abertura − aportes líquidos.
      netTransfersCents: investment ? netTransfersCents : null,
      gainCents: investment ? balanceCents - openingCents - netTransfersCents : null,
    };
  }).sort((x, y) => Number(x.investment) - Number(y.investment) || y.balanceCents - x.balanceCents || x.label.localeCompare(y.label));

  // Resultado realizado do mês e dos últimos meses, só nas contas do banco.
  const bounds = monthBounds(month);
  const bankIncomes = incomes.filter(own);
  const bankExpenses = expenses.filter(own);
  const result = periodResult(bankIncomes, bankExpenses, bounds?.start ?? null, bounds?.end ?? null);
  const series = monthlySeries(bankIncomes, bankExpenses, addMonths(month, -(SERIES_MONTHS - 1)), month);

  // Últimos lançamentos que contaram no saldo (mais recentes primeiro).
  // Transferência entre duas contas do mesmo banco tem duas pontas: vira UMA linha (a entrada), marcada como interna.
  const labelById = new Map(accountRows.map((a) => [a.id, a.label]));
  const recent = entries
    .filter((e) => e.counts && e.role === 'effective' && e.date)
    .map((e, order) => {
      const transfer = e.collection === 'transfers' ? transferById.get(e.id) : null;
      return {
        ...e, order, accountLabel: labelById.get(e.accountId) ?? '',
        internal: Boolean(transfer && ids.has(transfer.fromAccountId) && ids.has(transfer.toAccountId)),
      };
    })
    .filter((e) => !(e.internal && e.deltaCents < 0))
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.order - a.order))
    .slice(0, RECENT_LIMIT);

  const upcoming = upcomingDue({
    expenses: pendingExpenses.filter(own), subscriptions: subscriptions.filter(own), invoices: [], today,
  });

  const bankCards = cards.filter((c) => ids.has(c?.accountId));
  const bankCardIds = new Set(bankCards.map((c) => c.id));
  const cardsView = cardsOverview({
    cards: bankCards,
    invoices: invoices.filter((i) => bankCardIds.has(i.cardId)),
    purchases: purchases.filter((p) => bankCardIds.has(p.cardId)),
    today,
    usedFn: cardLimitUsage,
  });

  // Metas ligadas às contas do banco: em modo "conta vinculada" o progresso é a parcela do saldo; com movimentos próprios, aportes − resgates.
  const bankGoals = goals.filter((g) => g?.status !== 'cancelled' && ids.has(g?.accountId));
  const txCounts = new Map();
  for (const t of goalTransactions) txCounts.set(t.goalId, (txCounts.get(t.goalId) ?? 0) + 1);
  const allocated = allocateLinkedGoalBalances(bankGoals, balances, txCounts);
  const goalRows = bankGoals.map((g) => {
    const linked = allocated.has(g.id);
    const savedCents = linked ? allocated.get(g.id) : goalSavedCents(goalTransactions.filter((t) => t.goalId === g.id), reversals);
    return {
      id: g.id, name: g.name, status: g.status, targetCents: cents(g.targetCents), savedCents, linked,
      accountLabel: accountLabel(bankAccounts.find((a) => a.id === g.accountId)),
      percent: goalProgressPercent(savedCents, g.targetCents),
    };
  }).sort((a, b) => b.percent - a.percent || String(a.name).localeCompare(String(b.name)));

  return {
    name: bankAccounts[0].institution, key, month,
    availableCents: breakdown.availableCents, investedCents: breakdown.investedCents, totalCents: breakdown.totalCents,
    accounts: accountRows, result, series, recent, upcoming, cards: cardsView, goals: goalRows,
    pendingTotalCents: upcoming.reduce((t, u) => t + u.amountCents, 0),
  };
}
