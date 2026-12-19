// Repositório de dados sobre SQLite (uso local). Mesma interface do blob-repo.js (Netlify).
import { PUBLIC_META_KEYS } from './defaults.js';
import { publicProject, withCode } from './project-shape.js';

const SECURITY_KEY = '_security';
const parseJson = (s, fallback = null) => {
  try {
    return JSON.parse(s);
  } catch {
    return fallback;
  }
};

export function createSqliteRepo(db) {
  const q = {
    goals: db.prepare('SELECT id, key, name, icon, progress, position, updated_at FROM goals ORDER BY position, id'),
    goal: db.prepare('SELECT id, key, name, icon, progress, position, updated_at FROM goals WHERE id = ?'),
    logs: db.prepare('SELECT date, studied, language, minutes, notes, updated_at FROM logs ORDER BY date'),
    upsertLog: db.prepare(`
      INSERT INTO logs (date, studied, language, minutes, notes, updated_at)
      VALUES (:date, :studied, :language, :minutes, :notes, datetime('now'))
      ON CONFLICT(date) DO UPDATE SET studied = excluded.studied, language = excluded.language,
        minutes = excluded.minutes, notes = excluded.notes, updated_at = datetime('now')`),
    getLog: db.prepare('SELECT date, studied, language, minutes, notes, updated_at FROM logs WHERE date = ?'),
    delLog: db.prepare('DELETE FROM logs WHERE date = ?'),
    projects: db.prepare('SELECT * FROM projects ORDER BY created_at DESC, id DESC'),
    project: db.prepare('SELECT * FROM projects WHERE id = ?'),
    insProject: db.prepare(`INSERT INTO projects (name, description, language, github_url, code, status)
      VALUES (:name, :description, :language, :github_url, :code, :status)`),
    delProject: db.prepare('DELETE FROM projects WHERE id = ?'),
    meta: db.prepare('SELECT key, value FROM meta'),
    getMeta: db.prepare('SELECT value FROM meta WHERE key = ?'),
    setMeta: db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'),
  };

  return {
    async getState() {
      const meta = {};
      for (const m of q.meta.all()) if (PUBLIC_META_KEYS.includes(m.key)) meta[m.key] = parseJson(m.value);
      return {
        goals: q.goals.all(),
        logs: q.logs.all(),
        projects: q.projects.all().map((r) => publicProject(r)),
        meta,
      };
    },

    async putLog(log) {
      q.upsertLog.run(log);
      return q.getLog.get(log.date);
    },
    async deleteLog(date) {
      return q.delLog.run(date).changes > 0;
    },

    async updateGoal(id, patch) {
      const goal = q.goal.get(Number(id));
      if (!goal) return null;
      const next = { ...goal, ...patch };
      db.prepare("UPDATE goals SET name = ?, progress = ?, updated_at = datetime('now') WHERE id = ?").run(next.name, next.progress, goal.id);
      return q.goal.get(goal.id);
    },

    async createProject(data) {
      const info = q.insProject.run(data);
      return publicProject(q.project.get(Number(info.lastInsertRowid)));
    },
    async getProject(id, { full = false } = {}) {
      const row = q.project.get(Number(id));
      if (!row) return null;
      return full ? withCode(row) : publicProject(row);
    },
    // Para o trabalho em segundo plano: inclui o código e a "senha" da tentativa em andamento.
    async getProjectForJob(id) {
      const row = q.project.get(Number(id));
      return row ? { ...withCode(row), eval_token: row.eval_token } : null;
    },
    async updateProject(id, patch) {
      const cur = q.project.get(Number(id));
      if (!cur) return null;
      const n = { ...cur, ...patch };
      db.prepare(`UPDATE projects SET name = ?, description = ?, language = ?, github_url = ?, code = ?, status = ?,
        updated_at = datetime('now') WHERE id = ?`).run(n.name, n.description, n.language, n.github_url, n.code, n.status, cur.id);
      return publicProject(q.project.get(cur.id));
    },
    async deleteProject(id) {
      return q.delProject.run(Number(id)).changes > 0;
    },

    async beginEvaluation(id, token, startedAt) {
      db.prepare("UPDATE projects SET eval_status = 'running', eval_error = NULL, eval_started_at = ?, eval_token = ? WHERE id = ?").run(startedAt, token, Number(id));
    },
    // Só grava se a tentativa ainda for a mesma (uma avaliação antiga não sobrescreve uma nova).
    async finishEvaluation(id, token, { evaluation, model }) {
      const info = db.prepare(`UPDATE projects SET evaluation = ?, evaluated_at = datetime('now'), eval_model = ?, eval_status = 'done',
        eval_error = NULL, eval_token = NULL WHERE id = ? AND eval_token = ? AND eval_status = 'running'`).run(JSON.stringify(evaluation), model, Number(id), token);
      return info.changes > 0;
    },
    async failEvaluation(id, token, error) {
      const info = db.prepare(`UPDATE projects SET eval_status = 'error', eval_error = ?, eval_token = NULL
        WHERE id = ? AND eval_token = ? AND eval_status = 'running'`).run(JSON.stringify(error), Number(id), token);
      return info.changes > 0;
    },

    async setMeta(key, value) {
      q.setMeta.run(key, JSON.stringify(value));
    },
    async getSecurity() {
      const row = q.getMeta.get(SECURITY_KEY);
      return row ? parseJson(row.value, {}) : {};
    },
    async setSecurity(obj) {
      q.setMeta.run(SECURITY_KEY, JSON.stringify(obj));
    },
  };
}
