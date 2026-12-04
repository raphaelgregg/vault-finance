/**
 * E2E do extrato auditável por conta (VF-FEAT-02): saldo corrido, conciliação com o saldo atual, estorno de lançamento
 * anterior à abertura (par original + compensação), previstos fora do saldo, períodos em dias, "todo o período", CSV e o
 * link a partir de Bancos. Rodar com `npm run test:e2e`.
 */
import assert from 'node:assert/strict';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore, Timestamp, FieldValue } from 'firebase-admin/firestore';
import { loadPlaywright, launchApp, registerUser } from './harness.mjs';

const pw = loadPlaywright();
if (!pw) { console.warn('[e2e] playwright não encontrado — cenários ignorados.'); process.exit(0); }
initializeApp({ projectId: 'demo-vault-finance' });
const db = getFirestore();
const noon = (iso) => Timestamp.fromDate(new Date(`${iso}T12:00:00.000Z`));
const stamp = () => ({ createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

const app = await launchApp(pw);
const { page } = app;
let step = 'início';
const log = (name) => { step = name; console.info(`  · ${name}`); };
const table = async () => (await page.locator('#stmt-table').innerText()).replace(/\s+/g, ' ');
const goStatement = async (query = '?conta=accA') => { await page.goto(`${app.base}/pages/extrato.html${query}`); await page.waitForSelector('#stmt-table', { timeout: 30000 }); };
const pickPeriod = async (value) => { await page.selectOption('#stmt-period', value); await page.waitForTimeout(150); };
const card = async (label) => (await page.locator('article.card', { has: page.getByText(label, { exact: true }) }).first().locator('.card__value').innerText()).trim();
const money = (v) => new RegExp(`R\\$\\s?${v.replace('.', '\\.')}`);

try {
  await registerUser(page, app.base, 'Extrato');
  await page.goto(`${app.base}/pages/bancos.html`);
  await page.waitForSelector('#calc-balances', { timeout: 30000 });
  const uid = await page.evaluate(async () => { const { auth } = await import('/js/firebase/client.js'); for (let i = 0; i < 50 && !auth.currentUser; i += 1) await new Promise((r) => setTimeout(r, 100)); return auth.currentUser.uid; });
  const put = (c, id, data) => db.doc(`users/${uid}/${c}/${id}`).set({ ...data, ...stamp() });

  log('seed: conta com abertura em 01/04/2026, estorno de receita anterior à abertura e lançamentos recentes');
  await put('accounts', 'accA', { institution: 'Banco Extrato', name: 'Corrente', type: 'checking', initialBalanceCents: 100000, openingDate: noon('2026-04-01'), color: '#000000', status: 'active' });
  await put('accounts', 'accB', { institution: 'Banco Extrato', name: 'Reserva', type: 'savings', initialBalanceCents: 0, color: '#111111', status: 'active' });
  await put('categories', 'catI', { name: 'Salário', kind: 'income', color: '#00aa00' });
  await put('categories', 'catE', { name: 'Mercado', kind: 'expense', color: '#aa0000' });
  // R$ 300 recebidos ANTES da abertura (já dentro dos R$ 1.000) e estornados depois: o dinheiro saiu → o saldo cai.
  await put('incomes', 'old', { description: 'Venda antiga', categoryId: 'catI', amountCents: 30000, expectedDate: noon('2026-03-10'), accountId: 'accA', status: 'pending', recurrence: 'none' });
  await put('reversals', 'incomes_old', { kind: 'income', targetCollection: 'incomes', targetId: 'old', amountCents: 30000, reason: 'Lançada na conta errada', date: noon('2026-06-01'), originalDate: noon('2026-03-10'), operationId: 'rev-extrato-001', accountId: 'accA', original: { status: 'received', receivedDate: noon('2026-03-10'), amountCents: 30000, accountId: 'accA' } });
  await put('incomes', 'i1', { description: 'Salário julho', categoryId: 'catI', amountCents: 50000, expectedDate: noon('2026-07-05'), receivedDate: noon('2026-07-05'), accountId: 'accA', status: 'received', recurrence: 'none' });
  await put('expenses', 'e1', { description: 'Mercado julho', categoryId: 'catE', amountCents: 7000, purchaseDate: noon('2026-07-20'), dueDate: noon('2026-07-20'), paidDate: noon('2026-07-20'), accountId: 'accA', status: 'paid', recurrence: 'none' });
  await put('expenses', 'e2', { description: 'Aluguel futuro', categoryId: 'catE', amountCents: 90000, purchaseDate: noon('2099-12-10'), dueDate: noon('2099-12-10'), accountId: 'accA', status: 'pending', recurrence: 'none' });
  await put('transfers', 't1', { fromAccountId: 'accA', toAccountId: 'accB', amountCents: 2000, date: noon('2026-07-25'), reason: 'Reserva', status: 'confirmed' });
  await put('debtors', 'dev', { name: 'Maria Devedora', loanDate: noon('2026-06-10'), lentCents: 3000, receivedCents: 3000, status: 'paid' });
  await put('debtPayments', 'p1', { debtId: 'd0', debtorId: 'dev', amountCents: 3000, date: noon('2026-07-28'), accountId: 'accA' });
  await put('incomes', 'r5', { description: 'Recente 5 dias', categoryId: 'catI', amountCents: 1100, expectedDate: noon(daysAgo(5)), receivedDate: noon(daysAgo(5)), accountId: 'accA', status: 'received', recurrence: 'none' });
  await put('incomes', 'r40', { description: 'Recente 40 dias', categoryId: 'catI', amountCents: 2200, expectedDate: noon(daysAgo(40)), receivedDate: noon(daysAgo(40)), accountId: 'accA', status: 'received', recurrence: 'none' });
  // saldo esperado: 1000 + 0 (original anterior à abertura) − 300 (compensação do estorno) + 500 − 70 − 20 + 30 + 11 + 22 = 1.173,00

  log('todo o período: conciliado, saldo atual 1.173,00 e as linhas do estorno, do previsto e do anterior à abertura');
  await goStatement();
  await pickPeriod('all');
  assert.equal(await page.locator('#stmt-reconciled').count(), 1, 'selo de conciliação');
  assert.match(await card('Saldo atual da conta'), money('1.173,00'));
  assert.match(await card('Saldo anterior'), money('1.000,00'));
  let t = await table();
  for (const text of ['Venda antiga', 'Estornado (original — anterior à abertura, não conta)', 'Estorno de receita: Lançada na conta errada', 'Aluguel futuro', 'Previsto (não conta)', 'Para Banco Extrato — Reserva — Reserva', 'Maria Devedora', 'Salário julho', 'Mercado julho']) assert.ok(t.includes(text), `falta "${text}" no extrato`);
  assert.match(t, /Saldo no fim do período R\$\s?1\.173,00/);

  log('previstos podem ser ocultados sem alterar o saldo');
  await page.uncheck('#stmt-nonmoving');
  t = await table();
  assert.equal(t.includes('Aluguel futuro'), false);
  assert.match(await card('Saldo atual da conta'), money('1.173,00'));
  await page.check('#stmt-nonmoving');

  log('últimos 30 dias: só o lançamento de 5 dias atrás; saldo anterior 1.162,00');
  await pickPeriod('30');
  t = await table();
  assert.ok(t.includes('Recente 5 dias'));
  assert.equal(t.includes('Recente 40 dias'), false);
  assert.equal(t.includes('Salário julho'), false);
  assert.match(t, /Saldo anterior R\$\s?1\.162,00/);
  assert.match(await card('Entradas'), money('11,00'));
  assert.match(await card('Saídas'), money('0,00'));
  assert.equal(await page.locator('#stmt-reconciled').count(), 1);

  log('número personalizado de dias (45): inclui o de 40 dias; saldo anterior 1.140,00');
  await pickPeriod('custom');
  await page.fill('#stmt-days', '45');
  await page.waitForTimeout(150);
  t = await table();
  assert.ok(t.includes('Recente 40 dias') && t.includes('Recente 5 dias'));
  assert.match(t, /Saldo anterior R\$\s?1\.140,00/);

  log('exportar CSV: saldo anterior, valores com sinal e estorno');
  await pickPeriod('all');
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#stmt-csv')]);
  const fs = await import('node:fs');
  const csv = fs.readFileSync(await download.path(), 'utf8');
  assert.match(download.suggestedFilename(), /^extrato-banco-extrato-corrente-todo-periodo\.csv$/);
  assert.ok(csv.includes('Saldo anterior') && csv.includes('Estorno de receita') && csv.includes('1173,00'));
  assert.ok(csv.includes('-300,00'), 'compensação do estorno com sinal negativo');

  log('Bancos → link "Extrato" abre a conta certa sem recarregar a página');
  await page.goto(`${app.base}/pages/bancos.html`);
  await page.waitForSelector('#calc-balances', { timeout: 30000 });
  await page.locator('a[aria-label="Extrato de Corrente"]').click();
  await page.waitForSelector('#stmt-table', { timeout: 30000 });
  assert.match(page.url(), /extrato.*conta=accA/);
  assert.equal(await page.locator('#stmt-account').inputValue(), 'accA');

  log('trocar de conta carrega o extrato dela (Reserva: recebeu 20,00 da transferência)');
  await pickPeriod('all');
  await page.selectOption('#stmt-account', 'accB');
  await page.waitForFunction(() => /De Banco Extrato — Corrente — Reserva/.test(document.querySelector('#stmt-table')?.innerText ?? ''));
  assert.match(await card('Saldo atual da conta'), money('20,00'));

  log('Bancos avisa que o saldo da conta inclui o estorno de lançamento anterior à abertura');
  await page.goto(`${app.base}/pages/bancos.html`);
  await page.waitForSelector('#reversal-adjustment-notice', { timeout: 30000 });
  assert.match(await page.locator('#reversal-adjustment-notice').innerText(), /Corrente.*300,00/s);

  log('Receitas: filtros de conta e de período (últimos 30 dias carrega e recorta pela data prevista)');
  await page.goto(`${app.base}/pages/receitas.html`);
  await page.waitForSelector('#filter-days', { timeout: 30000 });
  const rowsText = async () => (await page.locator('#page-content').innerText()).replace(/\s+/g, ' ');
  assert.ok((await rowsText()).includes('Salário julho'));
  await page.selectOption('#filter-days', '30');
  await page.waitForFunction(() => !/Salário julho/.test(document.querySelector('#page-content').innerText));
  let text = await rowsText();
  assert.ok(text.includes('Recente 5 dias') && !text.includes('Recente 40 dias'));
  await page.selectOption('#filter-days', '');
  await page.selectOption('#filter-account', 'accB');
  await page.waitForFunction(() => /Nenhuma receita encontrada/.test(document.querySelector('#page-content').innerText));
  await page.selectOption('#filter-account', 'accA');
  await page.waitForFunction(() => /Salário julho/.test(document.querySelector('#page-content').innerText));

  log('Despesas e Transferências: mesmos filtros (conta de origem OU destino)');
  await page.goto(`${app.base}/pages/despesas.html`);
  await page.waitForSelector('#filter-account', { timeout: 30000 });
  await page.selectOption('#filter-account', 'accB');
  await page.waitForFunction(() => /Nenhuma despesa encontrada/.test(document.querySelector('#page-content').innerText));
  await page.goto(`${app.base}/pages/transferencias.html`);
  await page.waitForSelector('#filter-account', { timeout: 30000 });
  await page.selectOption('#filter-account', 'accB'); // destino da transferência t1
  await page.waitForFunction(() => /Reserva/.test(document.querySelector('#transfers-table-container')?.innerText ?? ''));
  await page.selectOption('#filter-days', '30');
  await page.waitForFunction(() => /Nenhuma transferência encontrada/.test(document.querySelector('#page-content').innerText));

  assert.deepEqual(app.problems, [], `problemas no console: ${app.problems.join(' | ')}`);
  console.info('E2E extrato OK');
} catch (error) {
  console.error(`E2E extrato FALHOU na etapa: ${step}`);
  console.error(error);
  console.error('conteúdo:', (await page.locator('#page-content').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 800));
  process.exitCode = 1;
} finally {
  await app.close();
}
