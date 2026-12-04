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
const detail = async () => (await page.locator('#bank-area').innerText()).replace(/\s+/g, ' ');
const pickBank = (key) => page.locator(`#bank-switch .bank-chip[data-bank="${key}"]`).click();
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

  log('seletor de banco: chips com "Todos os bancos" marcado e um cartão por banco (Nubank agrupa corrente + CDI)');
  assert.equal(await page.locator('#bank-switch .bank-chip[aria-pressed="true"]').innerText().then((t) => t.split('\n')[0]), 'Todos os bancos');
  const nubankCard = (await page.locator('#bank-cards .bank-card[data-bank="nubank"]').innerText()).replace(/\s+/g, ' ');
  assert.match(nubankCard, /Nubank 2 contas R\$\s?6\.800,00/);
  assert.match(nubankCard, /Disponível \(contas\) R\$\s?1\.500,00/);
  assert.match(nubankCard, /Investido R\$\s?5\.300,00/);
  const itauCard = (await page.locator('#bank-cards .bank-card[data-bank="itau"]').innerText()).replace(/\s+/g, ' ');
  assert.match(itauCard, /Itaú 1 conta R\$\s?200,00/);

  log('escolher o Nubank: KPIs e lista de contas passam a ser só dele; detalhe em listas');
  await pickBank('nubank');
  await page.waitForSelector('#bank-detail', { timeout: 30000 });
  assert.equal(await page.locator('#bank-cards').count(), 0, 'cartões por banco somem com um banco escolhido');
  assert.match(await card('Saldo total'), money('6.800,00'));
  assert.match(await card('Disponível (contas)'), money('1.500,00'));
  assert.match(await card('Investido'), money('5.300,00'));
  assert.match(await card('Resultado — ' + new Date().toISOString().slice(5, 7) + '/' + new Date().toISOString().slice(0, 4)), money('800,00'));
  const accountsTable = (await page.locator('#page-content table').last().innerText()).replace(/\s+/g, ' ');
  assert.ok(accountsTable.includes('CDI 100') && accountsTable.includes('Conta'));
  assert.equal(accountsTable.includes('Itaú'), false, 'conta de outro banco na lista');
  let d = await detail();
  assert.equal(d.includes('Itaú'), false, 'conta de outro banco apareceu no detalhe');
  assert.ok(d.includes('Salário do mês'), 'receita nas últimas movimentações');
  assert.equal((d.match(/Entre contas do banco/g) ?? []).length, 1, 'aporte entre contas do banco aparece uma vez');
  assert.ok(d.includes('Aluguel pendente'), 'vencimento próximo');
  assert.ok(d.includes('Reserva de emergência'), 'meta ligada ao CDI');
  assert.match(d, /R\$\s?5\.300,00 de R\$\s?10\.000,00/);
  assert.equal(await page.locator('#bank-cards-panel').count(), 0, 'seção de cartões vazia não é desenhada');
  assert.equal(await page.locator('#bank-series').count(), 0, 'um único mês com movimento não gera "Resultado por mês"');
  assert.equal(d.includes('null'), false, 'texto "null" solto na tela');

  log('trocar para o Itaú e voltar a "Todos os bancos"');
  await pickBank('itau');
  await page.waitForFunction(() => /Itaú/.test(document.querySelector('#bank-switch [aria-pressed="true"]')?.innerText ?? '') && !!document.querySelector('#bank-detail'), null, { timeout: 30000 });
  assert.match(await card('Saldo total'), money('200,00'));
  d = await detail();
  assert.equal(d.includes('CDI 100'), false);
  await pickBank('');
  await page.waitForSelector('#bank-cards', { timeout: 30000 });
  assert.match(await card('Saldo total'), money('7.000,00'));

  log('Dashboard: total 7.000,00, disponível 1.700,00, investido 5.300,00');
  await page.goto(`${app.base}/pages/dashboard.html`);
  await page.waitForSelector('#dashboard-breakdown', { timeout: 30000 });
  const hero = (await page.locator('.hero__main').innerText()).replace(/\s+/g, ' ');
  assert.match(hero, /R\$\s?7\.000,00/);
  assert.match(hero, /Disponível \(contas\) R\$\s?1\.700,00/);
  assert.match(hero, /Investido R\$\s?5\.300,00/);
  assert.equal(await page.locator('.hero__value').evaluate((e) => e.getBoundingClientRect().height < 70), true, 'valor do saldo não deve quebrar em duas linhas');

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
