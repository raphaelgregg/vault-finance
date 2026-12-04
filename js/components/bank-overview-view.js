/**
 * Desenho da visão por banco (tela de Bancos). Só monta DOM a partir de dados já calculados (`core/bankOverview.js`,
 * `institutionGroups`); não lê nada nem grava. `describe(entry)`/`labelOfKind(kind)` vêm do chamador (sem services aqui).
 * Estrutura: seletor de escopo (chips) → [visão geral: cards de banco] ou [detalhe: grid de 2 colunas de listas].
 * Seções vazias não são desenhadas (o que não existe para o banco não ocupa a tela).
 */
import { el } from './dom.js';
import { splitBar } from './split-bar.js';
import { formatDate, formatMonth, progressBar } from './form-kit.js';
import { formatCents } from '../utils/money.js';

const money = (cents) => formatCents(Math.abs(cents));
/** Valor com sinal explícito (a cor nunca é o único indicador). */
const signed = (cents) => (cents === 0 ? formatCents(0) : `${cents < 0 ? '−' : '+'}${money(cents)}`);
const toneOf = (cents) => (cents > 0 ? 'income' : cents < 0 ? 'expense' : '');
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** Seletor de escopo: "Todos" + um chip por banco (grupo de botões com `aria-pressed`; rola na horizontal no celular). */
export function renderBankSwitch({ groups, selectedKey, totalCents, onSelect }) {
  const chip = (key, name, cents) => el('button', {
    type: 'button', class: 'bank-chip', 'data-bank': key, 'aria-pressed': key === selectedKey ? 'true' : 'false',
    onClick: () => onSelect(key),
  }, [el('span', { class: 'bank-chip__name', text: name }), cents === null ? null : el('span', { class: 'bank-chip__value', text: formatCents(cents) })]);
  return el('div', { class: 'bank-switch', role: 'group', 'aria-label': 'Escolher banco', id: 'bank-switch' }, [
    chip('', 'Todos os bancos', totalCents),
    ...groups.map((g) => chip(g.key, g.name, g.totalCents)),
  ]);
}

/** Visão geral: um cartão por banco (clicável) com total e a divisão disponível × investido. */
export function renderBankCards({ groups, onSelect }) {
  if (!groups.length) return el('p', { class: 'card__hint', role: 'status', text: 'Nenhuma conta ativa.' });
  return el('div', { class: 'bank-cards', id: 'bank-cards' }, groups.map((g) => el('button', {
    type: 'button', class: 'bank-card', 'data-bank': g.key, 'aria-label': `Ver ${g.name}: total ${formatCents(g.totalCents)}`, onClick: () => onSelect(g.key),
  }, [
    el('span', { class: 'bank-card__head' }, [
      el('span', { class: 'bank-card__name', text: g.name }),
      el('span', { class: 'bank-card__meta', text: plural(g.accountCount, 'conta', 'contas') }),
    ]),
    el('span', { class: 'bank-card__total', text: formatCents(g.totalCents) }),
    splitBar(g.availableCents, g.investedCents),
  ])));
}

const row = ({ title, sub, value, tone = '', extra = null }) => el('li', { class: 'rows__item' }, [
  el('div', { class: 'rows__main' }, [
    el('span', { class: 'rows__title', text: title }),
    sub ? el('span', { class: 'rows__sub', text: sub }) : null,
    extra,
  ]),
  value ? el('span', { class: `rows__value${tone ? ` rows__value--${tone}` : ''}`, text: value }) : null,
]);

const section = (title, subtitle, items, { id = null, wide = false } = {}) => el('section', { class: `panel bank-panel${wide ? ' bank-panel--wide' : ''}`, id }, [
  el('div', { class: 'panel__header' }, [el('div', {}, [el('h2', { text: title }), subtitle ? el('p', { class: 'card__hint', text: subtitle }) : null])]),
  el('ul', { class: 'rows' }, items),
]);

/**
 * Detalhe do banco: coluna principal (movimentações, resultado por mês) e coluna lateral (vencimentos, metas, cartões,
 * investimentos). Cada seção só existe se houver conteúdo, exceto as movimentações (o estado vazio explica).
 */
export function renderBankPanels(overview, { describe = () => '—', labelOfKind = (k) => k } = {}) {
  const multi = overview.accounts.length > 1;

  const recent = section('Últimas movimentações', 'Só o que já moveu o saldo. O extrato completo de cada conta está em Extrato.',
    overview.recent.length
      ? overview.recent.map((e) => row({
        title: describe(e),
        sub: [formatDate(e.date), e.internal ? `Entre contas do banco → ${e.accountLabel}` : labelOfKind(e.kind), !e.internal && multi ? e.accountLabel : ''].filter(Boolean).join(' · '),
        value: e.internal ? money(e.deltaCents) : signed(e.deltaCents),
        tone: e.internal ? '' : toneOf(e.deltaCents),
      }))
      : [el('li', { class: 'rows__empty', text: 'Nenhum lançamento realizado nas contas deste banco.' })],
    { id: 'bank-recent' });

  // Meses sem movimento são ruído; com um único mês com movimento o card "Resultado" já diz tudo.
  const activeMonths = overview.series.filter((m) => m.incomeCents || m.expenseCents);
  const series = activeMonths.length > 1
    ? section('Resultado por mês', 'Recebido − pago, nas contas deste banco.',
      [...activeMonths].reverse().map((m) => row({
        title: formatMonth(m.month), sub: `Recebido ${formatCents(m.incomeCents)} · pago ${formatCents(m.expenseCents)}`, value: signed(m.resultCents), tone: toneOf(m.resultCents),
      })), { id: 'bank-series' })
    : null;

  const investments = overview.accounts.filter((a) => a.investment);
  const investmentsPanel = investments.length
    ? section('Investimentos', 'Ganho estimado = saldo − abertura − aportes líquidos (ajustes de abertura não entram).',
      investments.map((a) => row({
        title: a.label,
        sub: `Aportes líquidos ${signed(a.netTransfersCents)} · ganho estimado ${signed(a.gainCents)}`,
        value: formatCents(a.balanceCents),
      })), { id: 'bank-investments' })
    : null;

  const upcoming = overview.upcoming.length
    ? section('Próximos vencimentos', 'Despesas pendentes e assinaturas debitadas neste banco.',
      overview.upcoming.map((u) => row({ title: u.label, sub: `${formatDate(u.date)} · ${u.kind === 'subscription' ? 'Assinatura' : u.kind === 'invoice' ? 'Fatura' : 'Despesa'}`, value: formatCents(u.amountCents) })),
      { id: 'bank-upcoming' })
    : null;

  const goals = overview.goals.length
    ? section('Metas', 'O progresso segue o saldo da conta ligada.',
      overview.goals.map((g) => row({
        title: g.name, sub: `${g.accountLabel} · ${formatCents(g.savedCents)} de ${formatCents(g.targetCents)}`, value: `${g.percent}%`,
        extra: progressBar(g.percent, 'ok', `${g.name}: ${g.percent}%`),
      })), { id: 'bank-goals' })
    : null;

  const cards = overview.cards.rows.length
    ? section('Cartões pagos por este banco', 'Cartões cuja fatura é debitada numa conta do banco.',
      overview.cards.rows.map((c) => row({
        title: c.name,
        sub: `Usado ${formatCents(c.usedCents)} de ${formatCents(c.limitCents)} (${c.usedPercent}%)${c.nextDueDate ? ` · vence ${formatDate(c.nextDueDate)}${c.overdue ? ' (vencida)' : ''}` : ''}`,
        value: c.dueCents ? `Fatura ${formatCents(c.dueCents)}` : 'Sem fatura a pagar',
      })), { id: 'bank-cards-panel' })
    : null;

  return el('div', { class: 'bank-grid', id: 'bank-detail' }, [
    el('div', { class: 'bank-grid__main' }, [recent, series].filter(Boolean)),
    el('div', { class: 'bank-grid__side' }, [investmentsPanel, upcoming, goals, cards].filter(Boolean)),
  ]);
}
