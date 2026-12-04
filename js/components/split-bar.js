/**
 * Barra de composição "disponível × investido" (puro DOM). A proporção usa só valores positivos; os valores por extenso
 * ficam sempre em texto na legenda (a cor sozinha não carrega a informação). `role="img"` com rótulo acessível.
 */
import { el } from './dom.js';
import { formatCents } from '../utils/money.js';

export function splitBar(availableCents, investedCents, { legend = true } = {}) {
  const a = Math.max(0, availableCents || 0);
  const i = Math.max(0, investedCents || 0);
  const total = a + i;
  const pct = total > 0 ? Math.round((i * 100) / total) : 0;
  const label = total > 0
    ? `Disponível ${formatCents(availableCents)} e investido ${formatCents(investedCents)} (${pct}% investido)`
    : 'Sem saldo positivo para comparar';
  const bar = el('div', { class: 'split', role: 'img', 'aria-label': label }, total > 0 ? [
    a > 0 ? el('span', { class: 'split__seg split__seg--available', style: `width:${100 - pct}%` }) : null,
    i > 0 ? el('span', { class: 'split__seg split__seg--invested', style: `width:${pct}%` }) : null,
  ].filter(Boolean) : []);
  if (!legend) return bar;
  return el('div', { class: 'split-wrap' }, [
    bar,
    el('div', { class: 'split__legend' }, [
      el('span', { class: 'split__item' }, [el('i', { class: 'split__dot split__dot--available', 'aria-hidden': 'true' }), el('span', { class: 'split__label', text: 'Disponível (contas)' }), el('strong', { text: formatCents(availableCents) })]),
      el('span', { class: 'split__item' }, [el('i', { class: 'split__dot split__dot--invested', 'aria-hidden': 'true' }), el('span', { class: 'split__label', text: 'Investido' }), el('strong', { text: formatCents(investedCents) })]),
    ]),
  ]);
}
