// Testes do modo Netlify: login por senha, banco de Blobs (falso, em memória), funções e avaliação em segundo plano.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../server/app.js';
import { createBlobRepo } from '../server/blob-repo.js';
import { createSqliteRepo } from '../server/sqlite-repo.js';
import { openDb } from '../server/db.js';
import { config } from '../server/config.js';
import { createApiHandler, createJobHandler } from '../server/netlify-handlers.js';

const PASSWORD = 'senha-bem-longa-123';
const KEY = 'sk-ant-NETLIFY-SEGREDO';

// Armazenamento falso com a mesma semântica de etag do Netlify Blobs.
function fakeStore() {
  const data = new Map();
  let n = 0;
  return {
    data,
    async getWithMetadata(key) {
      const e = data.get(key);
      return e ? { data: structuredClone(e.value), etag: e.etag, metadata: {} } : null;
    },
    async setJSON(key, value, opts = {}) {
      const e = data.get(key);
      if (opts.onlyIfNew && e) return { modified: false };
      if (opts.onlyIfMatch && (!e || e.etag !== opts.onlyIfMatch)) return { modified: false };
      await new Promise((r) => setTimeout(r, Math.random() * 3)); // dá chance de corrida
      const cur = data.get(key);
      if ((opts.onlyIfMatch && cur?.etag !== opts.onlyIfMatch) || (opts.onlyIfNew && cur)) return { modified: false };
      const etag = 'e' + ++n;
      data.set(key, { value: structuredClone(value), etag });
      return { modified: true, etag };
    },
  };
}

const mkReq = (method, path, { body, cookie, host = 'site.netlify.app' } = {}) =>
  new Request(`https://${host}${path}`, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

function setup() {
  config.auth.password = PASSWORD;
  config.ai.apiKey = KEY;
  const store = fakeStore();
  const getRepo = () => createBlobRepo(store);
  const jobs = [];
  const job = createJobHandler({ getRepo });
  const dispatch = async ({ id, token, secret, origin }) => {
    const { jobSignature } = await import('../server/netlify-handlers.js');
    jobs.push(
      job(new Request(origin + '/.netlify/functions/evaluate-background', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-gc-sig': jobSignature(secret, id, token) },
        body: JSON.stringify({ id, token }),
      })),
    );
  };
  const api = createApiHandler({ getRepo, dispatch, failDelayMs: 0 });
  return { store, api, jobs, job };
}
const cookieOf = (res) => (res.headers.getSetCookie?.()[0] || '').split(';')[0];
async function login(api) {
  const res = await api(mkReq('POST', '/api/login', { body: { password: PASSWORD } }));
  assert.equal(res.status, 200);
  const sc = res.headers.getSetCookie()[0];
  assert.match(sc, /HttpOnly/i);
  assert.match(sc, /SameSite=Strict/i);
  assert.match(sc, /Secure/i);
  return cookieOf(res);
}

test('senha: sem login tudo é 401; só health e session são públicos', async () => {
  const { api } = setup();
  for (const [m, p, b] of [['GET', '/api/state'], ['PUT', '/api/logs/2026-01-01', { studied: false }], ['POST', '/api/projects', { name: 'x' }], ['PUT', '/api/meta/profile', { value: {} }]]) {
    const r = await api(mkReq(m, p, { body: b }));
    assert.equal(r.status, 401, m + p);
    assert.equal((await r.json()).code, 'unauthorized');
  }
  assert.deepEqual(await (await api(mkReq('GET', '/api/health'))).json(), { ok: true });
  const s = await (await api(mkReq('GET', '/api/session'))).json();
  assert.deepEqual([s.authRequired, s.authenticated, s.authConfigured], [true, false, true]);
});

test('senha: errada = 401, certa = cookie seguro; cookie falso ou adulterado não vale; logout limpa', async () => {
  const { api } = setup();
  assert.equal((await api(mkReq('POST', '/api/login', { body: { password: 'errada' } }))).status, 401);
  assert.equal((await api(mkReq('POST', '/api/login', { body: {} }))).status, 401);
  const cookie = await login(api);
  assert.equal((await api(mkReq('GET', '/api/state', { cookie }))).status, 200);
  assert.equal((await (await api(mkReq('GET', '/api/session', { cookie }))).json()).authenticated, true);
  assert.equal((await api(mkReq('GET', '/api/state', { cookie: cookie.slice(0, -3) + 'aaa' }))).status, 401);
  assert.equal((await api(mkReq('GET', '/api/state', { cookie: 'gc_session=abc.def' }))).status, 401);
  const out = await api(mkReq('POST', '/api/logout', { body: {}, cookie }));
  assert.match(out.headers.getSetCookie()[0], /Max-Age=0/i);
});

test('senha: trava depois de muitas tentativas erradas (mesmo com a senha certa)', async () => {
  const { api } = setup();
  let last;
  for (let i = 0; i < 8; i++) last = await api(mkReq('POST', '/api/login', { body: { password: 'x' + i } }));
  assert.equal(last.status, 401);
  const locked = await api(mkReq('POST', '/api/login', { body: { password: PASSWORD } }));
  assert.equal(locked.status, 429);
  assert.equal((await locked.json()).code, 'locked');
});

test('senha: sem APP_PASSWORD na Netlify o site FECHA (503), nunca fica aberto', async () => {
  const { api } = setup();
  config.auth.password = '';
  const r = await api(mkReq('GET', '/api/state'));
  assert.equal(r.status, 503);
  assert.equal((await r.json()).code, 'auth_not_configured');
  assert.equal((await api(mkReq('POST', '/api/login', { body: { password: '' } }))).status, 503);
  const s = await (await api(mkReq('GET', '/api/session'))).json();
  assert.equal(s.authConfigured, false);
  config.auth.password = PASSWORD;
});

test('senha: a sessão não depende da senha (trocar a senha não deixa o cookie antigo "adivinhável")', async () => {
  const { api, store } = setup();
  const cookie = await login(api);
  const raw = JSON.stringify([...store.data.values()]);
  assert.ok(!raw.includes(PASSWORD)); // a senha nunca é gravada no banco
  assert.ok(!cookie.includes(PASSWORD));
});

test('Blobs: fluxo completo (metas, registros, projetos, perfil) persiste no documento', async () => {
  const { api, store } = setup();
  const cookie = await login(api);
  const j = async (m, p, b) => { const r = await api(mkReq(m, p, { body: b, cookie })); return { status: r.status, body: await r.json() }; };
  let st = (await j('GET', '/api/state')).body;
  assert.deepEqual(st.goals.map((g) => g.key), ['javascript', 'python', 'html', 'css']);
  assert.equal((await j('PUT', `/api/goals/${st.goals[1].id}`, { progress: 40 })).body.goal.progress, 40);
  assert.equal((await j('PUT', '/api/logs/2026-03-02', { studied: true, language: 'python', minutes: 50, notes: 'a' })).status, 200);
  assert.equal((await j('PUT', '/api/logs/2026-03-02', { studied: true, language: 'css', minutes: 20, notes: '' })).body.log.language, 'css');
  assert.equal((await j('PUT', '/api/meta/profile', { value: { name: 'Gabriel', gender: 'm' } })).status, 200);
  const p = (await j('POST', '/api/projects', { name: 'Site', code: 'x', description: 'd' })).body.project;
  assert.equal((await j('PUT', `/api/projects/${p.id}`, { status: 'concluido' })).body.project.status, 'concluido');
  st = (await j('GET', '/api/state')).body;
  assert.equal(st.goals[1].progress, 40);
  assert.equal(st.logs.length, 1);
  assert.equal(st.projects[0].code, undefined);
  assert.equal(st.meta.profile.name, 'Gabriel');
  assert.equal((await j('GET', `/api/projects/${p.id}?full=1`)).body.project.code, 'x');
  assert.equal((await j('DELETE', '/api/logs/2026-03-02')).status, 200);
  assert.equal((await j('DELETE', '/api/logs/2026-03-02')).status, 404);
  assert.equal((await j('DELETE', `/api/projects/${p.id}`)).status, 200);
  // meta _security (segredo) nunca sai pela API
  assert.ok(!JSON.stringify((await j('GET', '/api/state')).body).includes('secret'));
  assert.ok(store.data.size === 1);
});

test('Blobs: escritas simultâneas não se perdem (escrita condicional com nova tentativa)', async () => {
  const store = fakeStore();
  const repo = createBlobRepo(store);
  await repo.getState();
  await Promise.all(Array.from({ length: 12 }, (_, i) => repo.putLog({ date: `2026-04-${String(i + 1).padStart(2, '0')}`, studied: 1, language: 'python', minutes: 10, notes: '' })));
  assert.equal((await repo.getState()).logs.length, 12);
  const ids = await Promise.all(Array.from({ length: 5 }, (_, i) => repo.createProject({ name: 'p' + i, description: '', language: '', github_url: '', code: '', status: 'ideia' })));
  assert.equal(new Set(ids.map((p) => p.id)).size, 5); // ids não repetem
});

// IA falsa
async function withMockAi(reply, fn) {
  const srv = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => { const r = reply(); res.writeHead(r.status, { 'content-type': 'application/json' }); res.end(JSON.stringify(r.json)); });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const old = config.ai.baseUrl;
  config.ai.baseUrl = `http://127.0.0.1:${srv.address().port}`;
  try { return await fn(); } finally { config.ai.baseUrl = old; srv.close(); }
}
const GOOD = { resumo: 'ok', nota_geral: 8, criterios: {}, pontos_positivos: ['a'], pontos_negativos: [], erros_encontrados: [], sugestoes: [], proximo_passo: 'x' };

test('avaliação na Netlify: POST responde "rodando", a função em segundo plano termina e o GET mostra o resultado', async () => {
  const { api, jobs } = setup();
  const cookie = await login(api);
  const p = (await (await api(mkReq('POST', '/api/projects', { body: { name: 'Alvo', code: 'print(1)' }, cookie }))).json()).project;
  await withMockAi(() => ({ status: 200, json: { model: 'm', content: [{ type: 'text', text: JSON.stringify(GOOD) }] } }), async () => {
    const start = await api(mkReq('POST', `/api/projects/${p.id}/evaluate`, { body: {}, cookie }));
    const sb = await start.json();
    assert.equal(sb.project.eval_status, 'running');
    const again = await api(mkReq('POST', `/api/projects/${p.id}/evaluate`, { body: {}, cookie }));
    assert.equal(again.status, 409); // não dispara duas vezes
    const res = await jobs[0];
    assert.equal(res.status, 202);
    const done = (await (await api(mkReq('GET', `/api/projects/${p.id}`, { cookie }))).json()).project;
    assert.equal(done.eval_status, 'done');
    assert.equal(done.evaluation.nota_geral, 8);
    assert.ok(!JSON.stringify(done).includes(KEY));
  });
});

test('avaliação: erro da IA vira status "error" com mensagem; e a função recusa chamadas sem assinatura válida', async () => {
  const { api, jobs, job } = setup();
  const cookie = await login(api);
  const p = (await (await api(mkReq('POST', '/api/projects', { body: { name: 'Erro', code: 'x' }, cookie }))).json()).project;
  await withMockAi(() => ({ status: 401, json: { error: { message: 'bad' } } }), async () => {
    await api(mkReq('POST', `/api/projects/${p.id}/evaluate`, { body: {}, cookie }));
    await jobs[0];
    const got = (await (await api(mkReq('GET', `/api/projects/${p.id}`, { cookie }))).json()).project;
    assert.equal(got.eval_status, 'error');
    assert.equal(got.eval_error.code, 'ai_auth');
  });
  const forged = await job(new Request('https://site.netlify.app/.netlify/functions/evaluate-background', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-gc-sig': 'f'.repeat(64) }, body: JSON.stringify({ id: p.id, token: 'x' }),
  }));
  assert.equal(forged.status, 403);
  const none = await job(new Request('https://site.netlify.app/x', { method: 'POST', body: JSON.stringify({ id: 1, token: 'x' }) }));
  assert.equal(none.status, 403);
});

test('avaliação: sem ANTHROPIC_API_KEY na Netlify devolve 503 claro', async () => {
  const { api } = setup();
  config.ai.apiKey = '';
  const cookie = await login(api);
  const p = (await (await api(mkReq('POST', '/api/projects', { body: { name: 'x', code: 'y' }, cookie }))).json()).project;
  const r = await api(mkReq('POST', `/api/projects/${p.id}/evaluate`, { body: {}, cookie }));
  assert.equal(r.status, 503);
  assert.equal((await r.json()).code, 'ai_not_configured');
});

test('avaliação "presa" há mais de 10 min é mostrada como erro (a função caiu no meio)', async () => {
  const repo = createSqliteRepo(openDb(':memory:'));
  const p = await repo.createProject({ name: 'preso', description: '', language: '', github_url: '', code: 'x', status: 'ideia' });
  await repo.beginEvaluation(p.id, 'tok', '2020-01-01 00:00:00');
  const got = await repo.getProject(p.id);
  assert.equal(got.eval_status, 'error');
  assert.equal(got.eval_error.code, 'ai_timeout');
});

test('o handler só aceita JSON e limita o tamanho do corpo', async () => {
  const { api } = setup();
  const cookie = await login(api);
  const r1 = await api(new Request('https://site.netlify.app/api/logs/2026-01-01', { method: 'PUT', headers: { 'content-type': 'text/plain', cookie }, body: '{}' }));
  assert.equal(r1.status, 415);
  const r2 = await api(mkReq('POST', '/api/projects', { body: { name: 'x', code: 'a'.repeat(500_000) }, cookie }));
  assert.equal(r2.status, 413);
  assert.equal((await api(mkReq('GET', '/api/nao-existe', { cookie }))).status, 404);
});
