/**
 * Extrato auditável de uma conta (VF-FEAT-02): todas as movimentações que compõem o saldo, com saldo corrido, período
 * (últimos N dias ou todo o histórico), conciliação com o saldo atual e exportação em CSV.
 * Somente leitura. A lógica é do núcleo puro (`js/core/model/ledger.js`) e do serviço (`js/services/statement.js`);
 * esta página só monta a tela no contêiner recebido.
 * Endereço: /extrato?conta=<id da conta> (link "Extrato" em Bancos).
 */
import { el, toast, refreshIcons } from '../components/dom.js';
import { createStatCard } from '../components/stat-card.js';
import { listAccounts } from '../services/accounts.js';
import { accountLabel } from '../core/model.js';
import { formatCents } from '../utils/money.js';
import { isoToBr } from '../utils/dateText.js';
import { todayInAppZone } from '../utils/dates.js';
import { isPermissionDenied } from '../utils/reversalsAccess.js';
import { loadAccountStatementData, buildStatement, describeEntry, entryStatusLabel, statementToCsv, ENTRY_LABELS, ENTRY_PAGES, READ_LIMIT } from '../services/statement.js';

export const meta = { title: 'Extrato da conta', icon: 'scroll-text' };

const PRESETS = [['7', 'Últimos 7 dias'], ['15', 'Últimos 15 dias'], ['30', 'Últimos 30 dias'], ['60', 'Últimos 60 dias'], ['90', 'Últimos 90 dias'], ['custom', 'Outro número de dias…'], ['all', 'Todo o período da conta']];
const ACCOUNT_LIMIT = 200;

function downloadCsv(filename, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = el('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function render(container, { user } = {}) {
  container.replaceChildren(el('p', { class: 'card__hint', text: 'Carregando contas…' }));
  let accounts;
  try {
    accounts = await listAccounts(user.uid, { limit: ACCOUNT_LIMIT });
  } catch (error) {
    console.error('[extrato] falha ao listar contas', error);
    container.replaceChildren(el('p', { class: 'form-error', id: 'extrato-error', role: 'alert', text: 'Não foi possível carregar as contas. Tente novamente.' }));
    return;
  }
  if (!accounts.length) {
    container.replaceChildren(el('p', { class: 'notice', id: 'extrato-empty', role: 'status', text: 'Nenhuma conta cadastrada. Cadastre uma conta em Bancos para ver o extrato.' }));
    return;
  }

  const wanted = new URLSearchParams(location.search).get('conta');
  const state = { accountId: accounts.some((a) => a.id === wanted) ? wanted : accounts[0].id, preset: '30', customDays: '45', showNonMoving: true, loaded: null, loadError: null, loading: false };
  const today = todayInAppZone();

  const accountSelect = el('select', { id: 'stmt-account', 'aria-label': 'Conta' }, accounts.map((a) => el('option', { value: a.id, text: `${accountLabel(a)}${a.status === 'archived' ? ' (arquivada)' : ''}` })));
  accountSelect.value = state.accountId;
  const presetSelect = el('select', { id: 'stmt-period', 'aria-label': 'Período' }, PRESETS.map(([value, text]) => el('option', { value, text })));
  presetSelect.value = state.preset;
  const customInput = el('input', { type: 'number', id: 'stmt-days', min: '1', max: '3650', step: '1', value: state.customDays, 'aria-label': 'Quantidade de dias' });
  const nonMovingBox = el('input', { type: 'checkbox', id: 'stmt-nonmoving', checked: true });
  const reloadButton = el('button', { type: 'button', class: 'btn btn--secondary', id: 'stmt-reload', text: 'Recarregar' });
  const csvButton = el('button', { type: 'button', class: 'btn btn--secondary', id: 'stmt-csv', text: 'Exportar CSV' });
  const result = el('div', { id: 'stmt-result', 'aria-live': 'polite' });

  // O campo inteiro (rótulo + input) some fora do modo "personalizado": rótulo sem controle ficava solto na tela.
  const daysField = el('div', { class: 'field', hidden: true }, [el('label', { for: 'stmt-days', text: 'Dias' }), customInput]);
  const controls = el('div', { class: 'stmt-controls' }, [
    el('div', { class: 'field' }, [el('label', { for: 'stmt-account', text: 'Conta' }), accountSelect]),
    el('div', { class: 'field' }, [el('label', { for: 'stmt-period', text: 'Período' }), presetSelect]),
    daysField,
    el('label', { class: 'field field--check' }, [nonMovingBox, el('span', { text: 'Mostrar previstos e cancelados' })]),
    reloadButton, csvButton,
    el('a', { class: 'btn btn--ghost', href: 'bancos.html', text: 'Voltar para Bancos' }),
  ]);
  container.replaceChildren(
    el('p', { class: 'card__hint', text: 'Cada lançamento que compõe o saldo da conta, com saldo corrido. Nada é gravado: o extrato é derivado das mesmas movimentações do saldo.' }),
    controls, result,
  );

  const days = () => {
    if (state.preset === 'all') return null;
    const n = Math.floor(Number(state.preset === 'custom' ? state.customDays : state.preset));
    return n >= 1 ? Math.min(n, 3650) : 30;
  };

  async function load() {
    state.loading = true; state.loadError = null; state.loaded = null;
    draw();
    try {
      state.loaded = await loadAccountStatementData(user.uid, state.accountId);
      if (!state.loaded) state.loadError = 'Conta não encontrada.';
    } catch (error) {
      console.error('[extrato] falha ao ler as movimentações', error);
      state.loadError = isPermissionDenied(error)
        ? 'Leitura negada pelas regras de acesso publicadas. Nenhum extrato é exibido para não mostrar dados incompletos.'
        : 'Erro de conexão ao ler as movimentações. Nenhum extrato é exibido até a leitura completa.';
    }
    state.loading = false;
    draw();
  }

  function money(cents) { return formatCents(cents); }

  function draw() {
    daysField.hidden = state.preset !== 'custom';
    csvButton.disabled = !state.loaded;
    if (state.loading) { result.replaceChildren(el('p', { class: 'card__hint', text: 'Lendo as movimentações da conta…' })); return; }
    if (state.loadError) {
      result.replaceChildren(el('div', { class: 'notice', id: 'extrato-error', role: 'alert' }, [el('span', { text: state.loadError })]));
      return;
    }
    const st = buildStatement(state.loaded, { days: days(), today, includeNonMoving: state.showNonMoving });
    state.statement = st;
    const lookups = state.loaded.lookups;
    const period = st.range.from ? `${isoToBr(st.range.from)} a ${isoToBr(st.range.to)}` : 'todo o período';
    const notes = [];
    if (st.truncated.length) notes.push(el('p', { class: 'notice', role: 'alert', id: 'stmt-truncated', text: `Leitura limitada a ${READ_LIMIT} lançamentos por tipo (${st.truncated.join(', ')}): o extrato pode estar incompleto e a conciliação não é afirmada.` }));
    else if (st.reconciled) notes.push(el('p', { class: 'stmt-ok', id: 'stmt-reconciled', role: 'status', text: `Conciliado: saldo de abertura ${money(st.openingCents)} + lançamentos que contam = saldo atual ${money(st.balanceCents)}.` }));
    else notes.push(el('p', { class: 'notice', role: 'alert', id: 'stmt-diverges', text: `Divergência: o extrato soma ${money(st.finalCents)} e o saldo calculado é ${money(st.balanceCents)}. Avise o administrador (Central de validação).` }));
    if (st.undated.length) notes.push(el('p', { class: 'notice', role: 'status', id: 'stmt-undated', text: `${st.undated.length} lançamento(s) sem data já estão somados no saldo anterior: ${st.undated.map((e) => describeEntry(e, lookups)).join('; ')}.` }));
    if (st.afterCount) notes.push(el('p', { class: 'notice', role: 'status', id: 'stmt-after', text: `${st.afterCount} lançamento(s) datado(s) depois de hoje já contam no saldo atual e ficam fora deste período (veja "Todo o período da conta").` }));
    const ignored = st.rows.filter((r) => !r.counts && r.role !== 'pending').length;
    if (ignored) notes.push(el('p', { class: 'card__hint', role: 'status', text: `${ignored} lançamento(s) anteriores à data de abertura da conta aparecem em cinza e não entram no saldo (o saldo de abertura já os inclui).` }));

    const cards = el('div', { class: 'stmt-summary' }, [
      createStatCard('Saldo anterior', money(st.beforeCents), 'arrow-down-to-line', null, st.range.from ? `antes de ${isoToBr(st.range.from)}` : 'saldo de abertura'),
      createStatCard('Entradas', money(st.inCents), 'trending-up', 'income', period),
      createStatCard('Saídas', money(st.outCents), 'trending-down', 'expense', period),
      createStatCard('Saldo no fim do período', money(st.endCents), 'flag', null, st.range.to ? isoToBr(st.range.to) : 'saldo atual'),
      createStatCard('Saldo atual da conta', money(st.balanceCents), 'wallet'),
    ]);

    const link = (entry) => {
      const page = ENTRY_PAGES[entry.collection];
      return page && entry.role !== 'reversal' ? el('a', { href: page, class: 'card__hint', text: 'ver', title: 'Abrir a página do lançamento', 'aria-label': `Abrir ${ENTRY_LABELS[entry.kind] ?? 'lançamento'} na página correspondente` }) : null;
    };
    const rowFor = (entry) => {
      const muted = !entry.counts;
      const amount = entry.deltaCents;
      return el('tr', { class: muted ? 'row-muted' : '', 'data-role': entry.role }, [
        el('td', { text: isoToBr(entry.date) }),
        el('td', { text: ENTRY_LABELS[entry.kind] ?? ENTRY_LABELS[entry.of] ?? entry.kind }),
        el('td', {}, [describeEntry(entry, lookups), ' ', link(entry)]),
        el('td', { text: entryStatusLabel(entry) }),
        el('td', { class: 'num in', text: amount > 0 ? money(amount) : '' }),
        el('td', { class: 'num out', text: amount < 0 ? money(-amount) : '' }),
        el('td', { class: 'num', text: muted ? '' : money(entry.balanceCents) }),
      ]);
    };
    const edge = (label, cents) => el('tr', { class: 'row-edge' }, [el('td', { colspan: '6', text: label }), el('td', { class: 'num', text: money(cents) })]);
    const table = el('div', { class: 'table-wrap' }, [el('table', { class: 'table stmt-table', id: 'stmt-table' }, [
      el('caption', { class: 'sr-only', text: `Extrato de ${accountLabel(state.loaded.account)} — ${period}` }),
      el('thead', {}, [el('tr', {}, ['Data', 'Tipo', 'Descrição', 'Situação'].map((t) => el('th', { text: t })).concat([el('th', { class: 'num', text: 'Entrada' }), el('th', { class: 'num', text: 'Saída' }), el('th', { class: 'num', text: 'Saldo' })]))]),
      el('tbody', {}, [edge('Saldo anterior', st.beforeCents), ...st.rows.map(rowFor), edge('Saldo no fim do período', st.endCents)]),
    ])]);
    const empty = st.rows.length ? null : el('p', { class: 'card__hint', id: 'stmt-no-rows', text: 'Nenhum lançamento neste período.' });
    result.replaceChildren(...[el('div', { class: 'stmt-notes' }, notes), cards, table, empty].filter(Boolean));
    refreshIcons();
  }

  accountSelect.addEventListener('change', () => {
    state.accountId = accountSelect.value;
    history.replaceState(history.state, '', `${location.pathname}?conta=${encodeURIComponent(state.accountId)}`);
    load();
  });
  presetSelect.addEventListener('change', () => { state.preset = presetSelect.value; draw(); });
  customInput.addEventListener('input', () => { state.customDays = customInput.value; if (state.preset === 'custom') draw(); });
  nonMovingBox.addEventListener('change', () => { state.showNonMoving = nonMovingBox.checked; draw(); });
  reloadButton.addEventListener('click', load);
  csvButton.addEventListener('click', () => {
    if (!state.loaded || !state.statement) return;
    const st = state.statement;
    const name = accountLabel(state.loaded.account).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'conta';
    downloadCsv(`extrato-${name}-${st.range.from ?? 'todo-periodo'}${st.range.to ? `-a-${st.range.to}` : ''}.csv`, statementToCsv(st, state.loaded.lookups));
    toast('Extrato exportado.');
  });

  await load();
}
