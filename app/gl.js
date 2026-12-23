// GitLab REST client with the same interface as gh.js, so the rest of the app does not care
// which service runs the sync. Token: GitLab personal access token, scope "api".
// Secrets become masked + hidden CI/CD variables (write-only once saved).
const API = "https://gitlab.com/api/v4";
export const GITLAB_PIPELINES = "https://gitlab.com";

export class GitLabError extends Error {
  constructor(status, message, hint) {
    super(message);
    this.status = status;
    this.hint = hint;
  }
}

// masked variables accept only base64-like characters, so values travel as "b64:<base64(utf8)>"
// (decoded again by sync/env.js inside the job)
export const encodeValue = (v) => "b64:" + btoa(String.fromCharCode(...new TextEncoder().encode(v)));

const DONE = new Set(["success", "failed", "canceled", "canceling", "skipped", "manual", "blocked"]);
const toRun = (p) => ({
  id: p.id,
  created_at: p.created_at,
  status: DONE.has(p.status) ? "completed" : p.status === "running" ? "in_progress" : "queued",
  conclusion: p.status === "success" ? "success" : p.status === "failed" ? "failure" : p.status,
  html_url: p.web_url,
  event: "workflow_dispatch",
  display_title: p.name || "",
  state: p.status, // raw GitLab status: created, waiting_for_resource, preparing, pending, running, ...
  source: p.source,
});
const ACTIVE = new Set(["created", "waiting_for_resource", "preparing", "pending", "running", "scheduled"]);

export function glClient({ owner, repo, token, projectId }, fetchFn = (...a) => fetch(...a)) {
  const pid = () => encodeURIComponent(projectId || `${owner}/${repo}`);

  async function call(path, { method = "GET", body, raw = false, allow404 = false } = {}) {
    let r;
    for (let attempt = 0; ; attempt++) {
      try {
        r = await fetchFn(path.startsWith("http") ? path : API + path, {
          method,
          cache: "no-store",
          headers: { "PRIVATE-TOKEN": token, ...(body ? { "Content-Type": "application/json" } : {}) },
          body: body ? JSON.stringify(body) : undefined,
        });
        break;
      } catch {
        // reads are safe to repeat; a write is not repeated blindly (it may have reached GitLab)
        if (method !== "GET" || attempt >= 2) throw new GitLabError(0, "אין חיבור לאינטרנט או ש-GitLab לא זמין");
        await new Promise((res) => setTimeout(res, 1500 * (attempt + 1)));
      }
    }
    if (allow404 && r.status === 404) return null;
    if (r.status === 204) return true;
    const text = await r.text();
    if (!r.ok) {
      let msg = "";
      try {
        const j = JSON.parse(text);
        msg = typeof j.message === "string" ? j.message : j.message ? JSON.stringify(j.message) : j.error || "";
      } catch {}
      const hint =
        r.status === 401 ? "הטוקן שגוי או שפג תוקפו. צור טוקן חדש עם ההרשאה api" :
        r.status === 403 ? "לטוקן חסרה הרשאה. ודא שסימנת את ההרשאה api" :
        r.status === 404 ? "המאגר לא נמצא, או שהטוקן לא מורשה אליו" :
        r.status === 400 && /verif/i.test(msg) ? "GitLab דורש אימות זהות לפני הרצה: gitlab.com/-/identity_verification" : "";
      throw new GitLabError(r.status, `GitLab ${r.status}${msg ? ": " + msg : ""}`, hint);
    }
    return raw ? text : text ? JSON.parse(text) : {};
  }

  const api = {
    provider: "gitlab",
    call,
    async me() {
      return call("/user");
    },
    async project(path) {
      return call("/projects/" + encodeURIComponent(path), { allow404: true });
    },
    async repoInfo() {
      const p = await call("/projects/" + pid());
      return { private: p.visibility === "private", default_branch: p.default_branch, id: p.id, web_url: p.web_url, path: p.path_with_namespace };
    },
    async hasCiFile(branch) {
      return !!(await call(`/projects/${pid()}/repository/files/.gitlab-ci.yml?ref=${encodeURIComponent(branch)}`, { allow404: true }));
    },
    async secretNames() {
      const r = await call(`/projects/${pid()}/variables?per_page=100`);
      return r.map((v) => v.key);
    },
    async putSecret(name, value) {
      if (!/^SV_[A-Z0-9_]+$/.test(name)) throw new Error("bad secret name");
      const v = encodeValue(value);
      const updated = await call(`/projects/${pid()}/variables/${name}`, { method: "PUT", body: { value: v, masked: true, raw: true, protected: false }, allow404: true });
      if (updated) return true;
      try {
        return await call(`/projects/${pid()}/variables`, { method: "POST", body: { key: name, value: v, masked_and_hidden: true, masked: true, raw: true, protected: false } });
      } catch (e) {
        if (e.status !== 400) throw e; // older API without hidden variables
        return call(`/projects/${pid()}/variables`, { method: "POST", body: { key: name, value: v, masked: true, raw: true, protected: false } });
      }
    },
    /** Short-lived masked (not hidden) variable the running sync reads once and deletes: the encrypted bank code. */
    async putOtp(name, value) {
      if (!/^SV_OTP_[A-F0-9]{8}$/.test(name)) throw new Error("bad otp name");
      return call(`/projects/${pid()}/variables`, { method: "POST", body: { key: name, value: encodeValue(value), masked: true, raw: true, protected: false } });
    },
    async removeSchedules() {
      const list = await call(`/projects/${pid()}/pipeline_schedules?per_page=100`);
      for (const x of list) if (/^subvault (daily|bank)$/.test(x.description)) await call(`/projects/${pid()}/pipeline_schedules/${x.id}`, { method: "DELETE", allow404: true });
    },
    /** The frequent bank check: cron = null turns it off. Writes only when something really changes. */
    async setBankSchedule(cron, ref) {
      const base = `/projects/${pid()}/pipeline_schedules`;
      const have = (await call(base + "?per_page=100")).find((x) => x.description === "subvault bank");
      if (!cron) return have?.active ? call(`${base}/${have.id}`, { method: "PUT", body: { active: false } }) : null;
      const want = { ref, cron, cron_timezone: "Asia/Jerusalem", active: true };
      if (have && have.cron === cron && have.active) return have;
      if (have) return call(`${base}/${have.id}`, { method: "PUT", body: want });
      // created stopped, and started only when it is limited to the bank accounts
      const made = await call(base, { method: "POST", body: { description: "subvault bank", ...want, active: false } });
      await call(`${base}/${made.id}/variables`, { method: "POST", body: { key: "INPUT_ONLY", value: "banks" } });
      return call(`${base}/${made.id}`, { method: "PUT", body: { active: true } });
    },
    /** Compute minutes GitLab counted this month for the personal namespace; null when it does not say. */
    async minutesUsed(month) {
      const r = await call("https://gitlab.com/api/graphql", { method: "POST", body: { query: "{ ciMinutesUsage(first: 3) { nodes { monthIso8601 minutes } } }" } }).catch(() => null);
      const n = r?.data?.ciMinutesUsage?.nodes;
      if (!Array.isArray(n)) return null;
      return n.find((x) => String(x.monthIso8601).startsWith(month))?.minutes ?? 0;
    },
    /** The token's own record: name, scopes, expiry (GET /personal_access_tokens/self). */
    tokenInfo() {
      return call(`/personal_access_tokens/self`);
    },
    /** Revokes the token itself at GitLab. After this every copy of it (phone, project variable) is dead. */
    revokeToken() {
      return call(`/personal_access_tokens/self`, { method: "DELETE" });
    },
    async deleteSecret(name) {
      if (!/^SV_[A-Z0-9_]+$/.test(name)) throw new Error("bad secret name");
      return call(`/projects/${pid()}/variables/${name}`, { method: "DELETE", allow404: true });
    },
    /** file: "sync.yml" | "cancel.yml" (names kept from the GitHub version). Returns the new run. */
    async dispatch(file, ref, inputs) {
      const variables = [{ key: "SV_JOB", value: file.replace(/\.yml$/, "") }];
      for (const [k, v] of Object.entries(inputs || {})) variables.push({ key: "INPUT_" + k.toUpperCase(), value: String(v) });
      return toRun(await call(`/projects/${pid()}/pipeline`, { method: "POST", body: { ref, variables } }));
    },
    async runs(file, perPage = 10) {
      const job = file.replace(/\.yml$/, "");
      const r = await call(`/projects/${pid()}/pipelines?per_page=${perPage}&order_by=id&sort=desc`);
      return r.filter((p) => p.source === "api" || p.source === "schedule").filter((p) => !p.name || p.name.split(" ")[0] === job).map(toRun);
    },
    async run(id) {
      return toRun(await call(`/projects/${pid()}/pipelines/${Number(id)}`));
    },
    /** Live progress of a pipeline: its job (state, queue time, start) and the tail of the job log. */
    async progress(id) {
      const jobs = await call(`/projects/${pid()}/pipelines/${Number(id)}/jobs`);
      const job = jobs[0];
      if (!job) return { job: null, log: "" };
      let log = "";
      if (job.started_at) log = (await call(`/projects/${pid()}/jobs/${job.id}/trace`, { raw: true, allow404: true }).catch(() => "")) || "";
      return { job: { id: job.id, status: job.status, started_at: job.started_at, queued_duration: job.queued_duration, web_url: job.web_url }, log: log.slice(-60000) };
    },
    /** Sync pipelines that have not finished yet (they hold the resource group, so a new run would wait behind them). */
    async activeRuns(file) {
      return (await api.runs(file, 20)).filter((r) => ACTIVE.has(r.state));
    },
    async cancelRun(id) {
      return call(`/projects/${pid()}/pipelines/${Number(id)}/cancel`, { method: "POST" });
    },
    async dataFile(path) {
      const t = await call(`/projects/${pid()}/repository/files/${encodeURIComponent(path)}/raw?ref=data&_=${Date.now()}`, { raw: true, allow404: true });
      return t === null ? null : JSON.parse(t);
    },
  };
  return api;
}

/**
 * One-tap setup from the phone: creates (or updates) the private project, uploads the sync
 * code from the bundle published next to the app, configures CI settings, the push token
 * and the daily schedule. Returns { owner, repo, projectId, branch }.
 */
export async function bootstrap(token, bundle, onStep = () => {}, fetchFn) {
  const c0 = glClient({ token, projectId: "0" }, fetchFn);
  onStep("בודק את הטוקן…");
  const me = await c0.me();
  if (!me?.username) throw new GitLabError(401, "GitLab לא זיהה את הטוקן");
  const owner = me.username, repo = "subvault";
  let p = await c0.project(`${owner}/${repo}`);
  if (!p) {
    onStep("יוצר מאגר פרטי…");
    p = await c0.call("/projects", { method: "POST", body: { name: repo, path: repo, visibility: "private", initialize_with_readme: false } });
  }
  if (p.visibility !== "private") throw new GitLabError(0, `המאגר ${owner}/${repo} אינו פרטי. שנה אותו ל-Private ב-GitLab ונסה שוב.`);
  const c = glClient({ owner, repo, token, projectId: String(p.id) }, fetchFn);
  const branch = p.default_branch || "main";

  onStep("מעלה את קוד הסנכרון…");
  const existing = new Set();
  if (p.default_branch) {
    for (let page = 1; page < 10; page++) {
      const t = await c.call(`/projects/${p.id}/repository/tree?recursive=true&per_page=100&page=${page}&ref=${encodeURIComponent(branch)}`, { allow404: true });
      if (!t || !t.length) break;
      for (const f of t) if (f.type === "blob") existing.add(f.path);
      if (t.length < 100) break;
    }
  }
  const actions = Object.entries(bundle.files).map(([file_path, content]) => ({ action: existing.has(file_path) ? "update" : "create", file_path, content }));
  try {
    await c.call(`/projects/${p.id}/repository/commits`, { method: "POST", body: { branch, commit_message: `Subvault sync code ${bundle.version}`, actions } });
  } catch (e) {
    if (!(e.status === 400 && /no changes|nothing to commit/i.test(e.message))) throw e; // same code already there
  }

  onStep("מגדיר הרשאות הרצה…");
  // the app passes the job name and cancel details as pipeline variables
  await c.call(`/projects/${p.id}`, { method: "PUT", body: { ci_pipeline_variables_minimum_override_role: "developer" } }).catch(() => {});
  await c.putSecret("SV_PUSH_TOKEN", token);

  onStep("קובע סנכרון יומי אוטומטי…");
  const schedules = await c.call(`/projects/${p.id}/pipeline_schedules?per_page=100`).catch(() => []);
  if (!schedules.some((s) => s.description === "subvault daily")) {
    await c.call(`/projects/${p.id}/pipeline_schedules`, { method: "POST", body: { description: "subvault daily", ref: branch, cron: "17 6 * * *", cron_timezone: "Asia/Jerusalem", active: true } }).catch(() => {});
  }
  return { owner, repo, projectId: String(p.id), branch, webUrl: p.web_url };
}
