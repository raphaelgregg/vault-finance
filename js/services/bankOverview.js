/**
 * Serviço da visão por banco: lê só o que a tela de Bancos ainda não tem (metas, cartões, faturas, compras, despesas
 * pendentes, assinaturas e devedores para descrever lançamentos) e delega o cálculo a `core/bankOverview.js` (puro).
 * Não grava nada. Saldos e movimentos realizados vêm do chamador (`loadBalances`), sem releitura.
 * Leituras (≤ READ_LIMIT cada; consultas só por igualdade de um campo, sem índice composto novo): goals, creditCards,
 * invoices, cardPurchases, expenses pendentes, subscriptions ativas, debtors.
 */
import { COLLECTIONS } from '../utils/constants.js';
import { list } from './firestore.js';
import { READ_LIMIT } from './balances.js';
import { bankOverview } from '../core/bankOverview.js';
import { todayInAppZone } from '../utils/dates.js';

/**
 * Retorna { overview, lookups, truncated } (overview = null se o banco não tem conta ativa).
 * `loaded` = resultado de `loadBalances`; `io.list`/`io.now` injetáveis (testes). `truncated` = leituras que atingiram o teto.
 */
export async function loadBankOverview(uid, institution, { accounts, loaded, month = null } = {}, io = {}) {
  const fetchList = io.list ?? list;
  const today = todayInAppZone(io.now ? io.now() : new Date());
  const currentMonth = today.slice(0, 7);
  const capped = (collection, extra = {}) => fetchList(uid, collection, { limit: READ_LIMIT, ...extra });
  const [goals, cards, invoices, purchases, pendingExpenses, subscriptions, debtors] = await Promise.all([
    capped(COLLECTIONS.goals),
    capped(COLLECTIONS.creditCards),
    capped(COLLECTIONS.invoices),
    capped(COLLECTIONS.cardPurchases),
    capped(COLLECTIONS.expenses, { where: [['status', '==', 'pending']] }),
    capped(COLLECTIONS.subscriptions, { where: [['status', '==', 'active']] }),
    capped(COLLECTIONS.debtors),
  ]);
  const reads = { goals, cards, invoices, purchases, pendingExpenses, subscriptions, debtors };
  const truncated = [...(loaded.truncated ?? []), ...Object.entries(reads).filter(([, rows]) => rows.length >= READ_LIMIT).map(([name]) => name)];
  const overview = bankOverview({
    institution, accounts, balances: loaded.balances, movements: loaded.movements,
    goals, cards, invoices, purchases, pendingExpenses, subscriptions, month: month ?? currentMonth, today,
  });
  const byId = (rows) => new Map(rows.map((row) => [row.id, row]));
  const m = loaded.movements;
  // Mesma forma de `lookups` do extrato (`describeEntry`): documentos de origem por coleção + tabelas de apoio.
  const lookups = {
    accounts: byId(accounts), cards: byId(cards), debtors: byId(debtors), goals: byId(goals),
    docs: {
      incomes: byId(m.incomes), expenses: byId(m.expenses), transfers: byId(m.transfers), debtPayments: byId(m.debtPayments),
      goalTransactions: byId(m.goalTransactions), invoices: byId(m.invoices),
    },
  };
  return { overview, lookups, truncated };
}
