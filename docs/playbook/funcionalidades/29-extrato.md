---
title: Extrato da conta (auditoria de saldo)
category: Funcionalidades
tags: extrato, auditoria, saldo, estorno, período, csv, razão
summary: Extrato de uma conta com saldo corrido, período em dias ou todo o histórico, conciliação com o saldo atual e CSV — derivado do mesmo razão que calcula o saldo.
files: pages/extrato.html, js/modules/extrato.js, js/services/statement.js, js/core/model/ledger.js, js/components/audit-filters.js, css/extrato.css
page: extrato
---

# Extrato da conta (auditoria de saldo)

Rota `/extrato?conta=<id>`, **fora do menu**: abre pelo botão "Extrato" de cada conta em *Bancos*. Somente leitura; nada é gravado.

## Para que serve

Mostrar **de onde vem o saldo** de uma conta: cada receita recebida, despesa paga, transferência (as duas pontas), recebimento de devedor, aporte/resgate de meta, fatura paga e estorno, com **saldo corrido**.

## Como funciona

- **Uma só regra de saldo.** `ledgerEntries` (`js/core/model/ledger.js`) gera os lançamentos do razão; `accountBalances` (saldo) e `accountStatement` (extrato) derivam dele. O extrato não pode divergir do saldo.
- **Período:** últimos 7/15/30/60/90 dias, outro número de dias ou **todo o período da conta**. O recorte é feito depois da leitura (`statementRange`), então o **saldo anterior** continua correto (abertura + tudo que contou antes).
- **Leitura** (`loadAccountStatementData`, `js/services/statement.js`): por conta, só com igualdade em **um** campo (`accountId`, `fromAccountId`, `toAccountId`) — índices automáticos, **sem índice composto novo**. Teto de `READ_LIMIT` (1.000) por coleção; se atingido, a tela avisa e **não afirma conciliação**. Leitura negada ou com erro **não** exibe extrato parcial.
- **Conciliação:** "abertura + lançamentos que contam = saldo atual". É uma identidade aritmética sobre a mesma lista (prova que a lista exibida explica o saldo); a verificação **independente** que recalcula do cru é a Central de validação (`js/core/integrity.js`).

## Estornos e data de abertura

- Receita, despesa, transferência e fatura estornadas **mudam de status** no servidor (a fatura perde `accountId`); recebimento de devedor e movimento de meta continuam gravados. Por isso o extrato lê `reversals` (por `accountId`, `fromAccountId` e `toAccountId`) e mostra **um par**: o original (data original) e a **compensação** (data do estorno).
- Cada perna segue a regra de `openingDate` por conta própria. **Estornar hoje algo recebido antes da abertura reduz o saldo** (o dinheiro saiu da conta — antes da VF-FEAT-02 esse estorno não alterava o saldo). Com as duas datas dentro (ou fora) do período contado o efeito líquido é zero.
- `reversalAdjustments` lista as contas afetadas; *Bancos* mostra o aviso `#reversal-adjustment-notice`. O servidor (`balanceOf`, `server/finance/core.mjs`) usa o mesmo razão (consulta também `reversals` por `fromAccountId`/`toAccountId`).

## Tela

Cards (saldo anterior, entradas, saídas, saldo no fim do período, saldo atual), tabela com data, tipo, descrição, situação, entrada, saída e saldo, e link "ver" para a página do lançamento. Previstos/cancelados aparecem em cinza (**não contam**; podem ser ocultados); lançamentos anteriores à abertura também aparecem em cinza; lançamentos **sem data** entram no saldo anterior e são listados à parte. **Exportar CSV** (`statementToCsv`: valores com sinal e vírgula decimal).

## Filtros nas listas

Receitas, Despesas e Transferências ganharam **Conta** e **Período (últimos N dias)** (`js/components/audit-filters.js`, `filterMovements`, `loadUntilCovered`). O período carrega mais páginas até cobri-lo (teto de 30 páginas); em Transferências a conta vale para origem **ou** destino. Não têm saldo corrido: use o Extrato.

## Armadilhas

- Mudou uma regra de saldo? Altere **só** `ledgerEntries`; `tests/model/statement.test.mjs` compara com a implementação anterior (oráculo) e com as propriedades do extrato.
- Datas são texto ISO; períodos comparam texto (`AAAA-MM-DD`). Não use `Date` local.
- Novo tipo de lançamento que move a conta? Inclua em `ledgerEntries`, em `describeEntry`/`ENTRY_LABELS` e na ficha.
