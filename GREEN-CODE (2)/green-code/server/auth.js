// Login por senha com cookie assinado. Funciona igual no servidor local e nas funções da Netlify.
//
// - A senha vem da variável APP_PASSWORD (nunca vai para o navegador).
// - O cookie é HttpOnly (JavaScript da página não lê) e SameSite=Strict (outros sites não o enviam).
// - A chave que assina o cookie é aleatória, gerada uma vez e guardada no banco: não depende da sua senha,
//   então um cookie roubado não permite descobrir a senha por tentativa e erro.
// - Depois de várias senhas erradas seguidas, o login trava por um tempo (contra adivinhação).
import crypto from 'node:crypto';
import { config } from './config.js';

export const MAX_FAILS = 8;
export const FAIL_WINDOW_MS = 15 * 60 * 1000;
export const LOCK_MS = 15 * 60 * 1000;

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest();

export const safeEqual = (a, b) => crypto.timingSafeEqual(sha256(a), sha256(b));
export const sign = (secret, msg) => crypto.createHmac('sha256', secret).update(msg).digest('hex');
export const newSecret = () => crypto.randomBytes(32).toString('hex');

// 'off' = sem senha (uso local) | 'on' = senha ativa | 'misconfigured' = precisa de senha, mas APP_PASSWORD não foi definida
export function authMode(requireAuth = false) {
  if (config.auth.password) return 'on';
  return requireAuth || config.auth.requireAuth ? 'misconfigured' : 'off';
}

export function createSessionToken(secret, now = Date.now()) {
  const payload = b64u(JSON.stringify({ exp: now + config.auth.sessionDays * 86_400_000, n: crypto.randomBytes(6).toString('hex') }));
  return `${payload}.${sign(secret, payload)}`;
}

export function verifySessionToken(secret, token, now = Date.now()) {
  if (!secret || typeof token !== 'string') return false;
  const [payload, sig, extra] = token.split('.');
  if (!payload || !sig || extra !== undefined) return false;
  const expected = sign(secret, payload);
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return false;
  try {
    const { exp } = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return typeof exp === 'number' && exp > now;
  } catch {
    return false;
  }
}

export function parseCookies(header = '') {
  const out = {};
  for (const part of String(header).split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function sessionCookie(value, { secure, clear = false }) {
  const parts = [
    `${config.auth.cookieName}=${clear ? '' : encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${clear ? 0 : config.auth.sessionDays * 86_400}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

// Controle de tentativas erradas (guardado no banco, então vale para todas as instâncias da função).
export function lockInfo(security, now = Date.now()) {
  if (security.lockedUntil && security.lockedUntil > now) return { locked: true, retryAfter: Math.ceil((security.lockedUntil - now) / 1000) };
  return { locked: false, retryAfter: 0 };
}
export function registerFail(security, now = Date.now()) {
  const fails = (security.fails || []).filter((t) => now - t < FAIL_WINDOW_MS);
  fails.push(now);
  const next = { ...security, fails };
  if (fails.length >= MAX_FAILS) {
    next.lockedUntil = now + LOCK_MS;
    next.fails = [];
  }
  return next;
}
export const clearFails = (security) => ({ ...security, fails: [], lockedUntil: 0 });
