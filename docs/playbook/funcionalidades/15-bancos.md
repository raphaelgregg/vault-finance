---
title: Bancos e contas
category: Funcionalidades
tags: contas, bancos, saldo, abertura, arquivar, excluir
summary: Cadastro de contas, saldo derivado (disponível × investido), visão por banco, ajuste do saldo de abertura, arquivamento e exclusão só sem histórico.
files: js/modules/bancos.js, js/services/accounts.js, js/services/balances.js, js/services/bankOverview.js, js/core/bankOverview.js, js/components/bank-overview-view.js, js/core/model/ledger.js, server/finance/ops.mjs
page: bancos
---

# Bancos e contas

Rota `/bancos`. Coleção `users/{uid}/accounts`.

## Campos e tipos

`institution`, `name` (opcional), `type` (`checking`, `salary`, `savings`, `digital`, `investment`, `benefit`, `other`), `initialBalanceCents`, `openingDate` (opcional), `color`, `status` (`active`, `inactive`, `archived`) e `ledgerSeq`. A lista exata aceita pelas Rules está em [Referência gerada](doc:referencia-gerada).

## Saldo

- **Saldo inicial** (de abertura) é sempre visível. O **saldo atual** é derivado (`accountBalances`) e calculado **sob demanda** por botão, para poupar a cota de leituras (`loadBalances`, `js/services/balances.js`).
- Se a leitura dos movimentos foi negada ou truncada, a tela mostra **"saldo indisponível"** em vez de um número errado (fail-closed).

## Disponível × investido

Contas do tipo `investment` (ex.: CDI) entram em **Investido**; as demais, em **Disponível** (`balanceBreakdownCents`, `js/core/aggregates.js`). Os cards de Bancos mostram **Saldo total** (patrimônio = disponível + investido), **Disponível (contas)** e **Investido**. Aporte e resgate continuam sendo **Transferências** entre a conta corrente e a conta de investimento; nada é gravado.

## Visão por banco

Painel "Visão por banco" (seletor **Banco**). Um banco = contas **ativas** com a mesma `institution` (comparação sem acento/caixa/espaços: `institutionKey`; não há campo de vínculo no schema). Sem seleção: tabela com disponível, investido e total de cada banco. Com um banco escolhido (`loadBankOverview` → `bankOverview`, puro): disponível/investido/total, resultado do mês e dos últimos 6 meses, contas (com aportes líquidos e **ganho estimado** em investimentos), últimas movimentações (transferência entre contas do mesmo banco aparece como "entre contas do banco"), próximos vencimentos, cartões pagos pelo banco e metas ligadas às contas dele. Só leitura; carregado **sob demanda** ao escolher o banco (goals, creditCards, invoices, cardPurchases, despesas pendentes, assinaturas ativas e devedores, cada um ≤ `READ_LIMIT`; sem índice novo) e reaproveita saldos e movimentos de `loadBalances`.

- **Ganho estimado** = saldo atual − saldo de abertura − aportes líquidos (transferências recebidas − enviadas). Rendimento embutido via "Ajustar saldo" (que muda a abertura) **não** aparece; é uma estimativa, não um lançamento.

## Extrato

Cada conta tem o botão **Extrato** (`/extrato?conta=<id>`): todas as movimentações que compõem o saldo, para auditar — ver [Extrato da conta](doc:extrato).

## Ações

| Ação | Onde acontece | Observação |
|---|---|---|
| Criar / editar | Firestore direto (`createAccount`, `updateAccount`) | As Rules **impedem** o cliente de mudar `initialBalanceCents`, `openingDate` e `ledgerSeq` depois de criada. |
| **Ajustar saldo** | Servidor: `account.adjustOpening` | Informa o saldo real hoje; o servidor recalcula o **saldo de abertura** (`computeOpeningAdjustment`) sem alterar nenhuma receita, despesa ou transferência. Recusa se a leitura foi truncada e se a abertura ficaria negativa. Pode definir `openingDate`. |
| **Arquivar / reativar** | Servidor: `account.archive`, `account.unarchive` | Conta inativa/arquivada não recebe lançamentos (`ACCOUNT_NOT_ACTIVE`). |
| **Excluir** | Servidor: `account.delete` | **Só sem histórico**: qualquer referência em receitas, despesas, transferências, cartões, metas, recebimentos etc. bloqueia. O cliente também não pode apagar (Rules: só admin). |

`countAccountUsage` e `ACCOUNT_LINK_QUERIES` (`js/services/accounts.js`) montam a mensagem "conta em uso" com as contagens por tipo.

## Armadilhas

- Conta com `openingDate`: só movimentos **a partir** da data entram no saldo.
- Movimentos que apontam para conta inexistente ("órfãos") somem do saldo; `orphanMovements` avisa.
- Toda operação que altera saldo incrementa `ledgerSeq` da conta; não escreva esse campo pelo cliente.
