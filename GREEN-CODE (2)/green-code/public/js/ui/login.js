// Tela de senha. Aparece só quando o servidor exige login (na Netlify, sempre).
import { api, ApiError } from '../lib/api.js';
import { avatarSvg } from './avatar.js';
import { html, mount, raw } from './dom.js';

let overlay = null;

// Mostra a tela e só resolve quando o login der certo.
export function showLogin({ authConfigured = true } = {}) {
  if (overlay) return overlay.promise;
  const el = document.createElement('div');
  el.className = 'login-screen';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-labelledby', 'login-title');
  document.body.append(el);
  document.body.classList.add('is-locked');

  let resolve;
  const promise = new Promise((r) => (resolve = r));
  overlay = { el, promise };

  const draw = (msg = '', busy = false) => {
    mount(el, html`
      <form class="login-card" id="login-form" autocomplete="on">
        <div class="login-chara">${raw(avatarSvg('smug', 96))}</div>
        <h1 id="login-title">GREEN CODE</h1>
        ${authConfigured
          ? html`<p>Hmpf. Este painel é privado. Qual é a senha?</p>
            <label for="login-pw">Senha</label>
            <input id="login-pw" name="password" type="password" autocomplete="current-password" required autofocus ${busy ? 'disabled' : ''}>
            <p class="login-error" role="alert" ${msg ? '' : 'hidden'}>${msg}</p>
            <button class="btn btn-lime" type="submit" ${busy ? 'disabled' : ''}>${busy ? 'Entrando...' : 'ENTRAR'}</button>`
          : html`<p class="login-error" role="alert">Este site exige senha, mas a variável <code>APP_PASSWORD</code> ainda não foi definida no servidor. Defina-a nas configurações da Netlify e refaça o deploy.</p>`}
      </form>`);
    el.querySelector('#login-pw')?.focus();
  };

  el.addEventListener('submit', async (e) => {
    e.preventDefault();
    const password = new FormData(e.target).get('password');
    draw('', true);
    try {
      await api.login(password);
      el.remove();
      document.body.classList.remove('is-locked');
      overlay = null;
      resolve();
    } catch (err) {
      draw(err instanceof ApiError ? err.message : 'Não consegui entrar. Tente de novo.');
    }
  });

  draw();
  return promise;
}
