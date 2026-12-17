/**
 * Despesas — Fase 3: CRUD completo integrado ao Firestore.
 * - Lista despesas com filtros
 * - Modal para criar/editar despesa
 * - Ações: marcar como paga, cancelar
 * - Validação client-side espelhando Security Rules
 * - Persistência em users/{uid}/expenses
 */
import { brDateInput } from '../components/date-input.js';
import { el, $, toast, refreshIcons } from '../components/dom.js';
import { openModal, closeModal } from '../components/modal.js';
import { createMonthSummary, monthChoices, stepMonthSelect } from '../components/month-summary.js';
import { toggleSettledDate, formatCentsInput, formatDate, clearErrors, showFormErrors as showErrors, confirmModal } from '../components/form-kit.js';
import { filterMovements, accountLabel } from '../core/model.js';
import { summarizeMovements } from '../core/aggregates.js';
import {
  listExpenses,
  listExpensesOfMonth,
  createExpense,
  updateExpense,
  deleteExpense,
  markExpensePaid,
  cancelExpense,
  getRecurrenceOptions,
  getExpenseStatusOptions,
  formatCents,
  parseMoneyToCents,
} from '../services/expenses.js';
import { createPager, loadUntilCovered } from '../services/pager.js';
import { loadBalances } from '../services/balances.js';
import { createAuditFilterFields, auditRange } from '../components/audit-filters.js';
import { createPagerFooter } from '../components/pager-footer.js';
import { listCategories, categoryLabel } from '../services/categories.js';
import { listAccounts } from '../services/accounts.js';

import { todayInAppZone, currentMonthKey } from '../utils/dates.js';
import { rememberChoice, recallChoice } from '../utils/lastChoice.js';
import { newOperationId } from '../services/financeApi.js';
import { openReversalModal } from '../components/reversal-modal.js';
export const meta = { title: 'Despesas', icon: 'trending-down' };

let currentUser = null;
let pageRoot = null; // contêiner DESTA página: redesenhar sempre nele, nunca no <main> global (VF-PERF-02)
let expensesCache = [];
let pager = null;
let categoriesCache = [];
let accountsCache = [];
let currentFilter = { status: 'all', month: null, categoryId: null, accountId: null, days: null };
let monthData = null; // { month, items, truncated } | { month, failed } do mês exibido no resumo (VF-UX-01)
let monthSeq = 0;

/** Render principal do módulo. */
export async function render(container, { user }) {
  currentUser = user;
  pageRoot = container;
  await loadData();
  renderPage(container);
}

/** Carrega dados iniciais. */
async function loadData() {
  // Paginação por cursor (VF-4-03): busca as mais recentes (vencimento desc) e exibe em ordem
  // crescente de vencimento, como antes; "Carregar mais antigas" no rodapé.
  pager = createPager({
    fetchPage: ({ limit, startAfterId }) => listExpenses(currentUser.uid, {
      orderBy: ['dueDate', 'desc'], limit, startAfterId,
    }),
  });
  [, , categoriesCache, accountsCache] = await Promise.all([
    pager.loadFirst(),
    loadMonthData(),
    listCategories(currentUser.uid),
    listAccounts(currentUser.uid),
  ]);
  expensesCache = [...pager.items].reverse();
}

/** Mês do resumo: o filtro de mês, ou o mês atual quando não há filtro. */
function summaryMonth() {
  return currentFilter.month || currentMonthKey();
}

/** Lê TODOS os lançamentos do mês do resumo (não só a página carregada). Falha vira estado `failed`, nunca exceção. */
async function loadMonthData() {
  const month = summaryMonth();
  const seq = ++monthSeq;
  let next;
  try {
    next = { month, ...(await listExpensesOfMonth(currentUser.uid, month)) };
  } catch (error) {
    console.error('[despesas] falha ao carregar o resumo do mês', error);
    next = { month, failed: true };
  }
  if (seq === monthSeq) monthData = next;
}

/** Itens completos do mês filtrado (quando já carregados); senão, os da página carregada. */
function filterSource() {
  const complete = currentFilter.month && monthData && monthData.month === currentFilter.month && !monthData.failed;
  return complete ? [...monthData.items].reverse() : expensesCache;
}

function buildMonthSummary() {
  const month = summaryMonth();
  const ready = monthData && monthData.month === month;
  const summary = ready && !monthData.failed
    ? summarizeMovements(filterMovements(monthData.items, { status: 'all', month: null, categoryId: currentFilter.categoryId }, { dateField: 'dueDate' }),
      { settledStatus: 'paid', dateField: 'dueDate', today: todayInAppZone() })
    : null;
  return createMonthSummary({ month, summary, truncated: Boolean(ready && monthData.truncated), failed: Boolean(ready && monthData.failed),
    labels: { total: 'Previsto no mês', settled: 'Pago', pending: 'A pagar', settledIcon: 'check-circle-2', tone: 'expense' } });
}

/** Recarrega e redesenha só o resumo (troca de mês). */
async function refreshSummary() {
  const mark = pageRoot;
  const slot = mark?.querySelector('#month-summary');
  if (slot) slot.replaceWith(buildMonthSummary());
  await loadMonthData();
  const again = mark?.querySelector('#month-summary');
  if (again) again.replaceWith(buildMonthSummary());
  refreshTable();
  refreshIcons();
}

async function loadMore() {
  await pager.loadMore();
  expensesCache = [...pager.items].reverse();
  renderPage(pageRoot);
}

/** Renderiza a página completa. */
function renderPage(container) {
  const header = el('section', { class: 'panel' }, [
    el('div', { class: 'panel__header' }, [
      el('span', { class: 'card__icon' }, [el('i', { 'data-lucide': 'trending-down', 'aria-hidden': 'true' })]),
      el('div', {}, [
        el('h2', { text: 'Despesas' }),
        el('p', { class: 'card__hint', text: 'Despesas por categoria, vencimentos, parcelamentos e orçamento mensal.' }),
        el('p', { class: 'card__hint', text: 'Despesa direta debita a conta bancária indicada ao ser paga. Compras no cartão de crédito não entram aqui: são lançadas e acompanhadas em Cartões / Faturas, e pagar a fatura é o que abate a conta bancária.' }),
      ]),
      el('div', { class: 'topbar__spacer' }),
      el('button', {
        type: 'button',
        class: 'btn btn--primary',
        onClick: () => openExpenseModal(),
        html: '<i data-lucide="plus" aria-hidden="true"></i> Nova despesa',
      }),
    ]),
  ]);

  const cards = buildMonthSummary();

  const filterBar = createFilterBar();
  const table = createExpensesTable();

  const nodes = [
    header,
    cards,
    filterBar,
    el('section', { class: 'panel' }, [
      el('div', { class: 'panel__header' }, [
        el('h2', { text: 'Despesas registradas' }),
        el('div', { class: 'topbar__spacer' }),
        el('span', { class: 'badge', text: `${getFilteredExpenses().length} registro${getFilteredExpenses().length !== 1 ? 's' : ''}` }),
      ]),
      el('div', { class: 'panel__body panel__body--flush' }, [table]),
    ]),
    createPagerFooter({ pager, noun: 'despesas', onLoadMore: loadMore }),
  ];

  container.replaceChildren(...nodes.filter(Boolean));
  refreshIcons();
}

/** Cria barra de filtros. */
function createFilterBar() {
  const statusOptions = [
    { value: 'all', label: 'Todos' },
    { value: 'pending', label: 'Pendentes' },
    { value: 'paid', label: 'Pagas' },
    { value: 'cancelled', label: 'Canceladas' },
  ];

  const monthOptions = [{ value: '', label: 'Todos os meses' }];
  const loaded = new Set((expensesCache).map((i) => String(i.dueDate ?? '').slice(0, 7)));
  for (const m of monthChoices(loaded, { current: currentMonthKey(), selected: currentFilter.month })) {
    const [y, mo] = m.split('-');
    monthOptions.push({ value: m, label: `${mo}/${y}` });
  }

  return el('section', { class: 'panel' }, [
    el('div', { class: 'panel__header' }, [
      el('h2', { text: 'Filtros' }),
    ]),
    el('div', { class: 'panel__body filter-body' }, [
      el('div', { class: 'form__row filter-row' }, [
        el('div', { class: 'form__field filter-field' }, [
          el('label', { for: 'filter-status', text: 'Status' }),
          el('select', {
            id: 'filter-status',
            value: currentFilter.status,
            onChange: (e) => {
              currentFilter.status = e.target.value;
              refreshTable();
            },
          }, statusOptions.map((o) => el('option', { value: o.value, selected: currentFilter.status === o.value }, o.label))),
        ]),
        el('div', { class: 'form__field filter-field' }, [
          el('label', { for: 'filter-month', text: 'Mês' }),
          el('select', {
            id: 'filter-month',
            value: currentFilter.month ?? '',
            onChange: (e) => {
              currentFilter.month = e.target.value || null;
              refreshTable();
              refreshSummary();
            },
          }, monthOptions.map((o) => el('option', { value: o.value, selected: currentFilter.month === o.value }, o.label))),
          el('div', { class: 'toolbar', role: 'group', 'aria-label': 'Navegar entre meses' }, [
            el('button', { type: 'button', class: 'btn btn--secondary', id: 'filter-month-prev', 'aria-label': 'Mês anterior', text: '‹', onClick: () => stepFilterMonth(-1) }),
            el('button', { type: 'button', class: 'btn btn--secondary', id: 'filter-month-next', 'aria-label': 'Próximo mês', text: '›', onClick: () => stepFilterMonth(1) }),
          ]),
        ]),
        el('div', { class: 'form__field filter-field' }, [
          el('label', { for: 'filter-category', text: 'Categoria' }),
          el('select', {
            id: 'filter-category',
            value: currentFilter.categoryId ?? '',
            onChange: (e) => {
              currentFilter.categoryId = e.target.value || null;
              refreshTable();
              refreshSummary();
            },
          }, [
            el('option', { value: '', selected: !currentFilter.categoryId }, 'Todas as categorias'),
            ...categoriesCache.map((c) =>
              el('option', { value: c.id, selected: currentFilter.categoryId === c.id }, c.name)
            ),
          ]),
        ]),
        ...createAuditFilterFields({ accounts: accountsCache, filter: currentFilter, onChange: onAuditFilterChange }),
      ]),
    ]),
  ]);
}

/**
 * Retorna despesas filtradas.
 * Filtro client-side: vale enquanto a listagem não for paginada. Com paginação
 * futura, migrar status/mês/categoria para options.where no serviço (campos
 * únicos, sem índice composto novo).
 */
function getFilteredExpenses() {
  return filterMovements(filterSource(), { ...currentFilter, ...auditRange(currentFilter) }, { dateField: 'dueDate' });
}

/** Conta/período (VF-FEAT-02): o período carrega mais páginas até cobri-lo e redesenha; a conta só refiltra. */
async function onAuditFilterChange(field) {
  if (field === 'days' && currentFilter.days) {
    await loadUntilCovered(pager, { dateField: 'dueDate', from: auditRange(currentFilter).from });
    expensesCache = [...pager.items].reverse();
    renderPage(pageRoot);
    return;
  }
  refreshTable();
}

/** true quando algum filtro de status/mês/categoria está ativo. */
function hasActiveFilters() {
  return currentFilter.status !== 'all' || Boolean(currentFilter.month) || Boolean(currentFilter.categoryId) || Boolean(currentFilter.accountId) || Boolean(currentFilter.days);
}

/** Atualiza apenas a tabela. */
function refreshTable() {
  const tableContainer = $('#expenses-table-container');
  if (tableContainer) {
    tableContainer.replaceWith(createExpensesTable());
    refreshIcons();
  }
}

/** Cria a tabela de despesas. */
/**
 * Aviso (não bloqueia) ao AGENDAR uma despesa pendente: se o saldo atual da conta não cobre o valor, o pagamento só será
 * possível depois de entrar dinheiro (o servidor recusa pagar sem saldo). Melhor esforço: falha de leitura não atrapalha o salvar.
 */
async function warnIfScheduledUncovered(rawData) {
  if (rawData.status !== 'pending') return;
  try {
    const amount = parseMoneyToCents(rawData.amountCents);
    const account = accountsCache.find((a) => a.id === rawData.accountId);
    if (!account || !Number.isInteger(amount)) return;
    const { balances, truncated } = await loadBalances(currentUser.uid, [account]);
    const available = balances.get(account.id) ?? 0;
    if (!truncated.length && available < amount) {
      toast(`Atenção: o saldo atual de ${accountLabel(account)} (${formatCents(available)}) não cobre esta despesa (${formatCents(amount)}). Ela fica pendente e só poderá ser paga quando houver saldo.`, 9000);
    }
  } catch (error) {
    console.error('[despesas] não foi possível conferir o saldo do agendamento', error);
  }
}

/** Setas ‹ › do filtro de mês: move o filtro um mês (a partir do mês atual em "Todos os meses") e recarrega lista e resumo. */
function stepFilterMonth(delta) {
  const select = $('#filter-month');
  const month = select ? stepMonthSelect(select, delta, currentMonthKey()) : null;
  if (!month) return;
  currentFilter.month = month;
  refreshTable();
  refreshSummary();
}

function createExpensesTable() {
  const filtered = getFilteredExpenses();

  if (!filtered.length) {
    return el('div', { id: 'expenses-table-container', class: 'empty' }, [
      el('div', { class: 'empty__icon' }, [el('i', { 'data-lucide': 'trending-down', 'aria-hidden': 'true' })]),
      el('p', { class: 'empty__title', text: 'Nenhuma despesa encontrada' }),
      el('p', { class: 'empty__text', text: hasActiveFilters()
        ? 'Tente ajustar os filtros acima.'
        : 'Cadastre contas do mês para controlar vencimentos e comparar com o orçamento.' }),
      hasActiveFilters() ? el('button', {
        type: 'button',
        class: 'btn btn--secondary',
        onClick: () => {
          currentFilter = { status: 'all', month: null, categoryId: null, accountId: null, days: null };
          refreshTable();
        },
        text: 'Limpar filtros',
      }) : null,
    ]);
  }

  const columns = [
    { key: 'description', label: 'Descrição' },
    { key: 'categoryId', label: 'Categoria', render: (v) => getCategoryLabel(v) },
    { key: 'amountCents', label: 'Valor', numeric: true, render: (v) => formatCents(Number(v) || 0) },
    { key: 'dueDate', label: 'Vencimento', render: (v) => formatDate(v) },
    { key: 'paidDate', label: 'Pagamento', render: (v) => v ? formatDate(v) : '—' },
    { key: 'accountId', label: 'Conta debitada', render: (v, item) => (v ? getAccountLabel(v) : (item.status === 'paid' ? '—' : 'Ao pagar')) },
    { key: 'status', label: 'Status', render: (v) => getStatusLabel(v) },
  ];

  const headWithActions = el('tr', {}, [
    ...columns.map((c) => el('th', { class: c.numeric ? 'num' : '', text: c.label })),
    el('th', { text: 'Ações' }),
  ]);

  const bodyWithActions = filtered.map((expense) =>
    el('tr', {}, [
      ...columns.map((column) => {
        const value = expense[column.key];
        const display = column.render ? column.render(value, expense) : (value ?? '—');
        return el('td', {
          class: column.numeric ? 'num' : '',
          text: display,
        });
      }),
      el('td', { class: 'actions' }, createExpenseActions(expense)),
    ])
  );

  return el('div', { id: 'expenses-table-container', class: 'table-wrap' }, [
    el('table', { class: 'table' }, [
      el('thead', {}, [headWithActions]),
      el('tbody', {}, bodyWithActions),
    ]),
  ]);
}

/** Cria botões de ação para uma despesa. */
function createExpenseActions(expense) {
  const actions = [];

  if (expense.status === 'pending') {
    actions.push(
      el('button', {
        type: 'button',
        class: 'btn btn--icon btn--success',
        'aria-label': `Marcar ${expense.description} como paga`,
        onClick: () => confirmMarkPaid(expense),
        html: '<i data-lucide="check-circle-2" aria-hidden="true"></i>',
      })
    );
    actions.push(
      el('button', {
        type: 'button',
        class: 'btn btn--icon btn--danger',
        'aria-label': `Cancelar ${expense.description}`,
        onClick: () => confirmCancelExpense(expense),
        html: '<i data-lucide="x-circle" aria-hidden="true"></i>',
      })
    );
  }

  // VF-ARQ-02: despesa PAGA é imutável (saldo/histórico): só estorno compensatório pelo servidor; as demais editam/excluem.
  if (expense.status === 'paid') {
    actions.push(
      el('button', {
        type: 'button',
        class: 'btn btn--icon btn--danger',
        'aria-label': `Estornar ${expense.description}`,
        title: 'Estornar (lançamento compensatório)',
        onClick: () => openReversalModal({
          user: currentUser, kind: 'expense', targetId: expense.id, amountCents: Number(expense.amountCents) || 0,
          summary: `${expense.description} — ${formatCents(Number(expense.amountCents) || 0)} (${getAccountLabel(expense.accountId)})`,
          onDone: async () => { await loadData(); renderPage(pageRoot); },
        }),
        html: '<i data-lucide="undo-2" aria-hidden="true"></i>',
      })
    );
    return actions;
  }

  actions.push(
    el('button', {
      type: 'button',
      class: 'btn btn--icon',
      'aria-label': `Editar ${expense.description}`,
      onClick: () => openExpenseModal(expense),
      html: '<i data-lucide="edit-2" aria-hidden="true"></i>',
    })
  );

  actions.push(
    el('button', {
      type: 'button',
      class: 'btn btn--icon btn--danger',
      'aria-label': `Excluir ${expense.description}`,
      onClick: () => confirmDeleteExpense(expense),
      html: '<i data-lucide="trash-2" aria-hidden="true"></i>',
    })
  );

  return actions;
}

/** Abre modal para criar/editar despesa. */
function openExpenseModal(expense = null) {
  const isEdit = !!expense;
  const operationId = newOperationId(); // idempotência da criação: duplo clique/retry desta abertura não duplica
  const recurrences = getRecurrenceOptions();
  const statuses = getExpenseStatusOptions();
  const expenseCategories = categoriesCache.filter((c) => c.kind === 'expense' || c.kind === 'both');
  const activeAccounts = accountsCache.filter((a) => a.status === 'active');
  // Novo lançamento: repete a última conta/categoria usadas (conveniência; vazio se não existirem mais).
  const lastAccount = expense ? '' : recallChoice('expense.account', activeAccounts.map((a) => a.id));
  const lastCategory = expense ? '' : recallChoice('expense.category', expenseCategories.map((c) => c.id));

  const form = el('form', { id: 'expense-form', novalidate: true }, [
    el('div', { class: 'form__row' }, [
      el('div', { class: 'form__field' }, [
        el('label', { for: 'description', text: 'Descrição *' }),
        el('input', {
          type: 'text',
          id: 'description',
          name: 'description',
          required: true,
          maxlength: 120,
          value: expense?.description ?? '',
          autocomplete: 'off',
        }),
        el('span', { class: 'form__error', 'data-for': 'description' }),
      ]),
      el('div', { class: 'form__field' }, [
        el('label', { for: 'categoryId', text: 'Categoria *' }),
        el('select', {
          id: 'categoryId',
          name: 'categoryId',
          required: true,
          onChange: (e) => rememberChoice('expense.category', e.target.value),
        }, [
          el('option', { value: '', disabled: true, selected: !expense && !lastCategory }, 'Selecione uma categoria'),
          ...expenseCategories.map((c) =>
            el('option', { value: c.id, selected: expense ? expense.categoryId === c.id : c.id === lastCategory }, categoryLabel(c))
          ),
        ]),
        el('span', { class: 'form__error', 'data-for': 'categoryId' }),
      ]),
    ]),
    el('div', { class: 'form__row' }, [
      el('div', { class: 'form__field' }, [
        el('label', { for: 'amountCents', text: 'Valor (R$) *' }),
        el('input', {
          type: 'text',
          id: 'amountCents',
          name: 'amountCents',
          required: true,
          placeholder: '0,00',
          value: expense?.amountCents ? formatCentsInput(expense.amountCents) : '',
          autocomplete: 'off',
        }),
        el('span', { class: 'form__error', 'data-for': 'amountCents' }),
      ]),
      el('div', { class: 'form__field' }, [
        el('label', { for: 'accountId', text: 'Conta *' }),
        el('select', {
          id: 'accountId',
          name: 'accountId',
          required: true,
          onChange: (e) => rememberChoice('expense.account', e.target.value),
        }, [
          el('option', { value: '', disabled: true, selected: !expense && !lastAccount }, 'Selecione uma conta'),
          ...activeAccounts.map((a) =>
            el('option', { value: a.id, selected: expense ? expense.accountId === a.id : a.id === lastAccount }, accountLabel(a))
          ),
        ]),
        el('span', { class: 'form__error', 'data-for': 'accountId' }),
      ]),
    ]),
    el('div', { class: 'form__row' }, [
      el('div', { class: 'form__field' }, [
        el('label', { for: 'purchaseDate', text: 'Data da compra *' }),
        brDateInput({ id: 'purchaseDate',
          name: 'purchaseDate',
          required: true,
          value: expense?.purchaseDate ?? todayInAppZone(),
        }),
        el('span', { class: 'form__error', 'data-for': 'purchaseDate' }),
      ]),
      el('div', { class: 'form__field' }, [
        el('label', { for: 'dueDate', text: 'Data de vencimento *' }),
        brDateInput({ id: 'dueDate',
          name: 'dueDate',
          required: true,
          value: expense?.dueDate ?? todayInAppZone(),
        }),
        el('span', { class: 'form__error', 'data-for': 'dueDate' }),
      ]),
    ]),
    el('div', { class: 'form__row' }, [
      el('div', { class: 'form__field' }, [
        el('label', { for: 'paidDate', text: 'Data de pagamento' }),
        brDateInput({ id: 'paidDate',
          name: 'paidDate',
          value: expense?.paidDate ?? '',
        }),
      ]),
      el('div', { class: 'form__field' }, [
        el('label', { for: 'recurrence', text: 'Recorrência *' }),
        el('select', {
          id: 'recurrence',
          name: 'recurrence',
          required: true,
        }, recurrences.map((r) =>
          el('option', { value: r.value, selected: expense?.recurrence === r.value }, r.label)
        )),
        el('span', { class: 'form__error', 'data-for': 'recurrence' }),
      ]),
    ]),
    el('div', { class: 'form__row' }, [
      el('div', { class: 'form__field' }, [
        el('label', { for: 'status', text: 'Status *' }),
        el('select', {
          id: 'status',
          name: 'status',
          required: true,
        }, statuses.map((s) =>
          el('option', { value: s.value, selected: expense?.status === s.value }, s.label)
        )),
        el('span', { class: 'form__error', 'data-for': 'status' }),
      ]),
      el('div', { class: 'form__field' }, [
        el('label', { for: 'installmentGroupId', text: 'ID do grupo de parcelas' }),
        el('input', {
          type: 'text',
          id: 'installmentGroupId',
          name: 'installmentGroupId',
          maxlength: 128,
          placeholder: 'Opcional: para parcelamentos',
          value: expense?.installmentGroupId ?? '',
        }),
      ]),
    ]),
    el('div', { class: 'form__field' }, [
      el('label', { for: 'notes', text: 'Observações' }),
      el('textarea', {
        id: 'notes',
        name: 'notes',
        maxlength: 500,
        rows: 3,
        value: expense?.notes ?? '',
      }),
    ]),
  ]);

  const footer = [
    el('button', { type: 'button', class: 'btn btn--secondary', onClick: closeModal, text: 'Cancelar' }),
    el('button', { type: 'submit', class: 'btn btn--primary', text: isEdit ? 'Salvar alterações' : 'Criar despesa' }),
  ];

  const modal = openModal({
    title: isEdit ? `Editar despesa: ${expense.description}` : 'Nova despesa',
    body: form,
    footer,
    onClose: () => form.removeEventListener('submit', handleSubmit),
  });

  const moneyInput = $('#amountCents', modal.overlay);
  moneyInput.addEventListener('blur', () => {
    const cents = parseMoneyToCents(moneyInput.value);
    moneyInput.value = cents !== null ? formatCentsInput(cents) : '';
  });

  async function handleSubmit(event) {
    event.preventDefault();
    const submitBtn = $('button[type="submit"]', form);
    submitBtn.disabled = true;
    submitBtn.textContent = 'Salvando...';

    const formData = new FormData(form);
    const rawData = {
      description: formData.get('description').trim(),
      categoryId: formData.get('categoryId'),
      amountCents: formData.get('amountCents'),
      accountId: formData.get('accountId'),
      purchaseDate: formData.get('purchaseDate'),
      dueDate: formData.get('dueDate'),
      paidDate: formData.get('paidDate') || undefined,
      status: formData.get('status'),
      recurrence: formData.get('recurrence'),
      notes: formData.get('notes').trim() || undefined,
      installmentGroupId: formData.get('installmentGroupId').trim() || undefined,
    };

    clearErrors(form);
    const result = isEdit
      ? await updateExpense(currentUser.uid, expense.id, rawData)
      : await createExpense(currentUser.uid, { ...rawData, operationId });

    if (result.ok) {
      toast(isEdit ? 'Despesa atualizada com sucesso.' : 'Despesa criada com sucesso.');
      closeModal();
      await warnIfScheduledUncovered(rawData);
      await loadData();
      renderPage(pageRoot);
    } else {
      showErrors(form, result.errors);
    }
    submitBtn.disabled = false;
    submitBtn.textContent = isEdit ? 'Salvar alterações' : 'Criar despesa';
  }

  toggleSettledDate(form, { settled: 'paid', dateId: 'paidDate' });
  form.addEventListener('submit', handleSubmit);
  $('#description', form).focus();
}

/** Confirma marcar como paga. */
async function confirmMarkPaid(expense) {
  const result = await markExpensePaid(currentUser.uid, expense.id);
  if (result.ok) {
    toast('Despesa marcada como paga.');
    await loadData();
    renderPage(pageRoot);
  } else {
    toast(result.errors?._form ?? 'Erro ao marcar como paga.', 5000);
  }
}

/** Pede confirmação (cancelar é terminal) e só então cancela. */
function confirmCancelExpense(expense) {
  confirmModal({
    title: 'Cancelar despesa',
    message: `Cancelar a despesa "${expense.description}"?`,
    hint: 'A despesa cancelada deixa de contar nos totais e nas previsões.',
    confirmLabel: 'Cancelar despesa',
    onConfirm: async () => {
      const result = await cancelExpense(currentUser.uid, expense.id);
      if (result.ok) {
        toast('Despesa cancelada.');
        await loadData();
        renderPage(pageRoot);
      } else {
        toast(result.errors?._form ?? 'Erro ao cancelar.', 5000);
      }
    },
  });
}

/** Confirma exclusão. */
function confirmDeleteExpense(expense) {
  const body = el('div', {}, [
    el('p', { text: `Tem certeza que deseja excluir a despesa "${expense.description}"?` }),
    el('p', { class: 'card__hint', text: expense.status === 'paid' && expense.accountId
      ? `Despesa paga: ao excluir, ${formatCents(Number(expense.amountCents) || 0)} voltam ao saldo de ${getAccountLabel(expense.accountId)} (o saldo é calculado dos lançamentos, nada é regravado).`
      : 'Despesa não paga: o saldo de nenhuma conta é afetado.' }),
    el('p', { class: 'card__hint', text: 'Esta ação não pode ser desfeita.' }),
  ]);

  const footer = [
    el('button', { type: 'button', class: 'btn btn--secondary', onClick: closeModal, text: 'Cancelar' }),
    el('button', {
      type: 'button',
      class: 'btn btn--danger',
      onClick: async () => {
        closeModal();
        const result = await deleteExpense(currentUser.uid, expense.id);
        if (result.ok) {
          toast(result.reversedCents ? `Despesa excluída — ${formatCents(result.reversedCents)} estornados em ${getAccountLabel(result.accountId)}.` : 'Despesa excluída.');
          await loadData();
          renderPage(pageRoot);
        } else {
          toast(`Erro: ${result.errors._form}`, 5000);
        }
      },
      text: 'Excluir',
    }),
  ];

  openModal({ title: 'Confirmar exclusão', body, footer });
}

function getAccountLabel(accountId) {
  const a = accountsCache.find((x) => x.id === accountId);
  return a ? accountLabel(a) : '—';
}

function getCategoryLabel(categoryId) {
  const cat = categoriesCache.find((c) => c.id === categoryId);
  return cat?.name ?? categoryId ?? '—';
}

/** Rótulo da opção no select: nome + tipo (Receita/Despesa/Ambos). */
function getStatusLabel(value) {
  const statuses = getExpenseStatusOptions();
  const found = statuses.find((s) => s.value === value);
  return found?.label ?? value;
}
