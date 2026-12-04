/** Barra superior: título, tema, perfil e logout. */
import { el, refreshIcons } from './dom.js';
import { mountThemeToggle } from './theme.js';
import { signOut } from '../services/auth.js';

export function mountTopbar(root, { title, user, onMenuClick } = {}) {
  const menuButton = el('button', {
    type: 'button',
    class: 'btn btn--icon',
    'aria-label': 'Abrir menu',
    'aria-controls': 'sidebar',
    'aria-expanded': 'false',
  });
  menuButton.innerHTML = '<i data-lucide="menu" aria-hidden="true"></i>';
  menuButton.addEventListener('click', () => onMenuClick?.());

  const heading = el('h1', { class: 'topbar__title', text: title ?? 'Vault Finance' });

  const logout = el('button', { type: 'button', class: 'btn btn--ghost', title: 'Sair', 'aria-label': 'Sair' });
  logout.innerHTML = '<i data-lucide="log-out" aria-hidden="true"></i><span>Sair</span>';
  logout.addEventListener('click', async () => {
    await signOut();
    if (document.body.dataset.leaving) return; // o observador de sessão de app.js já está saindo (evita navegação dupla)
    document.body.dataset.leaving = '1';
    window.location.replace('../index.html');
  });

  const userLabel = el('span', {
    class: 'badge',
    title: user?.email ?? 'Sessão ativa',
    text: user?.displayName || user?.email || 'Conta',
  });

  root.replaceChildren(menuButton, heading, el('div', { class: 'topbar__spacer' }), userLabel);
  mountThemeToggle(root);
  root.append(logout);
  refreshIcons();
  return {
    /** Troca o título da página (navegação sem recarregar, VF-PERF-02). */
    setTitle(text) { heading.textContent = text ?? 'Vault Finance'; },
  };
}
