/**
 * Filtros de auditoria das listas de movimentações (VF-FEAT-02): "Conta" e "Período (últimos N dias)".
 * O período recorta pela data de referência da lista (prevista/vencimento/transferência); ao escolher um período, a
 * página carrega mais lançamentos até cobri-lo (`loadUntilCovered`). Para o saldo corrido de uma conta, use o Extrato.
 */
import { el } from './dom.js';
import { accountLabel, statementRange } from '../core/model.js';
import { todayInAppZone } from '../utils/dates.js';

export const AUDIT_DAY_CHOICES = Object.freeze([7, 15, 30, 60, 90]);

/** Intervalo { from, to } do filtro de dias (hoje no fuso do app); sem dias = sem recorte. */
export function auditRange(filter, now = new Date()) {
  return statementRange(filter?.days, todayInAppZone(now));
}

/** Os dois campos (Conta e Período) no mesmo formato dos demais filtros. `onChange(field)`: 'accountId' | 'days'. */
export function createAuditFilterFields({ accounts = [], filter, onChange }) {
  const field = (id, label, select) => el('div', { class: 'form__field filter-field' }, [el('label', { for: id, text: label }), select]);
  const accountSelect = el('select', {
    id: 'filter-account',
    onChange: (e) => { filter.accountId = e.target.value || null; onChange('accountId'); },
  }, [
    el('option', { value: '', selected: !filter.accountId }, 'Todas as contas'),
    ...accounts.map((a) => el('option', { value: a.id, selected: filter.accountId === a.id }, accountLabel(a))),
  ]);
  const daysSelect = el('select', {
    id: 'filter-days',
    onChange: (e) => { filter.days = e.target.value ? Number(e.target.value) : null; onChange('days'); },
  }, [
    el('option', { value: '', selected: !filter.days }, 'Todo o histórico'),
    ...AUDIT_DAY_CHOICES.map((n) => el('option', { value: String(n), selected: filter.days === n }, `Últimos ${n} dias`)),
  ]);
  return [field('filter-account', 'Conta', accountSelect), field('filter-days', 'Período', daysSelect)];
}
