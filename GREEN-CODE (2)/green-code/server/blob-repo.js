// Repositório de dados sobre o Netlify Blobs (uso na Netlify). Mesma interface do sqlite-repo.js.
//
// Tudo fica num único documento JSON ("state"). Para uma pessoa só, é simples e suficiente.
// Para duas abas/funções não se atropelarem, toda alteração é "ler → mudar → gravar só se ninguém
// mexeu no meio" (escrita condicional por ETag) e, se alguém mexeu, repete.
import { DEFAULT_GOALS, PUBLIC_META_KEYS } from './defaults.js';
import { publicProject, sqlNow, withCode } from './project-shape.js';

const KEY = 'state';
const MAX_TRIES = 8;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function newDoc() {
  const now = sqlNow();
  return {
    v: 1,
    goals: DEFAULT_GOALS.map((g, i) => ({ id: i + 1, ...g, progress: 0, updated_at: now })),
    logs: {},
    projects: [],
    nextProjectId: 1,
    meta: {},
    security: {},
  };
}

export function createBlobRepo(store) {
  async function read() {
    const cur = await store.getWithMetadata(KEY, { type: 'json', consistency: 'strong' });
    return { doc: cur?.data ?? newDoc(), etag: cur?.etag ?? null, exists: Boolean(cur) };
  }

  // fn(doc) altera o documento e devolve o resultado. Se lançar erro, nada é gravado.
  async function mutate(fn) {
    for (let attempt = 0; attempt < MAX_TRIES; attempt++) {
      const { doc, etag, exists } = await read();
      const result = fn(doc);
      const res = exists
        ? await store.setJSON(KEY, doc, { onlyIfMatch: etag })
        : await store.setJSON(KEY, doc, { onlyIfNew: true });
      if (res?.modified) return result;
      await sleep(15 * (attempt + 1) + Math.random() * 25); // alguém gravou antes: tenta de novo
    }
    throw new Error('Não consegui gravar agora (muita gente mexendo ao mesmo tempo). Tente de novo.');
  }

  const findProject = (doc, id) => doc.projects.find((p) => p.id === Number(id));

  return {
    async getState() {
      const { doc } = await read();
      const meta = {};
      for (const k of PUBLIC_META_KEYS) if (doc.meta[k] !== undefined) meta[k] = doc.meta[k];
      return {
        goals: [...doc.goals].sort((a, b) => a.position - b.position || a.id - b.id),
        logs: Object.values(doc.logs).sort((a, b) => (a.date < b.date ? -1 : 1)),
        projects: [...doc.projects].sort((a, b) => (a.created_at === b.created_at ? b.id - a.id : a.created_at < b.created_at ? 1 : -1)).map((p) => publicProject(p)),
        meta,
      };
    },

    async putLog(log) {
      return mutate((doc) => {
        doc.logs[log.date] = { ...log, updated_at: sqlNow() };
        return doc.logs[log.date];
      });
    },
    async deleteLog(date) {
      return mutate((doc) => {
        if (!doc.logs[date]) return false;
        delete doc.logs[date];
        return true;
      });
    },

    async updateGoal(id, patch) {
      return mutate((doc) => {
        const goal = doc.goals.find((g) => g.id === Number(id));
        if (!goal) return null;
        Object.assign(goal, patch, { updated_at: sqlNow() });
        return { ...goal };
      });
    },

    async createProject(data) {
      return mutate((doc) => {
        const now = sqlNow();
        const row = {
          id: doc.nextProjectId++,
          ...data,
          evaluation: null,
          evaluated_at: null,
          eval_model: null,
          eval_status: 'idle',
          eval_error: null,
          eval_started_at: null,
          eval_token: null,
          created_at: now,
          updated_at: now,
        };
        doc.projects.push(row);
        return publicProject(row);
      });
    },
    async getProject(id, { full = false } = {}) {
      const { doc } = await read();
      const row = findProject(doc, id);
      if (!row) return null;
      return full ? withCode(row) : publicProject(row);
    },
    async getProjectForJob(id) {
      const { doc } = await read();
      const row = findProject(doc, id);
      return row ? { ...withCode(row), eval_token: row.eval_token } : null;
    },
    async updateProject(id, patch) {
      return mutate((doc) => {
        const row = findProject(doc, id);
        if (!row) return null;
        Object.assign(row, patch, { updated_at: sqlNow() });
        return publicProject(row);
      });
    },
    async deleteProject(id) {
      return mutate((doc) => {
        const before = doc.projects.length;
        doc.projects = doc.projects.filter((p) => p.id !== Number(id));
        return doc.projects.length < before;
      });
    },

    async beginEvaluation(id, token, startedAt) {
      return mutate((doc) => {
        const row = findProject(doc, id);
        if (row) Object.assign(row, { eval_status: 'running', eval_error: null, eval_started_at: startedAt, eval_token: token });
      });
    },
    async finishEvaluation(id, token, { evaluation, model }) {
      return mutate((doc) => {
        const row = findProject(doc, id);
        if (!row || row.eval_token !== token || row.eval_status !== 'running') return false;
        Object.assign(row, { evaluation, evaluated_at: sqlNow(), eval_model: model, eval_status: 'done', eval_error: null, eval_token: null });
        return true;
      });
    },
    async failEvaluation(id, token, error) {
      return mutate((doc) => {
        const row = findProject(doc, id);
        if (!row || row.eval_token !== token || row.eval_status !== 'running') return false;
        Object.assign(row, { eval_status: 'error', eval_error: error, eval_token: null });
        return true;
      });
    },

    async setMeta(key, value) {
      return mutate((doc) => {
        doc.meta[key] = value;
      });
    },
    async getSecurity() {
      const { doc } = await read();
      return doc.security || {};
    },
    async setSecurity(obj) {
      return mutate((doc) => {
        doc.security = obj;
      });
    },
  };
}
