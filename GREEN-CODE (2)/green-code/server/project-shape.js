// Como um projeto é enviado ao navegador (igual para o banco local e o da Netlify).
// O código-fonte NÃO vai junto na lista: ele pode ser grande e só é pedido quando você edita o projeto.
export const sqlNow = () => new Date().toISOString().slice(0, 19).replace('T', ' ');

const STALE_MS = 10 * 60 * 1000; // uma avaliação "rodando" há mais que isso é considerada perdida

const parse = (v) => {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v !== 'string') return v;
  try {
    return JSON.parse(v);
  } catch {
    return null;
  }
};

export function publicProject(row, now = Date.now()) {
  const evaluation = parse(row.evaluation);
  let status = row.eval_status || 'idle';
  let error = parse(row.eval_error);
  if (status === 'running') {
    const started = Date.parse(String(row.eval_started_at || '').replace(' ', 'T') + 'Z');
    if (!started || now - started > STALE_MS) {
      status = 'error';
      error = { message: 'A avaliação demorou demais e foi cancelada. Tente de novo.', code: 'ai_timeout' };
    }
  }
  if (status === 'idle' && evaluation) status = 'done';
  const code = row.code || '';
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    language: row.language,
    github_url: row.github_url,
    status: row.status,
    has_code: code.length > 0,
    code_chars: code.length,
    evaluation,
    evaluated_at: row.evaluated_at || null,
    eval_model: row.eval_model || null,
    eval_status: status,
    eval_error: status === 'error' ? error : null,
    eval_started_at: row.eval_started_at || null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export const withCode = (row, now) => ({ ...publicProject(row, now), code: row.code || '' });
