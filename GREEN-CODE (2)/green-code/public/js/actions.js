// Ações do usuário: falam com o servidor, atualizam o estado e deixam a Chara reagir.
import { api, ApiError } from './lib/api.js';
import * as brain from './lib/chara.js';
import { buildCtx, removeLog, removeProject, setGoal, setLog, setMeta, setProject, state, emit } from './store.js';
import { charaMem, say } from './ui/chara-ui.js';
import { notify } from './ui/dom.js';

const fail = (err) => {
  notify(err instanceof ApiError ? err.message : 'Algo deu errado. Tente de novo.', 'error');
  return false;
};

export async function saveLog(date, payload) {
  try {
    const ctxBefore = buildCtx();
    const prev = state.logs.find((l) => l.date === date) || null;
    const before = {
      totalDays: ctxBefore.stats.totalDays,
      missedRun: date === state.today ? ctxBefore.missed.run : 0,
    };
    const { log } = await api.putLog(date, payload);
    setLog(log);
    notify('Registro salvo');
    say(brain.onLog({ prev, log, before, ctx: buildCtx() }, charaMem()));
    return true;
  } catch (e) {
    return fail(e);
  }
}

export async function deleteLog(date) {
  try {
    await api.deleteLog(date);
    removeLog(date);
    notify('Registro excluído');
    say(brain.onLogDeleted(buildCtx()));
    return true;
  } catch (e) {
    return fail(e);
  }
}

export async function updateGoal(id, patch, from) {
  try {
    const { goal } = await api.putGoal(id, patch);
    setGoal(goal);
    notify('Meta salva');
    if (patch.progress !== undefined && from !== undefined) {
      say(brain.onGoal({ goal, from, to: goal.progress, ctx: buildCtx() }, charaMem()));
    }
    return true;
  } catch (e) {
    return fail(e);
  }
}

export async function saveProject(data, id = null) {
  try {
    const wasDone = id ? state.projects.find((p) => p.id === id)?.status === 'concluido' : false;
    const { project } = id ? await api.updateProject(id, data) : await api.createProject(data);
    setProject(project);
    notify(id ? 'Projeto atualizado' : 'Projeto adicionado');
    const kind = project.status === 'concluido' && !wasDone ? 'done' : id ? null : 'added';
    if (kind) say(brain.onProject({ kind, project, ctx: buildCtx() }, charaMem()));
    return project;
  } catch (e) {
    fail(e);
    return null;
  }
}

export async function deleteProject(id) {
  const project = state.projects.find((p) => p.id === id);
  try {
    await api.deleteProject(id);
    removeProject(id);
    notify('Projeto excluído');
    say(brain.onProject({ kind: 'deleted', project, ctx: buildCtx() }, charaMem()));
    return true;
  } catch (e) {
    return fail(e);
  }
}

const polling = new Set();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A avaliação roda em segundo plano no servidor; aqui só consultamos o resultado de tempos em tempos.
export async function pollEvaluation(id, { react = true } = {}) {
  if (polling.has(id)) return { ok: false, busy: true };
  polling.add(id);
  const deadline = Date.now() + 12 * 60 * 1000;
  try {
    while (Date.now() < deadline) {
      await sleep(2000);
      let project;
      try {
        ({ project } = await api.getProject(id));
      } catch (e) {
        if (e instanceof ApiError && (e.status === 401 || e.status === 404)) return { ok: false, message: e.message };
        continue; // falha de rede passageira: tenta de novo
      }
      setProject(project);
      if (project.eval_status === 'running') continue;
      if (project.eval_status === 'done') {
        if (react) say(brain.onProject({ kind: 'evaluated', project, score: project.evaluation?.nota_geral ?? 0, ctx: buildCtx() }, charaMem()));
        return { ok: true };
      }
      if (react) say(brain.onProject({ kind: 'eval-fail', ctx: buildCtx() }, charaMem()));
      return { ok: false, message: project.eval_error?.message || 'A avaliação falhou. Tente de novo.' };
    }
    return { ok: false, message: 'A avaliação está demorando demais. Atualize a página daqui a pouco.' };
  } finally {
    polling.delete(id);
  }
}

export async function evaluateProject(id) {
  try {
    const { project } = await api.evaluateProject(id);
    setProject(project);
  } catch (e) {
    const noKey = e instanceof ApiError && e.code === 'ai_not_configured';
    say(brain.onProject({ kind: noKey ? 'no-key' : 'eval-fail', ctx: buildCtx() }, charaMem()));
    return { ok: false, message: e instanceof ApiError ? e.message : 'Algo deu errado. Tente de novo.', noKey };
  }
  return pollEvaluation(id);
}

// Ao abrir a página: retoma a espera de avaliações que ainda estavam rodando.
export function resumeEvaluations() {
  for (const p of state.projects) if (p.eval_status === 'running') pollEvaluation(p.id).then(() => emit());
}

export async function saveProfile(profile) {
  try {
    await setMeta('profile', profile);
    emit();
    return true;
  } catch (e) {
    return fail(e);
  }
}
