/**
 * E2E da visão por banco e do saldo Disponível × Investido (VF-FEAT-03): cards de Bancos, resumo por banco, detalhe de
 * um banco (só as contas dele), aporte como transferência entre contas do banco, meta ligada ao investimento e dashboard.
 * Rodar com `npm run test:e2e`.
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
const today = new Date().toISOString().slice(0, 10);

const app = await launchApp(pw);
const { page } = app;
let step = 'início';
const log = (name) => { step = name; console.info(`  · ${name}`); };
const card = async (label) => (await page.locator('article.card', { has: page.getByText(label, { exact: true }) }).first().locator('.card__value').innerText()).trim();
const detail = async () => (await page.locator('#bank-detail').innerText()).replace(/\s+/g, ' ');
const money = (v) => new RegExp(`R\\$\\s?${v.replace('.', '\\.')}`);

try {
  await registerUser(page, app.base, 'Banco');
  await page.goto(`${app.base}/pages/bancos.html`);
  await page.waitForSelector('#calc-balances', { timeout: 30000 });
  const uid = await page.evaluate(async () => { const { auth } = await import('/js/firebase/client.js'); for (let i = 0; i < 50 && !auth.currentUser; i += 1) await new Promise((r) => setTimeout(r, 100)); return auth.currentUser?.uid; });
  const put = (c, id, data) => db.doc(`users/${uid}/${c}/${id}`).set({ ...data, ...stamp() });

  log('seed: Nubank (corrente + CDI com meta), outro banco, aporte, receita e despesa pendente');
  await put('accounts', 'nc', { institution: 'Nubank', name: 'Conta', type: 'checking', initialBalanceCents: 100000, color: '#820ad1', status: 'active' });
  await put('accounts', 'cdi', { institution: 'nubank', name: 'CDI 100', type: 'investment', initialBalanceCents: 500000, color: '#820ad1', status: 'active' });
  await put('accounts', 'it', { institution: 'Itaú', name: 'Corrente', type: 'checking', initialBalanceCents: 20000, color: '#ff6600', status: 'active' });
  await put('categories', 'catI', { name: 'Salário', kind: 'income', color: '#00aa00' });
  await put('categories', 'catE', { name: 'Aluguel', kind: 'expense', color: '#aa0000' });
  await put('incomes', 'i1', { description: 'Salário do mês', categoryId: 'catI', amountCents: 80000, expectedDate: noon(today), receivedDate: noon(today), accountId: 'nc', status: 'received', recurrence: 'none' });
  await put('expenses', 'e1', { description: 'Aluguel pendente', categoryId: 'catE', amountCents: 40000, purchaseDate: noon('2099-12-10'), dueDate: noon('2099-12-10'), accountId: 'nc', status: 'pending', recurrence: 'none' });
  await put('transfers', 't1', { fromAccountId: 'nc', toAccountId: 'cdi', amountCents: 30000, date: noon(today), reason: 'Aporte CDI', status: 'confirmed' });
  await put('goals', 'g1', { name: 'Reserva de emergência', targetCents: 1000000, accountId: 'cdi', status: 'active' });
  // nc = 1.000 + 800 − 300 = 1.500,00 · cdi = 5.000 + 300 = 5.300,00 · it = 200,00
  // disponível = 1.700,00 · investido = 5.300,00 · total = 7.000,00

  log('Bancos: cards Saldo total, Disponível e Investido');
  await page.goto(`${app.base}/pages/bancos.html`);
  await page.waitForFunction(() => /Investido/.test(document.querySelector('#page-content')?.innerText ?? ''), null, { timeout: 30000 });
  await page.waitForFunction(() => !/Saldo total\s*—/.test(document.querySelector('#page-content').innerText), null, { timeout: 30000 });
  assert.match(await card('Saldo total'), money('7.000,00'));
  assert.match(await card('Disponível (contas)'), money('1.700,00'));
  assert.match(await card('Investido'), money('5.300,00'));

  log('Visão por banco sem seleção: Nubank agrupa corrente + CDI (instituição com grafia diferente) e Itaú à parte');
  const overviewTable = (await page.locator('#bank-section').innerText()).replace(/\s+/g, ' ');
  assert.match(overviewTable, /Nubank\s*2\s*R\$\s?1\.500,00\s*R\$\s?5\.300,00\s*R\$\s?6\.800,00/);
  assert.match(overviewTable, /Itaú\s*1\s*R\$\s?200,00\s*R\$\s?0,00\s*R\$\s?200,00/);

  log('escolher o Nubank: só as contas dele, com disponível/investido/total e resultado do mês');
  await page.selectOption('#bank-select', { label: 'Nubank' });
  await page.waitForSelector('#bank-detail', { timeout: 30000 });
  let d = await detail();
  assert.match(d, /Disponível no banco R\$\s?1\.500,00/);
  assert.match(d, /Investido no banco R\$\s?5\.300,00/);
  assert.match(d, /Total no banco R\$\s?6\.800,00/);
  assert.match(d, /Recebido R\$\s?800,00 − pago R\$\s?0,00/);
  assert.ok(d.includes('CDI 100') && d.includes('Conta'));
  assert.equal(d.includes('Itaú'), false, 'conta de outro banco apareceu no detalhe');
  assert.ok(d.includes('Salário do mês'), 'receita nas últimas movimentações');
  assert.ok(d.includes('(entre contas do banco)'), 'aporte entre contas do mesmo banco marcado como interno');
  assert.ok(d.includes('Aluguel pendente'), 'vencimento próximo');
  assert.ok(d.includes('Reserva de emergência'), 'meta ligada ao CDI');
  assert.match(d, /R\$\s?5\.300,00 \/ R\$\s?10\.000,00/);
  assert.equal(d.includes('null'), false, 'texto "null" solto na tela');

  log('trocar para o Itaú e voltar a "Todos os bancos"');
  await page.selectOption('#bank-select', { label: 'Itaú' });
  await page.waitForFunction(() => /Total no banco\s*R\$\s?200,00/.test(document.querySelector('#bank-detail')?.innerText.replace(/\s+/g, ' ') ?? ''), null, { timeout: 30000 });
  d = await detail();
  assert.equal(d.includes('CDI 100'), false);
  await page.selectOption('#bank-select', '');
  await page.waitForFunction(() => !document.querySelector('#bank-detail'));

  log('Dashboard: total 7.000,00, disponível 1.700,00, investido 5.300,00');
  await page.goto(`${app.base}/pages/dashboard.html`);
  await page.waitForSelector('#dashboard-breakdown', { timeout: 30000 });
  const hero = (await page.locator('.hero__main').innerText()).replace(/\s+/g, ' ');
  assert.match(hero, /R\$\s?7\.000,00/);
  assert.match(hero, /Disponível \(contas\) R\$\s?1\.700,00/);
  assert.match(hero, /Investido R\$\s?5\.300,00/);

  assert.deepEqual(app.problems, [], `problemas no console: ${app.problems.join(' | ')}`);
  console.info('E2E visão por banco OK');
} catch (error) {
  console.error(`E2E visão por banco FALHOU na etapa: ${step}`);
  console.error(error);
  console.error('conteúdo:', (await page.locator('#page-content').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 800));
  process.exitCode = 1;
} finally {
  await app.close();
}
