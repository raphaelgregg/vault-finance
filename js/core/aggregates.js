/**
 * Agregações puras (sem DOM, sem rede) para orçamentos, dashboard e relatórios
 * (VF-2-03e/f/g). Dinheiro SEMPRE em centavos inteiros; nada aqui é gravado — todo
 * valor é derivado dos documentos recebidos.
 * Convenção: "realizado" = receita `received` (por receivedDate) e despesa `paid` (por paidDate).
 */
import { monthsBetween } from '../utils/dates.js';

const cents = (value) => (Number.isInteger(value) ? value : Number(value) || 0);
const monthOf = (isoDate) => (typeof isoDate === 'string' ? isoDate.slice(0, 7) : null);
/** "AAAA-MM" → "MM/AAAA" (formato brasileiro na tela). */
const monthBR = (month) => (/^\d{4}-\d{2}$/.test(month ?? '') ? `${month.slice(5)}/${month.slice(0, 4)}` : String(month ?? '—'));

// ---------------------------------------------------------------------------
// Orçamentos
// ---------------------------------------------------------------------------

/** Gasto de uma categoria no mês: despesas não canceladas com vencimento (`dueDate`) no mês. */
export function budgetSpentCents(expenses = [], categoryId, month) {
  return expenses.reduce((total, e) => (
    e?.categoryId === categoryId && e.status !== 'cancelled' && monthOf(e.dueDate) === month
      ? total + cents(e.amountCents)
      : total
  ), 0);
}

export const BUDGET_WARNING_PERCENT = 80;

/**
 * Progresso do orçamento. `percent` NÃO é limitado a 100 (mostra estouro); `state`:
 * ok (< 80%), warning (80%–100% do limite) e over (gasto > limite).
 */
export function budgetProgress(budget, spentCents) {
  const limit = cents(budget?.limitCents);
  const spent = cents(spentCents);
  const percent = limit > 0 ? Math.floor((spent * 100) / limit) : 0;
  const state = spent > limit ? 'over' : percent >= BUDGET_WARNING_PERCENT ? 'warning' : 'ok';
  return { limitCents: limit, spentCents: spent, remainingCents: limit - spent, percent, state };
}

/** Linhas { ...budget, ...progress } do mês, ordenadas do maior consumo para o menor. */
export function budgetRows(budgets = [], expenses = [], month) {
  return budgets
    .filter((b) => b.month === month)
    .map((b) => ({ ...b, ...budgetProgress(b, budgetSpentCents(expenses, b.categoryId, month)) }))
    .sort((a, b) => b.percent - a.percent);
}

export function summarizeBudgetRows(rows = []) {
  return rows.reduce((acc, r) => ({
    limitCents: acc.limitCents + r.limitCents,
    spentCents: acc.spentCents + r.spentCents,
    overCount: acc.overCount + (r.state === 'over' ? 1 : 0),
    warningCount: acc.warningCount + (r.state === 'warning' ? 1 : 0),
  }), { limitCents: 0, spentCents: 0, overCount: 0, warningCount: 0 });
}

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------

/** Receitas recebidas (receivedDate) e despesas pagas (paidDate) no mês. */
export function monthResult(incomes = [], expenses = [], month) {
  const incomeCents = incomes.reduce((t, i) => (
    i?.status === 'received' && monthOf(i.receivedDate) === month ? t + cents(i.amountCents) : t), 0);
  const expenseCents = expenses.reduce((t, e) => (
    e?.status === 'paid' && monthOf(e.paidDate) === month ? t + cents(e.amountCents) : t), 0);
  return { incomeCents, expenseCents, resultCents: incomeCents - expenseCents };
}

/** Saldo total das contas ATIVAS a partir do Map de `accountBalances`. */
export function totalBalanceCents(accounts = [], balances = new Map()) {
  return accounts.reduce((t, a) => (a?.status === 'active' ? t + (balances.get(a.id) ?? 0) : t), 0);
}

/** Tipo de conta que guarda dinheiro INVESTIDO (fora do caixa do dia a dia). */
export const INVESTMENT_ACCOUNT_TYPE = 'investment';

/**
 * Saldo das contas ATIVAS separado em disponível (todas, menos investimento) e investido (tipo `investment`).
 * `totalCents` = disponível + investido (= `totalBalanceCents`). Puro; nada é gravado.
 */
export function balanceBreakdownCents(accounts = [], balances = new Map()) {
  let availableCents = 0;
  let investedCents = 0;
  for (const a of accounts) {
    if (a?.status !== 'active') continue;
    const value = balances.get(a.id) ?? 0;
    if (a.type === INVESTMENT_ACCOUNT_TYPE) investedCents += value; else availableCents += value;
  }
  return { availableCents, investedCents, totalCents: availableCents + investedCents };
}

/** Chave estável de uma instituição: sem acento, minúscula, espaços colapsados ("Nubank", " nubank " e "NÚBANK" são o mesmo banco). */
export function institutionKey(institution) {
  return String(institution ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * Contas ATIVAS agrupadas por instituição, com disponível/investido/total de cada banco (maior total primeiro).
 * Retorna [{ key, name, accountIds, accountCount, availableCents, investedCents, totalCents }]; `name` = grafia da primeira conta.
 */
export function institutionGroups(accounts = [], balances = new Map()) {
  const groups = new Map();
  for (const a of accounts) {
    if (a?.status !== 'active') continue;
    const key = institutionKey(a.institution);
    if (!groups.has(key)) groups.set(key, { key, name: String(a.institution ?? '').trim() || 'Sem instituição', accountIds: [], accountCount: 0, availableCents: 0, investedCents: 0, totalCents: 0 });
    const group = groups.get(key);
    const value = balances.get(a.id) ?? 0;
    group.accountIds.push(a.id);
    group.accountCount += 1;
    if (a.type === INVESTMENT_ACCOUNT_TYPE) group.investedCents += value; else group.availableCents += value;
    group.totalCents += value;
  }
  return [...groups.values()].sort((x, y) => y.totalCents - x.totalCents || x.name.localeCompare(y.name));
}

/**
 * Próximos vencimentos a partir de `today` (inclusive), por data crescente.
 * Fontes: despesas pendentes, assinaturas ativas e faturas fechadas (com total).
 * Retorna [{ kind, id, label, date, amountCents }].
 */
export function upcomingDue({ expenses = [], subscriptions = [], invoices = [], today, limit = 8 } = {}) {
  const items = [];
  for (const e of expenses) {
    if (e?.status === 'pending' && e.dueDate >= today) {
      items.push({ kind: 'expense', id: e.id, label: e.description, date: e.dueDate, amountCents: cents(e.amountCents) });
    }
  }
  // Assinatura cobrada no cartão já está dentro da fatura (VF-2-03r): listá-la também duplicaria o vencimento.
  for (const s of subscriptions) {
    if (s?.cardId || !s?.accountId) continue; // sem conta (só devedor/acompanhamento) não vence na SUA conta
    if (s?.status === 'active' && s.nextChargeDate >= today) {
      items.push({ kind: 'subscription', id: s.id, label: s.name, date: s.nextChargeDate, amountCents: cents(s.amountCents) });
    }
  }
  for (const i of invoices) {
    if (i?.status === 'closed' && i.dueDate >= today) {
      items.push({ kind: 'invoice', id: i.id, label: `Fatura ${monthBR(i.referenceMonth)}`, date: i.dueDate, amountCents: cents(i.totalCents) });
    }
  }
  return items.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)).slice(0, limit);
}

// ---------------------------------------------------------------------------
// Relatórios
// ---------------------------------------------------------------------------

/**
 * Total por categoria dos itens REALIZADOS no período [fromMonth, toMonth].
 * `kind`: 'expense' (status paid, paidDate) | 'income' (status received, receivedDate).
 * Retorna [{ categoryId, totalCents, count, sharePercent }] por total decrescente;
 * `sharePercent` truncado, sobre o total do período.
 */
export function totalsByCategory(items = [], kind, fromMonth, toMonth) {
  const [status, dateField] = kind === 'income' ? ['received', 'receivedDate'] : ['paid', 'paidDate'];
  const map = new Map();
  let grand = 0;
  for (const item of items) {
    const month = monthOf(item?.[dateField]);
    if (item?.status !== status || !month || month < fromMonth || month > toMonth) continue;
    const row = map.get(item.categoryId) ?? { categoryId: item.categoryId, totalCents: 0, count: 0 };
    row.totalCents += cents(item.amountCents);
    row.count += 1;
    grand += cents(item.amountCents);
    map.set(item.categoryId, row);
  }
  return [...map.values()]
    .sort((a, b) => b.totalCents - a.totalCents || String(a.categoryId).localeCompare(String(b.categoryId)))
    .map((r) => ({ ...r, sharePercent: grand > 0 ? Math.floor((r.totalCents * 100) / grand) : 0 }));
}

/** Série mensal realizada: [{ month, incomeCents, expenseCents, resultCents }] de from a to. */
export function monthlySeries(incomes = [], expenses = [], fromMonth, toMonth) {
  return monthsBetween(fromMonth, toMonth).map((month) => ({ month, ...monthResult(incomes, expenses, month) }));
}

export function sumSeries(series = []) {
  return series.reduce((t, r) => ({
    incomeCents: t.incomeCents + r.incomeCents,
    expenseCents: t.expenseCents + r.expenseCents,
    resultCents: t.resultCents + r.resultCents,
  }), { incomeCents: 0, expenseCents: 0, resultCents: 0 });
}

/**
 * CSV (RFC 4180, separador `;` e CRLF, abre direto no Excel pt-BR) de linhas já formatadas.
 * `columns`: [{ key, label }]. Defesa contra injeção de fórmula: texto iniciado por = + - @ ou
 * tab/CR ganha apóstrofo; números simples (inclusive negativos como "-1,00") não são alterados.
 */
export function toCsv(rows = [], columns = []) {
  const escape = (value) => {
    let text = value === null || value === undefined ? '' : String(value);
    const plainNumber = /^-?\d+([.,]\d+)?$/.test(text);
    if (typeof value === 'string' && !plainNumber && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return /[";\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const lines = [columns.map((c) => escape(c.label)).join(';')];
  for (const row of rows) lines.push(columns.map((c) => escape(row[c.key])).join(';'));
  return lines.join('\r\n');
}

/**
 * Previsto do mês (VF-2-03q) — puro. `pendingIncomes`/`pendingExpenses`: lançamentos PENDENTES com data prevista
 * dentro do mês (o chamador consulta por intervalo); o realizado vem de `monthResult` (recebidas/pagas no mês).
 * Sem dupla contagem: pendente e realizado são status excludentes do mesmo lançamento.
 * Retorna { incomeCents, expenseCents } do pendente e { forecastResultCents } = realizado + pendente.
 */
export function monthForecast(result = { incomeCents: 0, expenseCents: 0 }, pendingIncomes = [], pendingExpenses = []) {
  const sum = (rows, status) => rows.reduce((t, r) => (r?.status === status ? t + cents(r.amountCents) : t), 0);
  const incomeCents = sum(pendingIncomes, 'pending');
  const expenseCents = sum(pendingExpenses, 'pending');
  return {
    incomeCents,
    expenseCents,
    forecastResultCents: (result.incomeCents + incomeCents) - (result.expenseCents + expenseCents),
  };
}

/**
 * Resumo de um conjunto de movimentos (receitas ou despesas) JÁ filtrado por mês. Puro (VF-UX-01).
 * `settledStatus`: 'received' (receitas) ou 'paid' (despesas). Canceladas não entram nos totais, só na contagem.
 * `totalCents` = liquidado + pendente (o "previsto do mês"); `overdueCents` = pendentes com data anterior a `today`.
 */
export function summarizeMovements(items = [], { settledStatus, dateField, today = null } = {}) {
  const out = { count: 0, cancelledCount: 0, settledCents: 0, pendingCents: 0, overdueCents: 0, totalCents: 0 };
  for (const item of items) {
    if (!item) continue;
    if (item.status === 'cancelled') { out.cancelledCount += 1; continue; }
    out.count += 1;
    const value = cents(item.amountCents);
    if (item.status === settledStatus) out.settledCents += value;
    else if (item.status === 'pending') {
      out.pendingCents += value;
      if (today && typeof item[dateField] === 'string' && item[dateField] < today) out.overdueCents += value;
    }
  }
  out.totalCents = out.settledCents + out.pendingCents;
  return out;
}

/**
 * Entradas e saídas do período em uma só visão: realizado (recebido/pago) + a receber/a pagar = previsto do período.
 * `result` vem de `periodResult` (realizado por data de recebimento/pagamento); os pendentes, de `monthPending`. Puro.
 */
export function periodOverview(result = { incomeCents: 0, expenseCents: 0 }, pendingIncomes = [], pendingExpenses = []) {
  const f = monthForecast(result, pendingIncomes, pendingExpenses);
  return {
    income: { settledCents: result.incomeCents, pendingCents: f.incomeCents, totalCents: result.incomeCents + f.incomeCents },
    expense: { settledCents: result.expenseCents, pendingCents: f.expenseCents, totalCents: result.expenseCents + f.expenseCents },
    realizedResultCents: result.incomeCents - result.expenseCents,
    forecastResultCents: f.forecastResultCents,
  };
}

// ---------------------------------------------------------------------------
// Dashboard por período e visões de contas/cartões/assinaturas (puras)
// ---------------------------------------------------------------------------

const inRange = (isoDate, start, end) => typeof isoDate === 'string' && (!start || isoDate >= start) && (!end || isoDate <= end);

/** Como `monthResult`, para um intervalo de dias [start, end] (null = sem limite): receitas recebidas e despesas pagas. */
export function periodResult(incomes = [], expenses = [], start = null, end = null) {
  const incomeCents = incomes.reduce((t, i) => (
    i?.status === 'received' && inRange(i.receivedDate, start, end) ? t + cents(i.amountCents) : t), 0);
  const expenseCents = expenses.reduce((t, e) => (
    e?.status === 'paid' && inRange(e.paidDate, start, end) ? t + cents(e.amountCents) : t), 0);
  return { incomeCents, expenseCents, resultCents: incomeCents - expenseCents };
}

/**
 * Série mensal realizada do período (`resolvePeriod`). Em "Todo o período" vai do primeiro ao último mês com
 * movimento realizado (no máximo 120 meses); sem movimento = [].
 */
export function periodSeries(incomes = [], expenses = [], period = {}) {
  let { from, to } = period;
  if (!from || !to) {
    const months = [
      ...incomes.filter((i) => i?.status === 'received').map((i) => monthOf(i.receivedDate)),
      ...expenses.filter((e) => e?.status === 'paid').map((e) => monthOf(e.paidDate)),
    ].filter(Boolean).sort();
    if (!months.length) return [];
    from = months[0]; to = months[months.length - 1];
  }
  return monthlySeries(incomes, expenses, from, to);
}

/**
 * Contas ATIVAS com saldo derivado, do maior para o menor saldo. Retorna [{ id, label, typeLabel, balanceCents }].
 * `labelOf`/`typeLabels` injetados pelo chamador (mantém este módulo sem dependência de UI).
 */
export function accountsOverview(accounts = [], balances = new Map(), labelOf = (a) => a.name, typeLabels = {}) {
  return accounts
    .filter((a) => a?.status === 'active')
    .map((a) => ({ id: a.id, label: labelOf(a), typeLabel: typeLabels[a.type] ?? '', balanceCents: balances.get(a.id) ?? 0 }))
    .sort((a, b) => b.balanceCents - a.balanceCents || a.label.localeCompare(b.label));
}

/**
 * Cartões ATIVOS: limite, usado (todo o comprometido, inclusive parcelas futuras), disponível e % usado, mais as faturas ainda não pagas
 * (abertas somam as parcelas; fechadas, o total). "A pagar" NÃO é a soma de todas: `dueCents` = faturas JÁ VENCIDAS + a PRÓXIMA a vencer
 * (o que se paga agora/em seguida); o restante (meses futuros de compras parceladas) é `laterCents`, já contado em `usedCents`.
 * `usedFn(card, purchases, invoices)` = `cardLimitUsage` (injetado). Retorna { rows, dueCents, laterCents } com rows
 * [{ id, name, brand, limitCents, usedCents, availableCents, usedPercent, dueCents, overdueCents, laterCents, nextDueDate, overdue }].
 */
export function cardsOverview({ cards = [], invoices = [], purchases = [], today = '', usedFn }) {
  const rows = cards.filter((c) => c?.status === 'active').map((card) => {
    const own = invoices.filter((i) => i.cardId === card.id);
    const ownPurchases = purchases.filter((p) => p.cardId === card.id);
    const usage = usedFn(card, ownPurchases, own);
    const unpaid = [];
    for (const invoice of own) {
      if (invoice.status !== 'open' && invoice.status !== 'closed') continue;
      const total = invoice.status === 'open'
        ? ownPurchases.reduce((t, p) => (p.invoiceId === invoice.id ? t + cents(p.amountCents) : t), 0)
        : cents(invoice.totalCents);
      if (total > 0) unpaid.push({ dueDate: invoice.dueDate ?? null, referenceMonth: invoice.referenceMonth ?? '', total });
    }
    unpaid.sort((a, b) => (a.dueDate ?? '9999') < (b.dueDate ?? '9999') ? -1 : (a.dueDate ?? '9999') > (b.dueDate ?? '9999') ? 1 : a.referenceMonth.localeCompare(b.referenceMonth));
    const isOverdue = (i) => Boolean(today && i.dueDate && i.dueDate < today);
    const firstUpcoming = unpaid.find((i) => !isOverdue(i));
    const dueNow = unpaid.filter((i) => isOverdue(i) || i === firstUpcoming);
    const dueCents = dueNow.reduce((t, i) => t + i.total, 0);
    const overdueCents = unpaid.filter(isOverdue).reduce((t, i) => t + i.total, 0);
    const limit = cents(card.limitCents);
    const nextDueDate = unpaid[0]?.dueDate ?? null;
    return {
      id: card.id, name: card.name, brand: card.brand, limitCents: limit, usedCents: usage.usedCents, availableCents: usage.availableCents,
      usedPercent: limit > 0 ? Math.floor((usage.usedCents * 100) / limit) : 0, dueCents, overdueCents,
      laterCents: unpaid.reduce((t, i) => t + i.total, 0) - dueCents, nextDueDate, overdue: overdueCents > 0,
    };
  }).sort((a, b) => b.usedCents - a.usedCents || String(a.name).localeCompare(String(b.name)));
  return { rows, dueCents: rows.reduce((t, r) => t + r.dueCents, 0), laterCents: rows.reduce((t, r) => t + r.laterCents, 0) };
}

/** Devedores EM ABERTO com saldo a receber (> 0), do maior para o menor. `pendingFn` = `debtorPendingCents` (injetado). */
export function debtorsOverview(debtors = [], pendingFn = () => 0) {
  return debtors
    .filter((d) => d?.status === 'open')
    .map((d) => ({ id: d.id, name: d.name, pendingCents: pendingFn(d), lentCents: cents(d.lentCents), receivedCents: cents(d.receivedCents) }))
    .filter((d) => d.pendingCents > 0)
    .sort((a, b) => b.pendingCents - a.pendingCents || String(a.name).localeCompare(String(b.name)));
}

/**
 * Quadro "Minha posição" (VF-FEAT-04) — puro. Reúne, em quatro blocos, o que o dashboard já calcula:
 * EM CONTA (disponível + investido), A RECEBER (receitas pendentes + devedores no mês), A PAGAR (despesas pendentes +
 * faturas a pagar) e POR DEVEDOR. Fechamento: `projectedCents = disponível + a receber − a pagar` (mesmo critério da
 * posição líquida: investimentos ficam de fora). Qualquer parcela `null` (fonte indisponível) torna nulo o bloco que a
 * contém e a projeção — nunca se mostra um total parcial como se fosse completo.
 * `debtorRows`: [{ id, name, lentCents, receivedCents, monthDueCents, pendingCents }] (de `debtorsOverview`).
 */
export function positionSummary({
  availableCents = null, investedCents = null, pendingIncomeCents = null, pendingExpenseCents = null,
  debtorsMonthCents = null, invoicesDueCents = null, debtorRows = null,
} = {}) {
  const add = (...parts) => (parts.some((p) => p === null || p === undefined) ? null : parts.reduce((t, p) => t + cents(p), 0));
  const inAccountCents = add(availableCents, investedCents);
  const receivableCents = add(pendingIncomeCents, debtorsMonthCents);
  const payableCents = add(pendingExpenseCents, invoicesDueCents);
  const projectedCents = availableCents === null || availableCents === undefined || receivableCents === null || payableCents === null
    ? null
    : cents(availableCents) + receivableCents - payableCents;
  const debtors = debtorRows === null || debtorRows === undefined ? null : {
    rows: debtorRows,
    lentCents: debtorRows.reduce((t, d) => t + cents(d.lentCents), 0),
    receivedCents: debtorRows.reduce((t, d) => t + cents(d.receivedCents), 0),
    pendingCents: debtorRows.reduce((t, d) => t + cents(d.pendingCents), 0),
    monthDueCents: debtorRows.some((d) => d.monthDueCents === null || d.monthDueCents === undefined) ? null : debtorRows.reduce((t, d) => t + cents(d.monthDueCents), 0),
  };
  return {
    inAccount: { availableCents, investedCents, totalCents: inAccountCents },
    receivable: { incomesCents: pendingIncomeCents, debtorsCents: debtorsMonthCents, totalCents: receivableCents },
    payable: { expensesCents: pendingExpenseCents, invoicesCents: invoicesDueCents, totalCents: payableCents },
    debtors,
    projectedCents,
  };
}

/** Assinaturas ATIVAS por próxima cobrança. Retorna [{ id, name, amountCents, periodicity, nextChargeDate, viaCard, monthlyCents }]. `monthlyFn` = `subscriptionMonthlyCents`. */
export function subscriptionsOverview(subscriptions = [], monthlyFn = () => 0) {
  return subscriptions
    .filter((s) => s?.status === 'active')
    .map((s) => ({
      id: s.id, name: s.name, amountCents: cents(s.amountCents), periodicity: s.periodicity, nextChargeDate: s.nextChargeDate,
      viaCard: Boolean(s.cardId), monthlyCents: monthlyFn(s.amountCents, s.periodicity),
    }))
    .sort((a, b) => (a.nextChargeDate < b.nextChargeDate ? -1 : a.nextChargeDate > b.nextChargeDate ? 1 : 0));
}
