// Avaliação por IA em segundo plano.
//
// A avaliação demora (30 s a 1 min). Em vez de segurar a conexão, o servidor marca o projeto como
// "rodando", dispara o trabalho e responde na hora; a tela consulta o resultado de tempos em tempos.
// No computador, o trabalho roda no próprio processo. Na Netlify, numa "background function" (até 15 min).
import crypto from 'node:crypto';
import { AiError, evaluateProject } from './ai.js';
import { aiConfigured } from './config.js';
import { HttpError } from './errors.js';
import { publicProject, sqlNow } from './project-shape.js';

export async function startEvaluation(repo, id, dispatch) {
  if (!aiConfigured()) {
    throw new AiError('ai_not_configured', 'A IA ainda não foi configurada. Preencha ANTHROPIC_API_KEY (no arquivo .env, ou nas variáveis de ambiente da Netlify) e reinicie/refaça o deploy.', 503);
  }
  const current = await repo.getProject(id);
  if (!current) throw new HttpError(404, 'Projeto não encontrado.');
  if (current.eval_status === 'running') throw new HttpError(409, 'Esse projeto já está sendo avaliado.');

  const token = crypto.randomUUID();
  await repo.beginEvaluation(id, token, sqlNow());
  try {
    await dispatch({ id: current.id, token });
  } catch (err) {
    console.error('Falha ao disparar a avaliação:', err);
    await repo.failEvaluation(id, token, { message: 'Não consegui iniciar a avaliação. Tente de novo.', code: 'dispatch_failed' });
    throw new HttpError(502, 'Não consegui iniciar a avaliação. Tente de novo.', 'dispatch_failed');
  }
  return repo.getProject(id);
}

// Roda de verdade a avaliação. Devolve false se a tentativa não existe mais (foi cancelada/substituída).
export async function runEvaluationJob(repo, id, token) {
  const project = await repo.getProjectForJob(id);
  if (!project || project.eval_status !== 'running' || project.eval_token !== token) return false;
  try {
    const { evaluation, model } = await evaluateProject(project);
    await repo.finishEvaluation(id, token, { evaluation, model });
  } catch (err) {
    const known = err instanceof AiError;
    if (!known) console.error('Erro inesperado na avaliação:', err);
    await repo.failEvaluation(id, token, {
      message: known ? err.message : 'Erro inesperado ao avaliar. Tente de novo.',
      code: known ? err.code : 'unexpected',
    });
  }
  return true;
}

export { publicProject };
