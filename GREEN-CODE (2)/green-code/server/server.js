// Servidor local: serve o site (pasta public/) e a API (/api/*). Sem dependências externas.
// A lógica da API está em app.js (a mesma usada pelas funções da Netlify).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { aiConfigured, config } from './config.js';
import { openDb } from './db.js';
import { HttpError } from './errors.js';
import { runEvaluationJob } from './jobs.js';
import { createSqliteRepo } from './sqlite-repo.js';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const MAX_BODY = 400_000; // bytes

export const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'content-security-policy': [
    "default-src 'self'",
    "style-src 'self' https://fonts.googleapis.com 'unsafe-inline'",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data:",
    "script-src 'self'",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; '),
};

function sendJson(res, status, data, cookies = []) {
  const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...SECURITY_HEADERS };
  if (cookies.length) headers['set-cookie'] = cookies;
  res.writeHead(status, headers);
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, 'Conteúdo grande demais.'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

// Defesa simples: o servidor local só aceita pedidos cujo "Host" seja o próprio endereço local
// (barra "DNS rebinding"). Se você expôs de propósito (HOST=0.0.0.0), a checagem é desligada.
function hostAllowed(req) {
  const host = String(req.headers.host || '').toLowerCase().replace(/:\d+$/, '');
  if (!['127.0.0.1', '::1', 'localhost'].includes(config.host)) return true;
  return ['localhost', '127.0.0.1', '[::1]'].includes(host);
}

function serveStatic(req, res, pathname) {
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    return sendJson(res, 400, { error: 'Endereço inválido.' });
  }
  if (rel === '/') rel = '/index.html';
  const file = path.normalize(path.join(config.publicDir, rel));
  if (!file.startsWith(config.publicDir + path.sep)) return sendJson(res, 403, { error: 'Acesso negado.' });
  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) return sendJson(res, 404, { error: 'Não encontrado.' });
    res.writeHead(200, {
      'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'cache-control': 'no-cache',
      ...SECURITY_HEADERS,
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  });
}

export function createServer(db, { failDelayMs } = {}) {
  const repo = createSqliteRepo(db);
  const handle = createApp({
    repo,
    failDelayMs,
    // No computador, a avaliação roda no próprio processo, depois de responder ao navegador.
    dispatchEvaluation: async ({ id, token }) => {
      setImmediate(() => runEvaluationJob(repo, id, token).catch((e) => console.error('Avaliação falhou:', e)));
    },
  });

  return http.createServer(async (req, res) => {
    try {
      if (!hostAllowed(req)) return sendJson(res, 403, { error: 'Host não permitido.' });
      const url = new URL(req.url, 'http://localhost');
      const { pathname } = url;

      if (!pathname.startsWith('/api/')) {
        if (!['GET', 'HEAD'].includes(req.method)) return sendJson(res, 405, { error: 'Método não permitido.' });
        return serveStatic(req, res, pathname);
      }

      const rawBody = ['POST', 'PUT', 'PATCH'].includes(req.method) ? await readBody(req) : '';
      const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0];
      const out = await handle({
        method: req.method,
        pathname,
        query: url.searchParams,
        rawBody,
        contentType: req.headers['content-type'],
        cookie: req.headers.cookie,
        secure: proto === 'https',
        origin: `http://${req.headers.host}`,
      });
      sendJson(res, out.status, out.body, out.cookies);
    } catch (err) {
      if (err instanceof HttpError) return sendJson(res, err.status, { error: err.message });
      console.error('Erro inesperado:', err);
      sendJson(res, 500, { error: 'Erro interno no servidor.' });
    }
  });
}

// Só inicia automaticamente quando executado direto (npm start), não ao ser importado pelos testes.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const db = openDb(config.dbFile);
  createServer(db).listen(config.port, config.host, () => {
    console.log('\n  ▶ GREEN CODE rodando em  http://localhost:' + config.port);
    console.log('    Banco de dados:        ' + config.dbFile);
    console.log('    Senha de acesso:       ' + (config.auth.password ? 'ativada' : 'desligada (só você acessa, neste computador)'));
    console.log('    IA (avaliar projetos): ' + (aiConfigured() ? 'configurada (' + config.ai.model + ')' : 'NÃO configurada — preencha ANTHROPIC_API_KEY no .env'));
    console.log('    (Ctrl+C para parar)\n');
  });
}
