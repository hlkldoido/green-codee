// Adaptadores da Netlify: transformam Request/Response (Functions v2) no formato simples do app.js.
// Não importa node:sqlite — só o repositório de Blobs é usado aqui.
import { createApp } from './app.js';
import { sign } from './auth.js';
import { runEvaluationJob } from './jobs.js';

const MAX_BODY = 400_000;
const SIG_HEADER = 'x-gc-sig';
const jsonHeaders = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
};

const json = (status, data) => new Response(JSON.stringify(data), { status, headers: jsonHeaders });

export const jobSignature = (secret, id, token) => sign(secret, `job:${id}:${token}`);

// Pede à função em segundo plano (até 15 min) para fazer a avaliação. Ela responde 202 na hora.
export function netlifyDispatch(fetchImpl = fetch) {
  return async ({ id, token, origin, secret }) => {
    const res = await fetchImpl(`${origin}/.netlify/functions/evaluate-background`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [SIG_HEADER]: jobSignature(secret, id, token) },
      body: JSON.stringify({ id, token }),
    });
    if (res.status !== 202) throw new Error(`A função em segundo plano respondeu ${res.status}.`);
  };
}

export function createApiHandler({ getRepo, dispatch = netlifyDispatch(), failDelayMs }) {
  let handle;
  return async (request) => {
    handle ||= createApp({ repo: getRepo(), dispatchEvaluation: dispatch, requireAuth: true, failDelayMs });
    const url = new URL(request.url);
    let rawBody = '';
    if (['POST', 'PUT', 'PATCH'].includes(request.method)) {
      rawBody = await request.text();
      if (rawBody.length > MAX_BODY) return json(413, { error: 'Conteúdo grande demais.' });
    }
    const out = await handle({
      method: request.method,
      pathname: url.pathname,
      query: url.searchParams,
      rawBody,
      contentType: request.headers.get('content-type'),
      cookie: request.headers.get('cookie') || '',
      secure: url.protocol === 'https:',
      origin: url.origin,
    });
    const headers = new Headers(jsonHeaders);
    for (const c of out.cookies) headers.append('set-cookie', c);
    return new Response(JSON.stringify(out.body), { status: out.status, headers });
  };
}

// Função em segundo plano: só aceita chamadas assinadas pela própria API.
export function createJobHandler({ getRepo }) {
  return async (request) => {
    try {
      const repo = getRepo();
      const { id, token } = await request.json();
      const sig = request.headers.get(SIG_HEADER) || '';
      const { secret } = await repo.getSecurity();
      const expected = secret && id != null && token ? jobSignature(secret, id, token) : null;
      if (!expected || sig.length !== expected.length || sig !== expected) return new Response('forbidden', { status: 403 });
      await runEvaluationJob(repo, id, token);
      return new Response(null, { status: 202 });
    } catch (e) {
      console.error('Job de avaliação falhou:', e);
      return new Response('error', { status: 500 });
    }
  };
}
