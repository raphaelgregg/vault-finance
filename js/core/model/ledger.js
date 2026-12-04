/**
 * Rótulo de conta, filtros de listagem e derivações financeiras. Saldo NUNCA é gravado: é sempre calculado a partir das movimentações.
 * Parte do modelo financeiro puro (js/core/model.js reexporta tudo; sem Firebase nem DOM).
 */

import { parseIsoDate, dateToIsoDate } from '../../utils/dates.js';

/**
 * Rótulo de exibição de uma conta (selects, listas, mensagens). Puro.
 * "Instituição — Conta" quando ambos existem e diferem; só um deles quando o outro falta ou são iguais
 * (sem caixa/acento); nunca separador sobrando.
 */
export function accountLabel(account) {
  const fold = (v) => String(v ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
  const institution = String(account?.institution ?? '').trim();
  const name = String(account?.name ?? '').trim();
  if (!institution) return name || '—';
  if (!name || fold(name) === fold(institution)) return institution;
  return `${institution} — ${name}`;
}

/**
 * Filtra movimentações por status, mês e categoria.
 *
 * IMPORTANTE (limitação conhecida): o filtro é client-side sobre a lista já
 * carregada. Vale enquanto a listagem não for paginada; com paginação futura,
 * migrar para options.where no serviço (campos únicos, sem índice composto novo).
 *
 * @param {Array} items movimentações (incomes/expenses)
 * @param {object} filters { status: 'all'|valor, month: 'YYYY-MM'|null, categoryId: id|null,
 *   accountId: id|null (receitas/despesas: conta do lançamento), from/to: 'YYYY-MM-DD'|null (período por `dateField`, VF-FEAT-02) }
 * @param {object} options { dateField } campo de data usado pelos filtros de mês e período
 */
export function filterMovements(items, filters = {}, { dateField } = {}) {
  const { status = 'all', month = null, categoryId = null, accountId = null, from = null, to = null } = filters ?? {};
  return (items ?? []).filter((item) => {
    if (status !== 'all' && item.status !== status) return false;
    if (month) {
      const value = dateField ? item?.[dateField] : null;
      if (typeof value !== 'string' || !value.startsWith(month)) return false;
    }
    if (from || to) {
      const value = dateField ? item?.[dateField] : null;
      if (typeof value !== 'string' || (from && value < from) || (to && value > to)) return false;
    }
    if (categoryId && item.categoryId !== categoryId) return false;
    if (accountId && item.accountId !== accountId) return false;
    return true;
  });
}

// ---------------------------------------------------------------------------
// Derivações financeiras (nada de saldo gravado: sempre calculado)
// ---------------------------------------------------------------------------

/**
 * LANÇAMENTOS do razão (VF-FEAT-02) — FONTE ÚNICA das regras de saldo: `accountBalances` (saldo) e `accountStatement`
 * (extrato) derivam desta lista, então o extrato nunca diverge do saldo. Cada entrada:
 *   { accountId, date|null, kind, deltaCents, collection, id, counts, role }
 *   - `counts`: entra no saldo? (false = anterior à `openingDate`: o saldo de abertura já o inclui)
 *   - `role`: 'effective' (movimento vigente) | 'reversed' (original estornado) | 'reversal' (compensação do estorno)
 *             | 'pending' (previsto/cancelado: aparece no extrato, não move dinheiro e nunca conta).
 * Regras (as mesmas de sempre): receita `received`, despesa `paid`, transferência `confirmed` (as duas pontas), recebimento
 * de devedor, aporte/resgate de meta e fatura paga com conta movem a conta.
 * ESTORNOS (VF-ARQ-02): receita/despesa/transferência/fatura estornadas já mudaram de status no servidor (o original
 * deixa de ser vigente) e recebimento/movimento de meta continuam gravados; em ambos os casos o documento de `reversals`
 * gera um PAR de lançamentos — o original (na data original) e a compensação (na data do estorno). Cada perna segue a
 * regra de `openingDate` por conta própria: estornar HOJE algo recebido ANTES da abertura reduz o saldo (o dinheiro
 * realmente saiu da conta); quando as duas datas contam (ou nenhuma), o efeito líquido é zero, como antes.
 */
export function ledgerEntries(accounts, { incomes = [], expenses = [], transfers = [], debtPayments = [], goalTransactions = [], invoices = [], reversals = [] } = {}) {
  const known = new Set();
  const opening = new Map();
  for (const account of accounts) {
    known.add(account.id);
    if (typeof account.openingDate === 'string' && account.openingDate) opening.set(account.id, account.openingDate);
  }
  const entries = [];
  const push = (accountId, rawDate, kind, deltaCents, collection, id, role = 'effective', extra = {}) => {
    if (!accountId || !known.has(accountId)) return;
    const from = opening.get(accountId);
    const counts = role !== 'pending' && (!from || typeof rawDate !== 'string' || rawDate >= from);
    entries.push({ accountId, date: typeof rawDate === 'string' && rawDate ? rawDate : null, kind, deltaCents, collection, id, counts, role, ...extra });
  };
  const reversedKeys = new Set(reversals.map((r) => `${r.targetCollection}/${r.targetId}`));

  for (const i of incomes) {
    if (i.status === 'received') push(i.accountId, i.receivedDate, 'income', i.amountCents, 'incomes', i.id);
    else push(i.accountId, i.expectedDate, 'income', i.amountCents, 'incomes', i.id, 'pending', { status: i.status });
  }
  for (const e of expenses) {
    if (e.status === 'paid') push(e.accountId, e.paidDate, 'expense', -e.amountCents, 'expenses', e.id);
    else push(e.accountId, e.dueDate ?? e.purchaseDate, 'expense', -e.amountCents, 'expenses', e.id, 'pending', { status: e.status });
  }
  // Recebimentos de devedores entram na conta de destino (existir já = dinheiro recebido); estornados saem daqui e voltam como par.
  for (const p of debtPayments) if (!reversedKeys.has(`debtPayments/${p.id}`)) push(p.accountId, p.date, 'debtPayment', p.amountCents, 'debtPayments', p.id);
  // Fatura paga com conta (VF-2-03p) debita a conta UMA vez; as compras do cartão não são despesas (sem dupla contagem).
  for (const v of invoices) if (v.status === 'paid' && v.accountId) push(v.accountId, v.paidAt, 'invoice', -(Number(v.paidCents ?? v.totalCents) || 0), 'invoices', v.id);
  // Aporte em meta tira dinheiro da conta; resgate devolve.
  for (const g of goalTransactions) if (!reversedKeys.has(`goalTransactions/${g.id}`)) push(g.accountId, g.date, 'goal', g.type === 'deposit' ? -g.amountCents : g.amountCents, 'goalTransactions', g.id);
  for (const t of transfers) {
    if (t.status === 'confirmed') {
      push(t.fromAccountId, t.date, 'transferOut', -t.amountCents, 'transfers', t.id);
      push(t.toAccountId, t.date, 'transferIn', t.amountCents, 'transfers', t.id);
    } else {
      push(t.fromAccountId, t.date, 'transferOut', -t.amountCents, 'transfers', t.id, 'pending', { status: t.status });
      push(t.toAccountId, t.date, 'transferIn', t.amountCents, 'transfers', t.id, 'pending', { status: t.status });
    }
  }
  // Estornos: par original + compensação (ver regras acima). O documento original, quando ainda existe, fornece os dados.
  const byId = (rows) => new Map(rows.map((row) => [row.id, row]));
  const paymentsById = byId(debtPayments);
  const goalTxById = byId(goalTransactions);
  for (const r of reversals) {
    const amount = Number(r.amountCents) || 0;
    const orig = r.targetCollection === 'debtPayments' ? paymentsById.get(r.targetId) : r.targetCollection === 'goalTransactions' ? goalTxById.get(r.targetId) : null;
    const legs = [];
    if (r.kind === 'income') legs.push([r.accountId, 1]);
    else if (r.kind === 'expense' || r.kind === 'invoice') legs.push([r.accountId, -1]);
    else if (r.kind === 'debtPayment') legs.push([orig?.accountId ?? r.accountId, 1]);
    else if (r.kind === 'goalTransaction') legs.push([orig?.accountId ?? r.accountId, (orig?.type ?? r.original?.type) === 'deposit' ? -1 : 1]);
    else if (r.kind === 'transfer') legs.push([r.fromAccountId, -1], [r.toAccountId, 1]);
    const originalDate = orig?.date ?? r.originalDate;
    for (const [accountId, sign] of legs) {
      push(accountId, originalDate, r.kind, sign * amount, r.targetCollection, r.targetId, 'reversed', { reversalId: r.id });
      push(accountId, r.date, 'reversal', -sign * amount, 'reversals', r.id, 'reversal', { of: r.kind, targetCollection: r.targetCollection, targetId: r.targetId, reason: r.reason });
    }
  }
  return entries;
}

/**
 * Saldo atual de cada conta, derivado dos lançamentos do razão (nunca gravado): saldo de abertura
 * (`initialBalanceCents`) + a soma dos lançamentos que contam (ver `ledgerEntries`).
 * Transferências pendentes/canceladas não movem dinheiro.
 * DATA DE ABERTURA: se a conta tem `openingDate`, só movimentos com data (recebimento/pagamento/data da
 * movimentação) >= `openingDate` entram — o saldo de abertura já inclui o que aconteceu antes. Sem `openingDate`
 * (contas antigas) todos os movimentos entram, como sempre. Movimento sem data conhecida entra.
 */
export function accountBalances(accounts, data = {}) {
  const balances = new Map(accounts.map((a) => [a.id, Number(a.initialBalanceCents) || 0]));
  for (const entry of ledgerEntries(accounts, data)) {
    if (entry.counts) balances.set(entry.accountId, balances.get(entry.accountId) + entry.deltaCents);
  }
  return balances;
}

/**
 * Extrato auditável de UMA conta (VF-FEAT-02). `data` = as mesmas listas de `accountBalances` (de qualquer conta; só a
 * conta pedida entra). `from`/`to` (AAAA-MM-DD, opcionais) recortam o período; sem eles = todo o histórico.
 * Retorna:
 *   openingCents   saldo de abertura gravado
 *   beforeCents    saldo no início do período (abertura + tudo que contou antes de `from`, inclusive o sem data)
 *   rows           lançamentos do período em ordem cronológica, cada um com `balanceCents` (saldo corrido; só `counts` o altera)
 *   undated        lançamentos sem data conhecida (já somados em `beforeCents`; listados à parte)
 *   inCents/outCents  entradas e saídas que contaram no período
 *   afterCount     lançamentos que contam, datados DEPOIS de `to` (fora do recorte)
 *   endCents       saldo no fim do período (= saldo atual quando `to` é nulo e não há `afterCount`)
 *   finalCents     saldo de TODO o histórico (confere com `accountBalances`)
 * Puro e determinístico: lançamentos na mesma data mantêm a ordem de `ledgerEntries`.
 */
export function accountStatement(account, data = {}, { from = null, to = null, includeNonMoving = true } = {}) {
  const openingCents = Number(account.initialBalanceCents) || 0;
  const all = ledgerEntries([account], data)
    .map((entry, order) => ({ ...entry, order }))
    .filter((entry) => entry.accountId === account.id);
  const dated = all.filter((e) => e.date).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.order - b.order));
  const undated = all.filter((e) => !e.date);
  let balance = openingCents + undated.reduce((t, e) => t + (e.counts ? e.deltaCents : 0), 0);
  let beforeCents = balance;
  const rows = [];
  let inCents = 0;
  let outCents = 0;
  let afterCount = 0;
  for (const entry of dated) {
    const afterEnd = to && entry.date > to;
    const beforeStart = from && entry.date < from;
    if (entry.counts && !afterEnd) balance += entry.deltaCents;
    if (beforeStart) { beforeCents = balance; continue; }
    if (afterEnd) { if (entry.counts) afterCount += 1; continue; }
    if (!includeNonMoving && entry.role === 'pending') continue;
    if (entry.counts) { if (entry.deltaCents >= 0) inCents += entry.deltaCents; else outCents += -entry.deltaCents; }
    rows.push({ ...entry, balanceCents: balance });
  }
  const finalCents = all.reduce((t, e) => t + (e.counts ? e.deltaCents : 0), openingCents);
  return { openingCents, beforeCents, rows, undated, inCents, outCents, afterCount, endCents: balance, finalCents };
}

/**
 * Contas cujo saldo inclui o EFEITO DO ESTORNO de lançamento anterior à data de abertura (VF-FEAT-02): antes da correção
 * esse estorno não alterava o saldo. Retorna Map accountId → { deltaCents, entries[] } só das contas afetadas
 * (`deltaCents` = quanto o saldo difere do cálculo antigo). Puro; serve ao aviso de Bancos e à conferência pós-publicação.
 */
export function reversalAdjustments(accounts, data = {}) {
  const out = new Map();
  for (const entry of ledgerEntries(accounts, data)) {
    if (!entry.counts || (entry.role !== 'reversed' && entry.role !== 'reversal')) continue;
    const slot = out.get(entry.accountId) ?? { deltaCents: 0, entries: [] };
    slot.deltaCents += entry.deltaCents;
    slot.entries.push(entry);
    out.set(entry.accountId, slot);
  }
  for (const [id, slot] of out) if (slot.deltaCents === 0) out.delete(id);
  return out;
}

/** Início do período "últimos N dias" (inclui hoje e os N−1 dias anteriores → N dias corridos). `days` nulo/0 = todo o histórico (null). */
export function statementRange(days, today) {
  const n = Math.floor(Number(days));
  if (!n || n < 1) return { from: null, to: null };
  const end = parseIsoDate(today);
  if (!end) return { from: null, to: null };
  end.setUTCDate(end.getUTCDate() - (n - 1));
  return { from: dateToIsoDate(end), to: today };
}

/**
 * Movimentos realizados que apontam para uma conta INEXISTENTE (órfãos): `accountBalances` os ignora, então o
 * dinheiro "some" do saldo. Retorna { count, byCollection } para a UI avisar. Puro.
 */
export function orphanMovements(accounts, { incomes = [], expenses = [], transfers = [], debtPayments = [], goalTransactions = [], invoices = [] } = {}) {
  const known = new Set(accounts.map((a) => a.id));
  const byCollection = {};
  const mark = (name, rows, test, ids) => {
    const n = rows.filter((r) => test(r) && ids(r).some((id) => id && !known.has(id))).length;
    if (n) byCollection[name] = n;
  };
  mark('incomes', incomes, (r) => r.status === 'received', (r) => [r.accountId]);
  mark('expenses', expenses, (r) => r.status === 'paid', (r) => [r.accountId]);
  mark('transfers', transfers, (r) => r.status === 'confirmed', (r) => [r.fromAccountId, r.toAccountId]);
  mark('debtPayments', debtPayments, () => true, (r) => [r.accountId]);
  mark('goalTransactions', goalTransactions, () => true, (r) => [r.accountId]);
  mark('invoices', invoices, (r) => r.status === 'paid' && r.accountId, (r) => [r.accountId]);
  return { count: Object.values(byCollection).reduce((t, n) => t + n, 0), byCollection };
}

/** Soma de amountCents dos itens com o status pedido. */
export function sumAmounts(items, status) {
  return items
    .filter((item) => (status ? item.status === status : true))
    .reduce((total, item) => total + (Number(item.amountCents) || 0), 0);
}
