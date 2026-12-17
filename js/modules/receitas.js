/**
 * Receitas — Fase 3: CRUD completo integrado ao Firestore.
 * - Lista receitas com filtros
 * - Modal para criar/editar receita
 * - Ações: marcar como recebida, cancelar
 * - Validação client-side espelhando Security Rules
 * - Persistência em users/{uid}/incomes
 */
import { brDateInput } from '../components/date-input.js';
import { el, $, toast, refreshIcons } from '../components/dom.js';
import { openModal, closeModal } from '../components/modal.js';
import { createMonthSummary, monthChoices, stepMonthSelect } from '../components/month-summary.js';
import { toggleSettledDate, formatCentsInput, formatDate, clearErrors, showFormErrors as showErrors, confirmModal } from '../components/form-kit.js';
import { filterMovements, accountLabel } from '../core/model.js';
import { summarizeMovements } from '../core/aggregates.js';
import {
  listIncomes,
  listIncomesOfMonth,
  createIncome,
  updateIncome,
  deleteIncome,
  markIncomeReceived,
  cancelIncome,
  getRecurrenceOptions,
  getIncomeStatusOptions,
  formatCents,
  parseMoneyToCents,
} from '../services/incomes.js';
import { createPager, loadUntilCovered } from '../services/pager.js';
import { createAuditFilterFields, auditRange } from '../components/audit-filters.js';
import { createPagerFooter } from '../components/pager-footer.js';
import { listCategories, categoryLabel } from '../services/categories.js';
import { listAccounts } from '../services/accounts.js';

import { todayInAppZone, currentMonthKey } from '../utils/dates.js';
import { rememberChoice, recallChoice } from '../utils/lastChoice.js';
import { newOperationId } from '../services/financeApi.js';
import { openReversalModal } from '../components/reversal-modal.js';
export const meta = { title: 'Receitas', icon: 'trending-up' };

let currentUser = null;
let pageRoot = null; // contêiner DESTA página: redesenhar sempre nele, nunca no <main> global (VF-PERF-02)
let incomesCache = [];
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
  // Paginação por cursor (VF-4-03): só a página mais recente; "Carregar mais antigas" no rodapé.
  pager = createPager({
    fetchPage: ({ limit, startAfterId }) => listIncomes(currentUser.uid, { limit, startAfterId }),
  });
  [, , categoriesCache, accountsCache] = await Promise.all([
    pager.loadFirst(),
    loadMonthData(),
    listCategories(currentUser.uid),
    listAccounts(currentUser.uid),
  ]);
  incomesCache = pager.items;
  applyFilters();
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
    next = { month, ...(await listIncomesOfMonth(currentUser.uid, month)) };
  } catch (error) {
    console.error('[receitas] falha ao carregar o resumo do mês', error);
    next = { month, failed: true };
  }
  if (seq === monthSeq) monthData = next;
}

/** Itens completos do mês filtrado (quando já carregados); senão, os da página carregada. */
function filterSource() {
  const complete = currentFilter.month && monthData && monthData.month === currentFilter.month && !monthData.failed;
  return complete ? monthData.items : incomesCache;
}

function buildMonthSummary() {
  const month = summaryMonth();
  const ready = monthData && monthData.month === month;
  const summary = ready && !monthData.failed
    ? summarizeMovements(filterMovements(monthData.items, { status: 'all', month: null, categoryId: currentFilter.categoryId }, { dateField: 'expectedDate' }),
      { settledStatus: 'received', dateField: 'expectedDate', today: todayInAppZone() })
    : null;
  return createMonthSummary({ month, summary, truncated: Boolean(ready && monthData.truncated), failed: Boolean(ready && monthData.failed),
    labels: { total: 'Previsto no mês', settled: 'Recebido', pending: 'A receber', settledIcon: 'check-circle-2', tone: 'income' } });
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
  incomesCache = pager.items;
  renderPage(pageRoot);
}

/** Aplica filtros atuais. */
function applyFilters() {
  // Filtros são aplicados na renderização da tabela
}

/** Renderiza a página completa. */
function renderPage(container) {
  const header = el('section', { class: 'panel' }, [
    el('div', { class: 'panel__header' }, [
      el('span', { class: 'card__icon' }, [el('i', { 'data-lucide': 'trending-up', 'aria-hidden': 'true' })]),
      el('div', {}, [
        el('h2', { text: 'Receitas' }),
        el('p', { class: 'card__hint', text: 'Receitas previstas e recebidas, com recorrência e histórico mensal.' }),
      ]),
      el('div', { class: 'topbar__spacer' }),
      el('button', {
        type: 'button',
        class: 'btn btn--primary',
        onClick: () => openIncomeModal(),
        html: '<i data-lucide="plus" aria-hidden="true"></i> Nova receita',
      }),
    ]),
  ]);

  const cards = buildMonthSummary();

  const filterBar = createFilterBar();
  const table = createIncomesTable();

  const nodes = [
    header,
    cards,
    filterBar,
    el('section', { class: 'panel' }, [
      el('div', { class: 'panel__header' }, [
        el('h2', { text: 'Receitas registradas' }),
        el('div', { class: 'topbar__spacer' }),
        el('span', { class: 'badge', text: `${getFilteredIncomes().length} registro${getFilteredIncomes().length !== 1 ? 's' : ''}` }),
      ]),
      el('div', { class: 'panel__body panel__body--flush' }, [table]),
    ]),
    createPagerFooter({ pager, noun: 'receitas', onLoadMore: loadMore }),
  ];

  container.replaceChildren(...nodes.filter(Boolean));
  refreshIcons();
}

/** Cria barra de filtros. */
function createFilterBar() {
  const statusOptions = [
    { value: 'all', label: 'Todos' },
    { value: 'pending', label: 'Previstas' },
    { value: 'received', label: 'Recebidas' },
    { value: 'cancelled', label: 'Canceladas' },
  ];

  const monthOptions = [{ value: '', label: 'Todos os meses' }];
  const loaded = new Set((incomesCache).map((i) => String(i.expectedDate ?? '').slice(0, 7)));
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
 * Retorna receitas filtradas.
 * Filtro client-side: vale enquanto a listagem não for paginada. Com paginação
 * futura, migrar status/mês/categoria para options.where no serviço (campos
 * únicos, sem índice composto novo).
 */
function getFilteredIncomes() {
  return filterMovements(filterSource(), { ...currentFilter, ...auditRange(currentFilter) }, { dateField: 'expectedDate' });
}

/** Conta/período (VF-FEAT-02): o período carrega mais páginas até cobri-lo e redesenha; a conta só refiltra. */
async function onAuditFilterChange(field) {
  if (field === 'days' && currentFilter.days) {
    await loadUntilCovered(pager, { dateField: 'expectedDate', from: auditRange(currentFilter).from });
    incomesCache = pager.items;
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
  const tableContainer = $('#incomes-table-container');
  if (tableContainer) {
    tableContainer.replaceWith(createIncomesTable());
    refreshIcons();
  }
}

/** Cria a tabela de receitas. */
/** Setas ‹ › do filtro de mês: move o filtro um mês (a partir do mês atual em "Todos os meses") e recarrega lista e resumo. */
function stepFilterMonth(delta) {
  const select = $('#filter-month');
  const month = select ? stepMonthSelect(select, delta, currentMonthKey()) : null;
  if (!month) return;
  currentFilter.month = month;
  refreshTable();
  refreshSummary();
}

function createIncomesTable() {
  const filtered = getFilteredIncomes();

  if (!filtered.length) {
    return el('div', { id: 'incomes-table-container', class: 'empty' }, [
      el('div', { class: 'empty__icon' }, [el('i', { 'data-lucide': 'trending-up', 'aria-hidden': 'true' })]),
      el('p', { class: 'empty__title', text: 'Nenhuma receita encontrada' }),
      el('p', { class: 'empty__text', text: hasActiveFilters()
        ? 'Tente ajustar os filtros acima.'
        : 'Registre salário, bônus ou outras entradas para acompanhar o previsto versus o realizado.' }),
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
    { key: 'expectedDate', label: 'Prevista', render: (v) => formatDate(v) },
    { key: 'receivedDate', label: 'Recebida', render: (v) => v ? formatDate(v) : '—' },
    { key: 'status', label: 'Status', render: (v) => getStatusLabel(v) },
  ];

  const headWithActions = el('tr', {}, [
    ...columns.map((c) => el('th', { class: c.numeric ? 'num' : '', text: c.label })),
    el('th', { text: 'Ações' }),
  ]);

  const bodyWithActions = filtered.map((income) =>
    el('tr', {}, [
      ...columns.map((column) => {
        const value = income[column.key];
        const display = column.render ? column.render(value) : (value ?? '—');
        return el('td', {
          class: column.numeric ? 'num' : '',
          text: display,
        });
      }),
      el('td', { class: 'actions' }, createIncomeActions(income)),
    ])
  );

  return el('div', { id: 'incomes-table-container', class: 'table-wrap' }, [
    el('table', { class: 'table' }, [
      el('thead', {}, [headWithActions]),
      el('tbody', {}, bodyWithActions),
    ]),
  ]);
}

/** Cria botões de ação para uma receita. */
function createIncomeActions(income) {
  const actions = [];

  if (income.status === 'pending') {
    actions.push(
      el('button', {
        type: 'button',
        class: 'btn btn--icon btn--success',
        'aria-label': `Marcar ${income.description} como recebida`,
        onClick: () => confirmMarkReceived(income),
        html: '<i data-lucide="check-circle-2" aria-hidden="true"></i>',
      })
    );
    actions.push(
      el('button', {
        type: 'button',
        class: 'btn btn--icon btn--danger',
        'aria-label': `Cancelar ${income.description}`,
        onClick: () => confirmCancelIncome(income),
        html: '<i data-lucide="x-circle" aria-hidden="true"></i>',
      })
    );
  }

  // VF-ARQ-02: receita RECEBIDA é imutável (saldo/histórico): só estorno compensatório pelo servidor.
  if (income.status === 'received') {
    actions.push(
      el('button', {
        type: 'button',
        class: 'btn btn--icon btn--danger',
        'aria-label': `Estornar ${income.description}`,
        title: 'Estornar (lançamento compensatório)',
        onClick: () => openReversalModal({
          user: currentUser, kind: 'income', targetId: income.id, amountCents: Number(income.amountCents) || 0,
          summary: `${income.description} — ${formatCents(Number(income.amountCents) || 0)} (${accountLabelOf(income.accountId)})`,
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
      'aria-label': `Editar ${income.description}`,
      onClick: () => openIncomeModal(income),
      html: '<i data-lucide="edit-2" aria-hidden="true"></i>',
    })
  );

  actions.push(
    el('button', {
      type: 'button',
      class: 'btn btn--icon btn--danger',
      'aria-label': `Excluir ${income.description}`,
      onClick: () => confirmDeleteIncome(income),
      html: '<i data-lucide="trash-2" aria-hidden="true"></i>',
    })
  );

  return actions;
}

/** Abre modal para criar/editar receita. */
function openIncomeModal(income = null) {
  const isEdit = !!income;
  const operationId = newOperationId(); // idempotência da criação: duplo clique/retry desta abertura não duplica
  const recurrences = getRecurrenceOptions();
  const statuses = getIncomeStatusOptions();
  const incomeCategories = categoriesCache.filter((c) => c.kind === 'income' || c.kind === 'both');
  const activeAccounts = accountsCache.filter((a) => a.status === 'active');
  // Novo lançamento: repete a última conta/categoria usadas (conveniência; vazio se não existirem mais).
  const lastAccount = income ? '' : recallChoice('income.account', activeAccounts.map((a) => a.id));
  const lastCategory = income ? '' : recallChoice('income.category', incomeCategories.map((c) => c.id));

  const form = el('form', { id: 'income-form', novalidate: true }, [
    el('div', { class: 'form__row' }, [
      el('div', { class: 'form__field' }, [
        el('label', { for: 'description', text: 'Descrição *' }),
        el('input', {
          type: 'text',
          id: 'description',
          name: 'description',
          required: true,
          maxlength: 120,
          value: income?.description ?? '',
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
          onChange: (e) => rememberChoice('income.category', e.target.value),
        }, [
          el('option', { value: '', disabled: true, selected: !income && !lastCategory }, 'Selecione uma categoria'),
          ...incomeCategories.map((c) =>
            el('option', { value: c.id, selected: income ? income.categoryId === c.id : c.id === lastCategory }, categoryLabel(c))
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
          value: income?.amountCents ? formatCentsInput(income.amountCents) : '',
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
          onChange: (e) => rememberChoice('income.account', e.target.value),
        }, [
          el('option', { value: '', disabled: true, selected: !income && !lastAccount }, 'Selecione uma conta'),
          ...activeAccounts.map((a) =>
            el('option', { value: a.id, selected: income ? income.accountId === a.id : a.id === lastAccount }, accountLabel(a))
          ),
        ]),
        el('span', { class: 'form__error', 'data-for': 'accountId' }),
      ]),
    ]),
    el('div', { class: 'form__row' }, [
      el('div', { class: 'form__field' }, [
        el('label', { for: 'expectedDate', text: 'Data prevista *' }),
        brDateInput({ id: 'expectedDate',
          name: 'expectedDate',
          required: true,
          value: income?.expectedDate ?? todayInAppZone(),
        }),
        el('span', { class: 'form__error', 'data-for': 'expectedDate' }),
      ]),
      el('div', { class: 'form__field' }, [
        el('label', { for: 'recurrence', text: 'Recorrência *' }),
        el('select', {
          id: 'recurrence',
          name: 'recurrence',
          required: true,
        }, recurrences.map((r) =>
          el('option', { value: r.value, selected: income?.recurrence === r.value }, r.label)
        )),
        el('span', { class: 'form__error', 'data-for': 'recurrence' }),
      ]),
    ]),
    el('div', { class: 'form__row' }, [
      el('div', { class: 'form__field' }, [
        el('label', { for: 'receivedDate', text: 'Data de recebimento' }),
        brDateInput({ id: 'receivedDate',
          name: 'receivedDate',
          value: income?.receivedDate ?? '',
        }),
      ]),
      el('div', { class: 'form__field' }, [
        el('label', { for: 'status', text: 'Status *' }),
        el('select', {
          id: 'status',
          name: 'status',
          required: true,
        }, statuses.map((s) =>
          el('option', { value: s.value, selected: income?.status === s.value }, s.label)
        )),
        el('span', { class: 'form__error', 'data-for': 'status' }),
      ]),
    ]),
    el('div', { class: 'form__field' }, [
      el('label', { for: 'notes', text: 'Observações' }),
      el('textarea', {
        id: 'notes',
        name: 'notes',
        maxlength: 500,
        rows: 3,
        value: income?.notes ?? '',
      }),
    ]),
  ]);

  const footer = [
    el('button', { type: 'button', class: 'btn btn--secondary', onClick: closeModal, text: 'Cancelar' }),
    el('button', { type: 'submit', class: 'btn btn--primary', text: isEdit ? 'Salvar alterações' : 'Criar receita' }),
  ];

  const modal = openModal({
    title: isEdit ? `Editar receita: ${income.description}` : 'Nova receita',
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
      expectedDate: formData.get('expectedDate'),
      receivedDate: formData.get('receivedDate') || undefined,
      accountId: formData.get('accountId'),
      status: formData.get('status'),
      recurrence: formData.get('recurrence'),
      notes: formData.get('notes').trim() || undefined,
    };

    clearErrors(form);
    const result = isEdit
      ? await updateIncome(currentUser.uid, income.id, rawData)
      : await createIncome(currentUser.uid, { ...rawData, operationId });

    if (result.ok) {
      toast(isEdit ? 'Receita atualizada com sucesso.' : 'Receita criada com sucesso.');
      closeModal();
      await loadData();
      renderPage(pageRoot);
    } else {
      showErrors(form, result.errors);
    }
    submitBtn.disabled = false;
    submitBtn.textContent = isEdit ? 'Salvar alterações' : 'Criar receita';
  }

  toggleSettledDate(form, { settled: 'received', dateId: 'receivedDate' });
  form.addEventListener('submit', handleSubmit);
  $('#description', form).focus();
}

/** Confirma marcar como recebida. */
async function confirmMarkReceived(income) {
  const result = await markIncomeReceived(currentUser.uid, income.id);
  if (result.ok) {
    toast('Receita marcada como recebida.');
    await loadData();
    renderPage(pageRoot);
  } else {
    toast(result.errors?._form ?? 'Erro ao marcar como recebida.', 5000);
  }
}

/** Pede confirmação (cancelar é terminal) e só então cancela. */
function confirmCancelIncome(income) {
  confirmModal({
    title: 'Cancelar receita',
    message: `Cancelar a receita "${income.description}"?`,
    hint: 'A receita cancelada deixa de contar nos totais e nas previsões.',
    confirmLabel: 'Cancelar receita',
    onConfirm: async () => {
      const result = await cancelIncome(currentUser.uid, income.id);
      if (result.ok) {
        toast('Receita cancelada.');
        await loadData();
        renderPage(pageRoot);
      } else {
        toast(result.errors?._form ?? 'Erro ao cancelar.', 5000);
      }
    },
  });
}

/** Confirma exclusão. */
function confirmDeleteIncome(income) {
  const body = el('div', {}, [
    el('p', { text: `Tem certeza que deseja excluir a receita "${income.description}"?` }),
    el('p', { class: 'card__hint', text: income.status === 'received' && income.accountId
      ? `Receita recebida: ao excluir, ${formatCents(Number(income.amountCents) || 0)} saem do saldo de ${accountLabelOf(income.accountId)} (o saldo é calculado dos lançamentos, nada é regravado).`
      : 'Receita não recebida: o saldo de nenhuma conta é afetado.' }),
    el('p', { class: 'card__hint', text: 'Esta ação não pode ser desfeita.' }),
  ]);

  const footer = [
    el('button', { type: 'button', class: 'btn btn--secondary', onClick: closeModal, text: 'Cancelar' }),
    el('button', {
      type: 'button',
      class: 'btn btn--danger',
      onClick: async () => {
        closeModal();
        const result = await deleteIncome(currentUser.uid, income.id);
        if (result.ok) {
          toast(result.reversedCents ? `Receita excluída — ${formatCents(result.reversedCents)} estornados em ${accountLabelOf(result.accountId)}.` : 'Receita excluída.');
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

function accountLabelOf(accountId) {
  const a = accountsCache.find((x) => x.id === accountId);
  return a ? accountLabel(a) : '—';
}

function getCategoryLabel(categoryId) {
  const cat = categoriesCache.find((c) => c.id === categoryId);
  return cat?.name ?? categoryId ?? '—';
}

/** Rótulo da opção no select: nome + tipo (Receita/Despesa/Ambos). */
function getStatusLabel(value) {
  const statuses = getIncomeStatusOptions();
  const found = statuses.find((s) => s.value === value);
  return found?.label ?? value;
}
