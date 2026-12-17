---
title: Despesas
category: Funcionalidades
tags: despesas, pagamento, estorno, saldo, parcelas, vencimento
summary: Cadastro de despesas pendentes e pagas, pagamento com checagem de saldo e estorno pelo servidor.
files: js/modules/despesas.js, js/services/expenses.js, server/finance/ops.mjs, js/components/reversal-modal.js
page: despesas
---

# Despesas

Rota `/despesas`. Coleção `users/{uid}/expenses`.

## Modelo

`description`, `categoryId`, `amountCents`, `accountId`, `purchaseDate`, `dueDate`, `paidDate`, `status` (`pending`, `paid`, `cancelled`), `recurrence`, `notes`, `installmentGroupId` (texto opcional para identificar parcelamentos manuais) e `operationId`. `recurrence` é informativo, como em [Receitas](doc:receitas).

## Ciclo de vida

Igual ao de receitas, com o sinal invertido:

| Passo | Quem faz | Detalhe |
|---|---|---|
| Criar | **Servidor** (`expense.create`) | Categoria `expense`/`both`; conta ativa. Se já nasce `paid`, **checa saldo suficiente** e debita atomicamente. |
| Editar / cancelar / excluir | Cliente | **Só despesa não paga.** Paga é imutável. |
| **Pagar** | **Servidor** (`expense.pay`) | Só de `pending`; recusa com `INSUFFICIENT_BALANCE` se o saldo da conta não cobre. |
| **Estornar** | **Servidor** (`reversal.create`, kind `expense`) | Lançamento compensatório com motivo. |

As compras no cartão **não são despesas**: a conta só é debitada quando a **fatura** é paga (`invoice.pay`), sem dupla contagem. Ver [Cartões](doc:cartoes).

## Resumo do mês (VF-UX-01)

Painel `#month-summary` acima dos filtros, para o **mês selecionado** (sem filtro, o mês atual): **Previsto no mês** (= pago + a pagar), **Pago** e **A pagar** (com o valor em atraso). Cancelados ficam fora dos totais. Os totais vêm de `listExpensesOfMonth` (`js/services/expenses.js`), que lê **todo o mês** por intervalo de data (teto 1000; avisa se truncar) e **não depende da página carregada**. Ao escolher um mês no filtro, a tabela também passa a usar esses itens completos. O seletor de mês oferece os meses carregados, o atual e os 6 seguintes. Respeita o filtro de categoria; o de status não (o resumo já separa por status). Componente: `js/components/month-summary.js`.

**Navegação de mês (VF-FEAT-05):** o filtro "Mês" lista também os últimos 12 meses (mesmo sem lançamentos carregados) e os próximos 6, e as setas ‹ › (`#filter-month-prev`/`#filter-month-next`) movem o filtro um mês de cada vez (`shiftMonth`/`stepMonthSelect` em `js/components/month-summary.js`).

## Tela

Mesmo padrão de Receitas (inclui os filtros de **conta** e **período em dias** — ver [Extrato](doc:extrato)): filtros, ordenação, paginação por cursor. `listExpenses` ordena por `dueDate` crescente (vencimentos mais próximos primeiro). O orçamento mensal por categoria (ver [Orçamentos](doc:orcamentos)) soma despesas **não canceladas** pelo mês de **vencimento**.

## Armadilhas

- Pagar com conta sem saldo falha de propósito; a mensagem traz valores reais (`details` em centavos).
- Despesa estornada volta a um estado que permite novo ciclo; o servidor controla pelos estornos em `reversals`.

## Aviso ao agendar (VF-FEAT-05)

Ao salvar uma despesa **pendente**, se o saldo atual da conta não cobre o valor, a tela avisa (não bloqueia): a despesa fica pendente e só poderá ser paga quando houver saldo. A trava real continua no servidor (`INSUFFICIENT_BALANCE` em `expense.create`/`expense.pay`).

## Facilidades de preenchimento (VF-UX-11)

Novo lançamento já vem com a **última conta e categoria usadas** (por navegador, `js/utils/lastChoice.js`; vazio se a conta/categoria não existir mais ou o armazenamento estiver bloqueado). O campo **Data de pagamento** só aparece quando o status é "Paga" (`toggleSettledDate` em `form-kit.js`).
