/** Última escolha de conta/categoria nos formulários: conveniência segura (nunca quebra sem armazenamento). */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { rememberChoice, recallChoice } from '../../js/utils/lastChoice.js';

const memory = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v) }; };

describe('lastChoice', () => {
  it('lembra a última escolha e só a devolve se ainda for uma opção válida', () => {
    const s = memory();
    rememberChoice('expense.account', 'acc1', s);
    assert.equal(recallChoice('expense.account', ['acc1', 'acc2'], s), 'acc1');
    assert.equal(recallChoice('expense.account', new Set(['acc2']), s), ''); // conta arquivada/apagada: sem pré-seleção
    assert.equal(recallChoice('outro', ['acc1'], s), '');
  });
  it('valor vazio/não texto é ignorado', () => {
    const s = memory();
    rememberChoice('k', '', s); rememberChoice('k', null, s);
    assert.equal(recallChoice('k', [''], s), '');
  });
  it('sem armazenamento ou com armazenamento que lança: não quebra', () => {
    assert.equal(recallChoice('k', ['a'], null), '');
    rememberChoice('k', 'a', null);
    const bad = { getItem() { throw new Error('bloqueado'); }, setItem() { throw new Error('bloqueado'); } };
    rememberChoice('k', 'a', bad);
    assert.equal(recallChoice('k', ['a'], bad), '');
  });
});
