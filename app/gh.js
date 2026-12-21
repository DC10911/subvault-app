// Minimal GitHub REST client for the user's PRIVATE sync repository.
// Token: fine-grained PAT scoped to that one repo with
//   Actions: read & write · Secrets: read & write · Contents: read · Metadata: read
// (No Contents write and no Workflows write: the token cannot change the sync code.)
const API = "https://api.github.com";

export class GitHubError extends Error {
  constructor(status, message, hint) {
    super(message);
    this.status = status;
    this.hint = hint;
  }
}

export function client({ owner, repo, token }, fetchFn = (...a) => fetch(...a)) {
  const base = `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  let pubKey = null;

  async function call(path, { method = "GET", body, accept = "application/vnd.github+json", raw = false, allow404 = false } = {}) {
    let r;
    try {
      r = await fetchFn(path.startsWith("http") ? path : base + path, {
        method,
        cache: "no-store",
        headers: {
          Accept: accept,
          Authorization: "Bearer " + token,
          "X-GitHub-Api-Version": "2022-11-28",
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw new GitHubError(0, "אין חיבור לאינטרנט או ש-GitHub לא זמין");
    }
    if (allow404 && r.status === 404) return null;
    if (r.status === 204) return true;
    const text = await r.text();
    if (!r.ok) {
      let msg = "";
      try { msg = JSON.parse(text).message || ""; } catch {}
      const hint =
        r.status === 401 ? "הטוקן שגוי או שפג תוקפו — צור טוקן חדש" :
        r.status === 403 ? "לטוקן חסרה הרשאה לפעולה הזו (בדוק את רשימת ההרשאות במדריך)" :
        r.status === 404 ? "המאגר לא נמצא, או שהטוקן לא מורשה למאגר הזה" :
        r.status === 422 ? "GitHub דחה את הבקשה" : "";
      throw new GitHubError(r.status, `GitHub ${r.status}${msg ? ": " + msg : ""}`, hint);
    }
    return raw ? text : text ? JSON.parse(text) : {};
  }

  return {
    async repoInfo() {
      return call("");
    },
    async workflows() {
      const r = await call("/actions/workflows?per_page=100");
      return r.workflows || [];
    },
    async secretNames() {
      const r = await call("/actions/secrets?per_page=100");
      return (r.secrets || []).map((s) => s.name);
    },
    async putSecret(name, value) {
      if (!/^SV_[A-Z0-9_]+$/.test(name)) throw new Error("bad secret name");
      pubKey ??= await call("/actions/secrets/public-key");
      const sealed = globalThis.SealedBox.seal(new TextEncoder().encode(value), Uint8Array.from(atob(pubKey.key), (c) => c.charCodeAt(0)));
      return call("/actions/secrets/" + name, {
        method: "PUT",
        body: { encrypted_value: btoa(String.fromCharCode(...sealed)), key_id: pubKey.key_id },
      });
    },
    async deleteSecret(name) {
      if (!/^SV_[A-Z0-9_]+$/.test(name)) throw new Error("bad secret name");
      return call("/actions/secrets/" + name, { method: "DELETE", allow404: true });
    },
    async dispatch(file, ref, inputs) {
      return call(`/actions/workflows/${file}/dispatches`, { method: "POST", body: inputs ? { ref, inputs } : { ref } });
    },
    async runs(file, perPage = 10) {
      const r = await call(`/actions/workflows/${file}/runs?per_page=${perPage}`);
      return r.workflow_runs || [];
    },
    async dataFile(path) {
      const t = await call(`/contents/${path}?ref=data&_=${Date.now()}`, { accept: "application/vnd.github.raw+json", raw: true, allow404: true });
      return t === null ? null : JSON.parse(t);
    },
  };
}
