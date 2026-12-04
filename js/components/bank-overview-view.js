/**
 * Desenho da visão de UM banco (tela de Bancos): resumo, contas, resultado, lançamentos recentes, vencimentos,
 * cartões e metas. Só monta DOM a partir do resumo puro (`core/bankOverview.js`); não lê nada nem grava.
 * `describe(entry)` e `labelOfKind(kind)` vêm do chamador (mantém este componente sem dependência de services).
 */
import { el } from './dom.js';
import { createStatCard } from './stat-card.js';
import { dataTable, emptyBlock, formatDate, formatMonth, progressBar } from './form-kit.js';
import { formatCents } from '../utils/money.js';

const panel = (title, icon, hint, body) => el('section', { class: 'panel' }, [
  el('div', { class: 'panel__header' }, [
    el('span', { class: 'card__icon' }, [el('i', { 'data-lucide': icon, 'aria-hidden': 'true' })]),
    el('div', {}, [el('h2', { text: title }), hint ? el('p', { class: 'card__hint', text: hint }) : null]),
  ]),
  el('div', { class: 'panel__body panel__body--flush' }, [body]),
]);

const signed = (cents) => `${cents < 0 ? '−' : ''}${formatCents(Math.abs(cents))}`;
const UPCOMING_KINDS = Object.freeze({ expense: 'Despesa', subscription: 'Assinatura', invoice: 'Fatura' });

export function renderBankOverview(overview, { describe = () => '—', labelOfKind = (k) => k, monthLabel = formatMonth(overview.month) } = {}) {
  const hasInvestment = overview.accounts.some((a) => a.investment);

  const summary = el('div', { class: 'grid grid--cards', id: 'bank-summary' }, [
    createStatCard('Disponível no banco', formatCents(overview.availableCents), 'wallet', 'income', 'Contas do banco, sem investimentos'),
    createStatCard('Investido no banco', formatCents(overview.investedCents), 'trending-up', null, hasInvestment ? 'Contas de investimento (fora da conta corrente)' : 'Nenhuma conta de investimento neste banco'),
    createStatCard('Total no banco', formatCents(overview.totalCents), 'landmark', null, `${overview.accounts.length} conta(s) ativa(s)`),
    createStatCard(`Resultado — ${monthLabel}`, signed(overview.result.resultCents), 'scale', overview.result.resultCents < 0 ? 'expense' : 'income',
      `Recebido ${formatCents(overview.result.incomeCents)} − pago ${formatCents(overview.result.expenseCents)} (contas deste banco)`),
  ]);

  const accountsPanel = panel('Contas do banco', 'landmark',
    'Saldo atual derivado das movimentações. Em investimentos: aportes líquidos = transferências recebidas − enviadas; ganho estimado = saldo − abertura − aportes líquidos (ajustes de abertura não entram).',
    dataTable({
      columns: [
        { key: 'label', label: 'Conta' },
        { key: 'typeLabel', label: 'Tipo' },
        { key: 'openingCents', label: 'Abertura', numeric: true, render: (v) => formatCents(v) },
        { key: 'netTransfersCents', label: 'Aportes líquidos', numeric: true, render: (v) => (v === null ? '—' : signed(v)) },
        { key: 'gainCents', label: 'Ganho estimado', numeric: true, render: (v) => (v === null ? '—' : signed(v)) },
        { key: 'balanceCents', label: 'Saldo atual', numeric: true, render: (v) => formatCents(v) },
      ],
      rows: overview.accounts, compact: true, stack: true,
    }));

  const seriesPanel = panel('Receitas × despesas (últimos meses)', 'bar-chart-3', 'Realizado nas contas deste banco, por mês.',
    dataTable({
      columns: [
        { key: 'month', label: 'Mês', render: (v) => formatMonth(v) },
        { key: 'incomeCents', label: 'Recebido', numeric: true, render: (v) => formatCents(v) },
        { key: 'expenseCents', label: 'Pago', numeric: true, render: (v) => formatCents(v) },
        { key: 'resultCents', label: 'Resultado', numeric: true, render: (v) => signed(v) },
      ],
      rows: [...overview.series].reverse(), compact: true, stack: true,
    }));

  const recentPanel = panel('Últimas movimentações', 'scroll-text', 'Só o que já moveu o saldo; o extrato completo de cada conta está em Extrato.',
    overview.recent.length
      ? dataTable({
        columns: [
          { key: 'date', label: 'Data', render: (v) => formatDate(v) },
          { key: 'kind', label: 'Tipo', render: (v, r) => `${labelOfKind(v)}${r.internal ? ' (entre contas do banco)' : ''}` },
          { key: 'accountId', label: 'Descrição', wrap: true, render: (v, r) => describe(r) },
          { key: 'deltaCents', label: 'Valor', numeric: true, render: (v) => signed(v) },
        ],
        rows: overview.recent, compact: true, stack: true,
      })
      : emptyBlock('scroll-text', 'Sem movimentações', 'Nenhum lançamento realizado nas contas deste banco.'));

  const upcomingPanel = panel('Próximos vencimentos', 'calendar-clock', 'Despesas pendentes e assinaturas (sem cartão) debitadas em contas deste banco.',
    overview.upcoming.length
      ? dataTable({
        columns: [
          { key: 'date', label: 'Vence', render: (v) => formatDate(v) },
          { key: 'kind', label: 'Tipo', render: (v) => UPCOMING_KINDS[v] ?? v },
          { key: 'label', label: 'Descrição', wrap: true },
          { key: 'amountCents', label: 'Valor', numeric: true, render: (v) => formatCents(v) },
        ],
        rows: overview.upcoming, compact: true, stack: true,
      })
      : emptyBlock('calendar-clock', 'Nada a vencer', 'Sem despesas pendentes nem assinaturas ligadas a este banco.'));

  const cardsPanel = panel('Cartões pagos por este banco', 'credit-card', 'Cartões cuja fatura é debitada em uma conta do banco.',
    overview.cards.rows.length
      ? dataTable({
        columns: [
          { key: 'name', label: 'Cartão' },
          { key: 'usedCents', label: 'Usado / limite', numeric: true, render: (v, r) => `${formatCents(v)} / ${formatCents(r.limitCents)} (${r.usedPercent}%)` },
          { key: 'dueCents', label: 'Fatura a pagar', numeric: true, render: (v) => formatCents(v) },
          { key: 'nextDueDate', label: 'Vence', render: (v, r) => (v ? `${formatDate(v)}${r.overdue ? ' (vencida)' : ''}` : '—') },
        ],
        rows: overview.cards.rows, compact: true, stack: true,
      })
      : emptyBlock('credit-card', 'Nenhum cartão', 'Nenhum cartão ativo está ligado a uma conta deste banco.'));

  const goalsPanel = panel('Metas deste banco', 'target', 'Metas ligadas às contas do banco: o progresso segue o saldo da conta (ou os aportes da própria meta).',
    overview.goals.length
      ? dataTable({
        columns: [
          { key: 'name', label: 'Meta' },
          { key: 'accountLabel', label: 'Conta' },
          { key: 'savedCents', label: 'Guardado / alvo', numeric: true, render: (v, r) => `${formatCents(v)} / ${formatCents(r.targetCents)}` },
          { key: 'percent', label: 'Progresso', render: (v, r) => progressBar(v, 'ok', `${r.name}: ${v}%`) },
        ],
        rows: overview.goals, compact: true, stack: true,
      })
      : emptyBlock('target', 'Nenhuma meta', 'Nenhuma meta ativa está ligada a contas deste banco.'));

  return el('div', { class: 'bank-view', id: 'bank-detail' }, [summary, accountsPanel, seriesPanel, recentPanel, upcomingPanel, cardsPanel, goalsPanel]);
}
