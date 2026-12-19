// Núcleo da API, independente de onde roda: no seu computador (server.js) ou na Netlify (netlify-handlers.js).
// Recebe um pedido simples { method, pathname, query, rawBody, contentType, cookie, secure, origin }
// e devolve { status, body, cookies }.
import { AiError } from './ai.js';
import * as A from './auth.js';
import { aiConfigured, config } from './config.js';
import { HttpError } from './errors.js';
import { startEvaluation } from './jobs.js';
import { META_KEYS, ValidationError, isRealDate, parseGoalInput, parseLogInput, parseMetaValue, parseProjectInput } from './validate.js';

const MAX_BODY = 400_000; // caracteres
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const AUTH_MISSING = 'Este site exige senha, mas a variável APP_PASSWORD ainda não foi definida. Defina-a nas configurações do servidor e refaça o deploy.';

export function createApp({ repo, dispatchEvaluation, requireAuth = false, failDelayMs = 700, now = () => Date.now() }) {
  let secretCache = null;

  // Chave que assina os cookies: aleatória, criada uma vez e guardada no banco.
  async function getSecret({ create = false } = {}) {
    if (secretCache) return secretCache;
    let sec = await repo.getSecurity();
    if (!sec.secret && create) {
      await repo.setSecurity({ ...sec, secret: A.newSecret() });
      sec = await repo.getSecurity();
    }
    secretCache = sec.secret || null;
    return secretCache;
  }

  async function isAuthenticated(req) {
    const mode = A.authMode(requireAuth);
    if (mode === 'off') return true;
    if (mode === 'misconfigured') return false;
    const token = A.parseCookies(req.cookie)[config.auth.cookieName];
    return A.verifySessionToken(await getSecret(), token, now());
  }

  const routes = [
    // ── públicas ──
    ['GET', '/api/health', { public: true }, async () => ({ ok: true })],

    ['GET', '/api/session', { public: true }, async ({ req }) => {
      const mode = A.authMode(requireAuth);
      return {
        authRequired: mode !== 'off',
        authConfigured: mode !== 'misconfigured',
        authenticated: await isAuthenticated(req),
      };
    }],

    ['POST', '/api/login', { public: true }, async ({ body, req, setCookie }) => {
      const mode = A.authMode(requireAuth);
      if (mode === 'off') return { ok: true };
      if (mode === 'misconfigured') throw new HttpError(503, AUTH_MISSING, 'auth_not_configured');

      let security = await repo.getSecurity();
      const t = now();
      const lock = A.lockInfo(security, t);
      if (lock.locked) {
        throw new HttpError(429, `Muitas tentativas erradas. Por segurança, o login está travado. Tente de novo em ${Math.ceil(lock.retryAfter / 60)} min.`, 'locked');
      }
      const password = typeof body?.password === 'string' ? body.password : '';
      if (!password || !A.safeEqual(password, config.auth.password)) {
        await repo.setSecurity(A.registerFail(security, t));
        if (failDelayMs) await sleep(failDelayMs);
        throw new HttpError(401, 'Senha incorreta.', 'bad_password');
      }
      const secret = await getSecret({ create: true });
      security = A.clearFails(await repo.getSecurity());
      await repo.setSecurity(security);
      setCookie(A.sessionCookie(A.createSessionToken(secret, t), { secure: req.secure }));
      return { ok: true };
    }],

    ['POST', '/api/logout', { public: true }, async ({ req, setCookie }) => {
      setCookie(A.sessionCookie('', { secure: req.secure, clear: true }));
      return { ok: true };
    }],

    // ── protegidas ──
    ['GET', '/api/state', {}, async () => ({ ...(await repo.getState()), aiConfigured: aiConfigured() })],

    ['PUT', '/api/goals/:id', {}, async ({ params, body }) => {
      const goal = await repo.updateGoal(params.id, parseGoalInput(body));
      if (!goal) throw new HttpError(404, 'Meta não encontrada.');
      return { goal };
    }],

    ['PUT', '/api/logs/:date', {}, async ({ params, body }) => ({ log: await repo.putLog(parseLogInput(params.date, body)) })],

    ['DELETE', '/api/logs/:date', {}, async ({ params }) => {
      if (!isRealDate(params.date)) throw new ValidationError('Data inválida.');
      if (!(await repo.deleteLog(params.date))) throw new HttpError(404, 'Não havia registro nesse dia.');
      return { ok: true };
    }],

    ['POST', '/api/projects', {}, async ({ body }) => {
      const data = { name: '', description: '', language: '', github_url: '', code: '', status: 'em_andamento', ...parseProjectInput(body) };
      return { project: await repo.createProject(data) };
    }],

    ['GET', '/api/projects/:id', {}, async ({ params, query }) => {
      const project = await repo.getProject(params.id, { full: query.get('full') === '1' });
      if (!project) throw new HttpError(404, 'Projeto não encontrado.');
      return { project };
    }],

    ['PUT', '/api/projects/:id', {}, async ({ params, body }) => {
      const patch = parseProjectInput(body, { partial: true });
      if (!Object.keys(patch).length) throw new ValidationError('Nada para atualizar.');
      const project = await repo.updateProject(params.id, patch);
      if (!project) throw new HttpError(404, 'Projeto não encontrado.');
      return { project };
    }],

    ['DELETE', '/api/projects/:id', {}, async ({ params }) => {
      if (!(await repo.deleteProject(params.id))) throw new HttpError(404, 'Projeto não encontrado.');
      return { ok: true };
    }],

    // Responde na hora com o projeto "rodando"; o resultado chega depois (a tela consulta GET /api/projects/:id).
    ['POST', '/api/projects/:id/evaluate', {}, async ({ params, req }) => {
      const secret = await getSecret({ create: true });
      const project = await startEvaluation(repo, params.id, (job) => dispatchEvaluation({ ...job, origin: req.origin, secret }));
      return { project };
    }],

    ['PUT', '/api/meta/:key', {}, async ({ params, body }) => {
      if (!META_KEYS.includes(params.key)) throw new HttpError(404, 'Chave desconhecida.');
      await repo.setMeta(params.key, parseMetaValue(body));
      return { ok: true };
    }],
  ];

  const compiled = routes.map(([method, pattern, opts, handler]) => {
    const names = [];
    const re = new RegExp('^' + pattern.replace(/:([a-z]+)/g, (_, n) => (names.push(n), '([^/]+)')) + '$');
    return { method, re, names, opts, handler };
  });

  function match(method, pathname) {
    let pathMatched = false;
    for (const r of compiled) {
      const m = r.re.exec(pathname);
      if (!m) continue;
      pathMatched = true;
      if (r.method !== method) continue;
      const params = {};
      r.names.forEach((n, i) => (params[n] = decodeURIComponent(m[i + 1])));
      return { route: r, params };
    }
    return { notFound: !pathMatched, methodNotAllowed: pathMatched };
  }

  const reply = (status, body, cookies = []) => ({ status, body, cookies });

  return async function handle(req) {
    try {
      const found = match(req.method, req.pathname);
      if (found.notFound) return reply(404, { error: 'Rota não encontrada.' });
      if (found.methodNotAllowed) return reply(405, { error: 'Método não permitido.' });
      const { route, params } = found;

      if (!route.opts.public) {
        if (A.authMode(requireAuth) === 'misconfigured') throw new HttpError(503, AUTH_MISSING, 'auth_not_configured');
        if (!(await isAuthenticated(req))) throw new HttpError(401, 'Faça login para continuar.', 'unauthorized');
      }

      let body = {};
      if (['POST', 'PUT', 'PATCH'].includes(req.method)) {
        // Exigir JSON impede que outros sites enviem formulários para o seu servidor.
        if (!String(req.contentType || '').startsWith('application/json')) throw new HttpError(415, 'Use Content-Type: application/json.');
        const raw = req.rawBody || '';
        if (raw.length > MAX_BODY) throw new HttpError(413, 'Conteúdo grande demais.');
        if (raw) {
          try {
            body = JSON.parse(raw);
          } catch {
            throw new HttpError(400, 'JSON inválido.');
          }
        }
      }

      const cookies = [];
      const out = await route.handler({
        params,
        body,
        query: req.query || new URLSearchParams(),
        req,
        setCookie: (c) => cookies.push(c),
      });
      return reply(200, out, cookies);
    } catch (err) {
      if (err instanceof AiError) return reply(err.status, { error: err.message, code: err.code });
      if (err instanceof HttpError) return reply(err.status, err.code ? { error: err.message, code: err.code } : { error: err.message });
      if (err instanceof ValidationError) return reply(err.status, { error: err.message });
      console.error('Erro inesperado:', err);
      return reply(500, { error: 'Erro interno no servidor.' });
    }
  };
}
