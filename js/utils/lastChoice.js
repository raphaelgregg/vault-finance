/**
 * Última escolha do usuário em um campo (ex.: a conta usada no último lançamento) — conveniência por navegador, NUNCA estado
 * financeiro: sem o valor (armazenamento bloqueado/limpo) o formulário só abre sem pré-seleção. Puro quanto a DOM e rede;
 * o armazenamento é injetável (padrão: localStorage) e toda leitura/gravação é protegida contra exceções.
 */
const PREFIX = 'vault:last:';

const defaultStorage = () => { try { return globalThis.localStorage ?? null; } catch { return null; } };

/** Guarda `value` (string não vazia) sob `key`; ignora silenciosamente se o armazenamento não está disponível. */
export function rememberChoice(key, value, storage = defaultStorage()) {
  if (!storage || typeof value !== 'string' || !value) return;
  try { storage.setItem(PREFIX + key, value); } catch { /* sem armazenamento: sem pré-seleção, nada mais */ }
}

/** Última escolha de `key`, só se ainda for uma opção válida (`validIds`: Array/Set de ids atuais); senão ''. */
export function recallChoice(key, validIds, storage = defaultStorage()) {
  if (!storage) return '';
  try {
    const value = storage.getItem(PREFIX + key) ?? '';
    const ids = validIds instanceof Set ? validIds : new Set(validIds ?? []);
    return value && ids.has(value) ? value : '';
  } catch { return ''; }
}
