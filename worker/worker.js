// THE SCRUTINY DOSSIER — backend API (Cloudflare Worker + D1)
// The OpenRouter key lives ONLY as a Worker secret (env.OPENROUTER_API_KEY).
// It is never sent to, or stored in, the frontend.

const ALLOWED_ORIGINS = [
  "https://inec-election-documentary.pages.dev",
  "https://stelix.com.ng",
];
const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour

// Security headers applied to EVERY Worker response (API + preflight).
const SECURITY_HEADERS = {
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
};

// Fallback free models (used only when the live OpenRouter fetch fails).
// Ranked most capable first. No Google Gemma models. Vision marked.
// NOTE: model availability on OpenRouter's free tier changes over time;
// the live fetch is the source of truth whenever it succeeds.
const FALLBACK_MODELS = [
  { id: "qwen/qwen3-235b-a22b:free", name: "Qwen3 235B A22B", context_length: 262144, vision: false, size: 235 },
  { id: "deepseek/deepseek-r1-0528:free", name: "DeepSeek R1 0528", context_length: 163840, vision: false, size: 671 },
  { id: "meta-llama/llama-4-maverick:free", name: "Llama 4 Maverick", context_length: 1048576, vision: true, size: 400 },
  { id: "nvidia/nemotron-3-ultra-550b-a55b:free", name: "Nemotron 3 Ultra 550B", context_length: 1000000, vision: false, size: 550 },
  { id: "openai/gpt-oss-120b:free", name: "GPT-OSS 120B", context_length: 131072, vision: false, size: 120 },
  { id: "meta-llama/llama-4-scout:free", name: "Llama 4 Scout", context_length: 1048576, vision: true, size: 109 },
  { id: "moonshotai/kimi-k2:free", name: "Kimi K2", context_length: 200000, vision: false, size: 1000 },
  { id: "deepseek/deepseek-chat-v3-0324:free", name: "DeepSeek Chat V3 0324", context_length: 163840, vision: false, size: 671 },
  { id: "qwen/qwen2.5-vl-72b-instruct:free", name: "Qwen2.5 VL 72B Instruct", context_length: 32768, vision: true, size: 72 },
  { id: "meta-llama/llama-3.3-70b-instruct:free", name: "Llama 3.3 70B Instruct", context_length: 131072, vision: false, size: 70 },
  { id: "z-ai/glm-4.5-air:free", name: "GLM 4.5 Air", context_length: 131072, vision: false, size: 106 },
  { id: "nvidia/nemotron-3.5-super-vl:free", name: "Nemotron 3.5 Super VL", context_length: 1000000, vision: true, size: 0 },
  { id: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free", name: "Nemotron 3 Nano Omni 30B", context_length: 256000, vision: true, size: 30 },
  { id: "nvidia/nemotron-3.5-lightning:free", name: "Nemotron 3.5 Lightning", context_length: 1000000, vision: false, size: 0 },
  { id: "google/gemini-2.0-flash-exp:free", name: "Gemini 2.0 Flash Experimental", context_length: 1048576, vision: true, size: 0 },
  { id: "mistralai/mistral-small-3.1-24b-instruct:free", name: "Mistral Small 3.1 24B Instruct", context_length: 131072, vision: true, size: 24 },
  { id: "openai/gpt-oss-20b:free", name: "GPT-OSS 20B", context_length: 131072, vision: false, size: 20 },
  { id: "baidu/ernie-5.5-flash-preview:free", name: "ERNIE 5.5 Flash Preview", context_length: 1024000, vision: false, size: 0 },
  { id: "liquid/lfm-3-1.7b:free", name: "LFM3 1.7B", context_length: 262144, vision: false, size: 1.7 },
  { id: "nvidia/nemotron-nano-9b-v2:free", name: "Nemotron Nano 9B V2", context_length: 131072, vision: true, size: 9 },
  { id: "tngtech/deepseek-r1t2-chimera:free", name: "DeepSeek R1T2 Chimera", context_length: 163840, vision: false, size: 671 },
  { id: "scaledown/toolcall:free", name: "Toolcall", context_length: 1000000, vision: false, size: 0 },
  { id: "recursive/flint-v1.0:free", name: "Flint v1.0", context_length: 262144, vision: false, size: 0 },
];

// Best available free-model list: D1 cache, else a live OpenRouter fetch,
// else the built-in fallback. Used to validate models for AI endpoints.
async function freeModelList(env) {
  try {
    const cached = await env.DB.prepare("SELECT models_json FROM models_cache WHERE id = 1").first();
    if (cached) return JSON.parse(cached.models_json);
  } catch { /* D1 unavailable */ }
  try {
    const res = await openrouter(env, "/api/v1/models");
    if (res.ok) {
      const data = await res.json();
      const ranked = rankModels(data.data || []);
      if (ranked.length > 0) return ranked;
    }
  } catch { /* live fetch failed */ }
  return FALLBACK_MODELS;
}

const KNOWN_SIZE = [
  [/deepseek-r1/i, 671], [/deepseek-chat-v3/i, 671], [/deepseek-r1t2/i, 671],
  [/kimi-k2/i, 1000], [/llama-4-maverick/i, 400], [/llama-4-scout/i, 109],
  [/glm-4\.5-air/i, 106], [/qwen3-235b/i, 235], [/qwen2\.5-vl-72b/i, 72],
  [/gpt-oss-120b/i, 120], [/gpt-oss-20b/i, 20], [/llama-3\.3-70b/i, 70],
];

function sizeOf(id) {
  for (const [re, s] of KNOWN_SIZE) if (re.test(id)) return s;
  const m = id.match(/(\d+(?:\.\d+)?)\s*b/i);
  return m ? parseFloat(m[1]) : 0;
}

function isVision(m) {
  const mods = (m.architecture && m.architecture.input_modalities) || [];
  if (mods.includes("image")) return true;
  return /(vl|vision|maverick|scout|gemini|mistral-small-3\.1|nemotron-nano-9b-v2)/i.test(m.id);
}

function rankModels(models) {
  return models
    .filter((m) => m && m.id && !/gemma/i.test(m.id) && !/gemma/i.test(m.name || ""))
    // Genuine OpenRouter free-tier models end in ":free" (excludes preview
    // audio/music models and the "openrouter/free" router, which are not
    // usable for text analysis or image reading).
    .filter((m) => /:free$/.test(m.id))
    // Text output only (excludes audio/image-generation models).
    .filter((m) => {
      const mod = (m.architecture && m.architecture.modality) || "";
      return !mod || mod.indexOf("text") === 0;
    })
    .map((m) => ({
      id: m.id,
      name: m.name || m.id,
      context_length: m.context_length || 0,
      vision: isVision(m),
      size: sizeOf(m.id),
    }))
    .sort((a, b) => {
      // For image reading, reasoning models take minutes per scan and hit
      // the reader's timeout; rank fast vision models first so any client
      // picking the first vision model gets one that finishes in under a
      // minute (e.g. Nemotron 3.5 Super VL ahead of the Nano Omni
      // reasoning model).
      if (a.vision && b.vision) {
        const ar = /reasoning/i.test(a.id) ? 1 : 0;
        const br = /reasoning/i.test(b.id) ? 1 : 0;
        if (ar !== br) return ar - br;
      }
      return (b.size - a.size) || (b.context_length - a.context_length) || a.id.localeCompare(b.id);
    });
}

const PUB_ANALYSIS_LAST = new Map();

const SUBMISSION_SECTIONS = ["investigation","featured","candidates2023","chain","rigged2023","candidates2027","strategies2027","promises","impartiality","governors","register","polling-units","violence","claims","threats","evidence","timeline","law","gaps","playbook","decentralisation","forensic2023","fear2027","tribunal","mundx","elections-hub","hub2027","evidence-archive"];

function publicSubmission(r) {
  let media = [];
  try { media = JSON.parse(r.media_json || "[]"); } catch { media = []; }
  return {
    id: r.id, section: r.section, title: r.title, name: r.name,
    finding: r.finding, evidence: r.evidence, source_url: r.source_url,
    media: media.map((m) => ({ name: m.name, type: m.type, url: m.url || null, data: m.data || null, github: !!m.github })),
    status: r.status, created_at: r.created_at,
  };
}

async function githubUploadMedia(env, path, base64) {
  try {
    const res = await fetch("https://api.github.com/repos/AnointingPaschal/stelix-documentary-submissions/contents/" + path, {
      method: "PUT",
      headers: {
        "Authorization": "Bearer " + env.GITHUB_TOKEN,
        "Accept": "application/vnd.github+json",
        "Content-Type": "application/json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      body: JSON.stringify({ message: "Submission media: " + path, content: base64 }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data.content && data.content.download_url;
  } catch { return null; }
}

function corsHeaders(req) {
  const origin = req.headers.get("Origin");
  const allowed = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    "Access-Control-Allow-Origin": allowed,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
}

function json(req, status, obj) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json", ...SECURITY_HEADERS, ...corsHeaders(req) },
  });
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function requireAdmin(req, env) {
  const auth = req.headers.get("Authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!token) return false;
  const row = await env.DB.prepare(
    "SELECT token FROM sessions WHERE token = ? AND expires_at > datetime('now')"
  ).bind(token).first();
  return !!row;
}

async function openrouter(env, path, body) {
  const res = await fetch("https://openrouter.ai" + path, {
    method: body ? "POST" : "GET",
    headers: {
      "Authorization": "Bearer " + env.OPENROUTER_API_KEY,
      "Content-Type": "application/json",
      "HTTP-Referer": ALLOWED_ORIGINS[0],
      "X-Title": "The Scrutiny Dossier",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return res;
}

function extractJson(text) {
  if (!text) return null;
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fenced ? fenced[1] : text;
  try { return JSON.parse(candidate); } catch { /* fall through */ }
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try { return JSON.parse(candidate.slice(start, end + 1)); } catch { return null; }
  }
  return null;
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = url.pathname;

    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: { ...SECURITY_HEADERS, ...corsHeaders(req) } });
    }

    try {
      // ---------- health ----------
      if (path === "/" || path === "/api") {
        return json(req, 200, { ok: true, service: "scrutiny-api" });
      }

      // ---------- settings: public read ----------
      if (path === "/api/settings" && req.method === "GET") {
        const { results } = await env.DB.prepare("SELECT key, value FROM settings").all();
        const out = {};
        for (const r of results) { try { out[r.key] = JSON.parse(r.value); } catch { out[r.key] = r.value; } }
        return json(req, 200, { settings: out });
      }

      // ---------- settings: admin write ----------
      if (path === "/api/settings" && req.method === "POST") {
        if (!(await requireAdmin(req, env))) return json(req, 401, { error: "unauthorized" });
        const body = await req.json().catch(() => null);
        // Accept {settings:{...}} (canonical) or a flat settings object.
        // Older admin builds sent the object bare, which the strict check
        // rejected with "settings object required" on SAVE SETTINGS.
        let settings = body && body.settings;
        if ((!settings || typeof settings !== "object") && body && typeof body === "object" && !Array.isArray(body)) {
          const flat = { ...body };
          delete flat.settings;
          if (Object.keys(flat).length > 0) settings = flat;
        }
        if (!settings || typeof settings !== "object") return json(req, 400, { error: "settings object required" });
        const now = new Date().toISOString();
        const stmts = Object.entries(settings).map(([k, v]) =>
          env.DB.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
            .bind(k, JSON.stringify(v), now));
        await env.DB.batch(stmts);
        return json(req, 200, { ok: true, saved: Object.keys(settings).length, updated_at: now });
      }

      // ---------- admin setup (one-time, only when no admin exists) ----------
      // Read-free: INSERT OR IGNORE + changes check, so setup works even
      // when the account is near its D1 daily read quota.
      if (path === "/api/admin/setup" && req.method === "POST") {
        const body = await req.json().catch(() => null);
        const password = body && body.password;
        if (!password || typeof password !== "string" || password.length < 8) {
          return json(req, 400, { error: "password must be at least 8 characters" });
        }
        const now = new Date().toISOString();
        const res = await env.DB.prepare("INSERT OR IGNORE INTO admin (id, password_hash, created_at) VALUES (1, ?, ?)")
          .bind(await sha256Hex(password), now).run();
        if (!res.meta || res.meta.changes === 0) return json(req, 409, { error: "admin already set up" });
        return json(req, 200, { ok: true });
      }

      // ---------- admin login ----------
      // Rate limit: max 5 failed attempts per IP per 15 minutes.
      if (path === "/api/admin/login" && req.method === "POST") {
        const body = await req.json().catch(() => null);
        const password = body && body.password;
        if (!password) return json(req, 400, { error: "password required" });
        const loginIp = req.headers.get("CF-Connecting-IP") || "unknown";
        const nowMs = Date.now();
        const windowStart = nowMs - 15 * 60 * 1000;
        let failed = 0;
        try {
          const r = await env.DB.prepare(
            "SELECT COUNT(*) AS n FROM login_attempts WHERE ip = ? AND success = 0 AND attempted_at > ?"
          ).bind(loginIp, windowStart).first();
          failed = (r && r.n) || 0;
        } catch { /* attempts table missing — do not block login on D1 errors */ }
        if (failed >= 5) {
          return json(req, 429, { error: "too many failed login attempts", message: "Too many failed attempts from this address. Try again in 15 minutes." });
        }
        const row = await env.DB.prepare("SELECT password_hash FROM admin WHERE id = 1").first();
        if (!row) return json(req, 404, { error: "admin not set up yet" });
        if ((await sha256Hex(password)) !== row.password_hash) {
          try {
            await env.DB.prepare("INSERT INTO login_attempts (ip, attempted_at, success) VALUES (?, ?, 0)")
              .bind(loginIp, nowMs).run();
          } catch { /* best-effort */ }
          return json(req, 401, { error: "wrong password" });
        }
        try {
          await env.DB.prepare("INSERT INTO login_attempts (ip, attempted_at, success) VALUES (?, ?, 1)")
            .bind(loginIp, nowMs).run();
          await env.DB.prepare("DELETE FROM login_attempts WHERE ip = ? AND success = 0").bind(loginIp).run();
        } catch { /* best-effort */ }
        const token = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "");
        const now = new Date();
        const expires = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();
        await env.DB.prepare("INSERT INTO sessions (token, created_at, expires_at) VALUES (?, ?, ?)")
          .bind(token, now.toISOString(), expires).run();
        return json(req, 200, { token, expires_at: expires });
      }

      // ---------- admin change password ----------
      if (path === "/api/admin/change-password" && req.method === "POST") {
        if (!(await requireAdmin(req, env))) return json(req, 401, { error: "unauthorized" });
        const body = await req.json().catch(() => null);
        const password = body && body.password;
        if (!password || password.length < 8) return json(req, 400, { error: "password must be at least 8 characters" });
        await env.DB.prepare("UPDATE admin SET password_hash = ?, updated_at = ? WHERE id = 1")
          .bind(await sha256Hex(password), new Date().toISOString()).run();
        await env.DB.prepare("DELETE FROM sessions").run();
        return json(req, 200, { ok: true });
      }

      // ---------- models: free list, ranked, no Gemma ----------
      if (path === "/api/models" && req.method === "GET") {
        // D1 cache is best-effort: if D1 is unavailable (e.g. quota), skip it
        // and go straight to the live fetch / built-in fallback.
        try {
          const cached = await env.DB.prepare("SELECT models_json, fetched_at FROM models_cache WHERE id = 1").first();
          if (cached) {
            const age = Date.now() - new Date(cached.fetched_at).getTime();
            if (age < CACHE_TTL_MS) {
              return json(req, 200, { models: JSON.parse(cached.models_json), source: "cache", fetched_at: cached.fetched_at });
            }
          }
        } catch { /* D1 unavailable — continue to live fetch */ }
        try {
          const res = await openrouter(env, "/api/v1/models");
          if (!res.ok) throw new Error("openrouter status " + res.status);
          const data = await res.json();
          const ranked = rankModels(data.data || []);
          if (ranked.length === 0) throw new Error("no free models returned");
          const now = new Date().toISOString();
          try {
            await env.DB.prepare("INSERT INTO models_cache (id, models_json, fetched_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET models_json = excluded.models_json, fetched_at = excluded.fetched_at")
              .bind(JSON.stringify(ranked), now).run();
          } catch { /* cache write is best-effort */ }
          return json(req, 200, { models: ranked, source: "live", fetched_at: now });
        } catch (e) {
          return json(req, 200, { models: FALLBACK_MODELS, source: "fallback", note: "live fetch failed; showing built-in free model list" });
        }
      }

      // ---------- AI analysis (admin only) ----------
      if (path === "/api/ai-analysis" && req.method === "POST") {
        if (!(await requireAdmin(req, env))) return json(req, 401, { error: "unauthorized" });
        const body = await req.json().catch(() => null);
        const text = body && body.text;
        const model = body && body.model;
        if (!text || !model) return json(req, 400, { error: "text and model required" });
        const known = (await freeModelList(env)).map((m) => m.id);
        if (!known.includes(model)) return json(req, 400, { error: "model is not in the free model list" });
        const res = await openrouter(env, "/api/v1/chat/completions", {
          model,
          messages: [
            { role: "system", content: "You are an analyst for The Scrutiny Dossier, an investigative publication on Nigeria's elections. Analyse only the evidence given. Distinguish documented facts from allegations and unverified claims. Never invent figures or sources." },
            { role: "user", content: "Analyse this evidence and give a concise, clearly labelled analysis (facts, allegations, what is still unverified):\n\n" + String(text).slice(0, 12000) },
          ],
          temperature: 0.3,
        });
        if (!res.ok) return json(req, 502, { error: "openrouter error", status: res.status });
        const data = await res.json();
        const analysis = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
        return json(req, 200, { analysis: analysis || "", model });
      }

      // ---------- public AI analysis (no sign-in; uses the published model) ----------
      // Best-effort per-IP throttle (per-isolate memory only).
      if (path === "/api/public-analysis" && req.method === "POST") {
        const body = await req.json().catch(() => null);
        const text = body && body.text;
        if (!text || typeof text !== "string" || text.trim().length < 10) return json(req, 400, { error: "text required" });
        const ip = req.headers.get("CF-Connecting-IP") || "unknown";
        const last = PUB_ANALYSIS_LAST.get(ip) || 0;
        if (Date.now() - last < 60000) return json(req, 429, { error: "too many requests", message: "Please wait a minute before running another analysis." });
        PUB_ANALYSIS_LAST.set(ip, Date.now());
        let model = "";
        try {
          const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'analysisModel'").first();
          if (row) model = JSON.parse(row.value);
        } catch { /* no published model yet — fall through to default */ }
        const known = (await freeModelList(env)).map((m) => m.id);
        if (!known.includes(model)) {
          model = known.find((id) => !/vl|vision|maverick|scout|gemini|mistral-small-3\.1/i.test(id)) || known[0] || "";
        }
        if (!model) return json(req, 503, { error: "no free model available right now" });
        const res = await openrouter(env, "/api/v1/chat/completions", {
          model,
          messages: [
            { role: "system", content: "You are an analyst for The Scrutiny Dossier, an investigative publication on Nigeria's elections. Analyse only the evidence given. Distinguish documented facts from allegations and unverified claims. Never invent figures or sources." },
            { role: "user", content: "Analyse this evidence and give a concise, clearly labelled analysis (facts, allegations, what is still unverified):\n\n" + String(text).slice(0, 12000) },
          ],
          temperature: 0.3,
        });
        if (!res.ok) return json(req, 502, { error: "openrouter error", status: res.status });
        const data = await res.json();
        const analysis = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
        return json(req, 200, { analysis: analysis || "", model });
      }

      // ---------- community submissions ----------
      // Visitors document findings/claims against any section. Nothing is
      // public until an admin approves it. Media goes to GitHub
      // (AnointingPaschal/stelix-documentary-submissions) when a
      // GITHUB_TOKEN Worker secret is set; otherwise the file is stored
      // inline in D1 (capped) and marked github_mirrored:false.
      if (path === "/api/submissions" && req.method === "POST") {
        const body = await req.json().catch(() => null);
        const section = body && body.section;
        const title = body && typeof body.title === "string" ? body.title.trim() : "";
        const finding = body && typeof body.finding === "string" ? body.finding.trim() : "";
        const evidence = body && typeof body.evidence === "string" ? body.evidence.trim() : "";
        const name = body && typeof body.name === "string" ? body.name.trim().slice(0, 80) : "";
        const sourceUrl = body && typeof body.source_url === "string" ? body.source_url.trim().slice(0, 1000) : "";
        const mediaIn = Array.isArray(body && body.media) ? body.media : [];
        if (!SUBMISSION_SECTIONS.includes(section)) return json(req, 400, { error: "unknown section" });
        if (title.length < 3 || title.length > 200) return json(req, 400, { error: "title must be 3-200 characters" });
        if (finding.length < 10 || finding.length > 5000) return json(req, 400, { error: "finding must be 10-5000 characters" });
        if (evidence.length > 5000) return json(req, 400, { error: "evidence must be under 5000 characters" });
        if (sourceUrl && !/^https?:\/\//i.test(sourceUrl)) return json(req, 400, { error: "source link must start with http:// or https://" });
        if (mediaIn.length > 3) return json(req, 400, { error: "at most 3 files" });
        const id = crypto.randomUUID();
        const media = [];
        for (let i = 0; i < mediaIn.length; i++) {
          const f = mediaIn[i] || {};
          const dataUrl = typeof f.data === "string" ? f.data : "";
          const m = dataUrl.match(/^data:(image|video)\/([a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/);
          if (!m) return json(req, 400, { error: "media must be an image or video file" });
          const b64 = m[3];
          if (b64.length > 2700000) return json(req, 400, { error: "each file must be under 2 MB — compress it and try again" });
          const ext = m[2].replace(/[^a-z0-9]/g, "") || "bin";
          const fname = "file" + (i + 1) + "." + ext;
          let url = null;
          if (env.GITHUB_TOKEN) {
            url = await githubUploadMedia(env, "submissions/" + id + "/" + fname, b64);
          }
          media.push(url ? { name: fname, type: m[1] + "/" + m[2], url, github: true }
                         : { name: fname, type: m[1] + "/" + m[2], data: dataUrl, github: false });
        }
        const now = new Date().toISOString();
        await env.DB.prepare(
          "INSERT INTO submissions (id, section, title, name, finding, evidence, source_url, media_json, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)"
        ).bind(id, section, title, name || "Anonymous", finding, evidence, sourceUrl, JSON.stringify(media), now).run();
        return json(req, 201, { ok: true, id, status: "pending" });
      }

      // Public read: approved submissions only.
      if (path === "/api/submissions" && req.method === "GET") {
        const section = url.searchParams.get("section");
        const q = section
          ? env.DB.prepare("SELECT * FROM submissions WHERE status = 'approved' AND section = ? ORDER BY created_at DESC LIMIT 200").bind(section)
          : env.DB.prepare("SELECT * FROM submissions WHERE status = 'approved' ORDER BY created_at DESC LIMIT 200");
        const { results } = await q.all();
        return json(req, 200, { entries: (results || []).map(publicSubmission), count: (results || []).length });
      }

      // Admin read: everything.
      if (path === "/api/submissions/all" && req.method === "GET") {
        if (!(await requireAdmin(req, env))) return json(req, 401, { error: "unauthorized" });
        const { results } = await env.DB.prepare("SELECT * FROM submissions ORDER BY created_at DESC LIMIT 500").all();
        return json(req, 200, { entries: (results || []).map(publicSubmission), count: (results || []).length });
      }

      // Admin review: approve or reject.
      if (path === "/api/submissions/review" && req.method === "POST") {
        if (!(await requireAdmin(req, env))) return json(req, 401, { error: "unauthorized" });
        const body = await req.json().catch(() => null);
        const id = body && body.id;
        const status = body && body.status;
        if (!id || (status !== "approved" && status !== "rejected")) return json(req, 400, { error: "id and status (approved/rejected) required" });
        const res = await env.DB.prepare("UPDATE submissions SET status = ?, reviewed_at = ? WHERE id = ?")
          .bind(status, new Date().toISOString(), id).run();
        if (!res.meta || res.meta.changes === 0) return json(req, 404, { error: "submission not found" });
        return json(req, 200, { ok: true, id, status });
      }

      // Admin delete (cleanup).
      if (path === "/api/submissions/delete" && req.method === "POST") {
        if (!(await requireAdmin(req, env))) return json(req, 401, { error: "unauthorized" });
        const body = await req.json().catch(() => null);
        if (!body || !body.id) return json(req, 400, { error: "id required" });
        await env.DB.prepare("DELETE FROM submissions WHERE id = ?").bind(body.id).run();
        return json(req, 200, { ok: true });
      }

      // ---------- vision scan (public; model must be a free vision model) ----------
      if (path === "/api/vision-scan" && req.method === "POST") {
        const body = await req.json().catch(() => null);
        const image = body && body.image;
        const model = body && body.model;
        if (!image || !model) return json(req, 400, { error: "image and model required" });
        const list = await freeModelList(env);
        const entry = list.find((m) => m.id === model);
        if (!entry) return json(req, 400, { error: "model is not in the free model list" });
        if (!entry.vision) return json(req, 400, { error: "model cannot read images; choose a vision model" });
        const prompt = "Read this Nigerian Form EC8A presidential election result sheet. Return ONLY a JSON object, no other text: {\"polling_unit_code\": \"string or null\", \"accredited\": number or null, \"votes\": {\"APC\": number, \"ADC\": number, \"NDC\": number, \"PDP\": number, \"APM\": number, \"PRP\": number, \"AAC\": number, \"SDP\": number, \"AA\": number, \"ADP\": number, \"APP\": number, \"BP\": number, \"DLA\": number, \"LP\": number, \"NDP\": number, \"NRM\": number, \"YPP\": number, \"ZLP\": number}, \"valid\": number or null, \"rejected\": number or null, \"total\": number or null}. Use null for any figure you cannot read clearly. Do not guess.";
        const res = await openrouter(env, "/api/v1/chat/completions", {
          model,
          messages: [{ role: "user", content: [
            { type: "text", text: prompt },
            { type: "image_url", image_url: { url: String(image).slice(0, 2000000) } },
          ] }],
          temperature: 0,
        });
        if (!res.ok) return json(req, 502, { error: "openrouter error", status: res.status });
        const data = await res.json();
        const content = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
        const figures = extractJson(content || "");
        if (!figures) return json(req, 502, { error: "could not read figures from this image" });
        return json(req, 200, { figures, model });
      }

      // ---------- tally: public read ----------
      if (path === "/api/tally" && req.method === "GET") {
        const { results } = await env.DB.prepare(
          "SELECT polling_unit_code, accredited, votes_json, valid, rejected, total, photo_url, created_at FROM tally ORDER BY created_at DESC LIMIT 500"
        ).all();
        const entries = results.map((r) => ({
          polling_unit_code: r.polling_unit_code,
          accredited: r.accredited,
          votes: JSON.parse(r.votes_json || "{}"),
          valid: r.valid, rejected: r.rejected, total: r.total,
          photo_url: r.photo_url, created_at: r.created_at,
        }));
        return json(req, 200, { entries, count: entries.length });
      }

      // ---------- tally: add (duplicate blocking) ----------
      if (path === "/api/tally" && req.method === "POST") {
        const body = await req.json().catch(() => null);
        const code = body && typeof body.polling_unit_code === "string" ? body.polling_unit_code.trim().toUpperCase() : "";
        const votes = body && body.votes;
        if (!code || !votes || typeof votes !== "object") return json(req, 400, { error: "polling_unit_code and votes required" });
        const existing = await env.DB.prepare("SELECT polling_unit_code FROM tally WHERE polling_unit_code = ?").bind(code).first();
        if (existing) return json(req, 409, { error: "duplicate", message: "That polling unit is already in the tally — a unit cannot be recorded twice." });
        const now = new Date().toISOString();
        await env.DB.prepare("INSERT INTO tally (polling_unit_code, accredited, votes_json, valid, rejected, total, photo_url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
          .bind(code, body.accredited ?? null, JSON.stringify(votes), body.valid ?? null, body.rejected ?? null, body.total ?? null, body.photo_url ?? null, now).run();
        return json(req, 201, { ok: true, polling_unit_code: code, created_at: now });
      }

      // ---------- visit tracking: record a page visit (public) ----------
      // Dedupe: one record per IP per page per 5 minutes; duplicates are
      // skipped silently and still return 200. Full IP is stored for the
      // owner only; ip_hash (SHA-256) is the shareable identifier.
      if (path === "/api/visit" && req.method === "POST") {
        const body = await req.json().catch(() => null);
        const ip = req.headers.get("CF-Connecting-IP") || "unknown";
        const country = req.headers.get("CF-IPCountry") || null;
        const city = req.headers.get("CF-IPCity") || null;
        const userAgent = (req.headers.get("User-Agent") || "").slice(0, 500);
        const page = body && typeof body.page === "string" ? body.page.slice(0, 500) : "/";
        const referrer = body && typeof body.referrer === "string" ? body.referrer.slice(0, 1000) : null;
        const nowMs = Date.now();
        const recent = await env.DB.prepare(
          "SELECT id FROM visits WHERE ip = ? AND page = ? AND visited_at > ? LIMIT 1"
        ).bind(ip, page, nowMs - 5 * 60 * 1000).first();
        if (recent) return json(req, 200, { ok: true, deduped: true });
        await env.DB.prepare(
          "INSERT INTO visits (ip_hash, ip, country, city, user_agent, page, referrer, visited_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
        ).bind(await sha256Hex(ip), ip, country, city, userAgent, page, referrer, nowMs).run();
        return json(req, 200, { ok: true });
      }

      // ---------- visit stats (admin only) ----------
      if (path === "/api/visits" && req.method === "GET") {
        if (!(await requireAdmin(req, env))) return json(req, 401, { error: "unauthorized" });
        const nowMs = Date.now();
        const dayStart = new Date();
        dayStart.setUTCHours(0, 0, 0, 0);
        const [recent, totals, online, topPages, topCountries] = await Promise.all([
          env.DB.prepare(
            "SELECT visited_at, page, country, city, ip, ip_hash, user_agent FROM visits ORDER BY visited_at DESC LIMIT 100"
          ).all(),
          env.DB.prepare(
            "SELECT (SELECT COUNT(*) FROM visits) AS total, (SELECT COUNT(*) FROM visits WHERE visited_at >= ?) AS today"
          ).bind(dayStart.getTime()).first(),
          env.DB.prepare(
            "SELECT COUNT(DISTINCT ip) AS n FROM visits WHERE visited_at > ?"
          ).bind(nowMs - 5 * 60 * 1000).first(),
          env.DB.prepare(
            "SELECT page, COUNT(*) AS n FROM visits GROUP BY page ORDER BY n DESC LIMIT 10"
          ).all(),
          env.DB.prepare(
            "SELECT country, COUNT(*) AS n FROM visits WHERE country IS NOT NULL GROUP BY country ORDER BY n DESC LIMIT 10"
          ).all(),
        ]);
        return json(req, 200, {
          recent: (recent.results || []).map((r) => ({
            visited_at: r.visited_at, page: r.page, country: r.country, city: r.city,
            ip: r.ip, ip_hash: r.ip_hash, user_agent: r.user_agent,
          })),
          total: (totals && totals.total) || 0,
          today: (totals && totals.today) || 0,
          online_last_5m: (online && online.n) || 0,
          top_pages: topPages.results || [],
          top_countries: topCountries.results || [],
        });
      }

      return json(req, 404, { error: "not found" });
    } catch (e) {
      const detail = String(e && e.message || e);
      if (/exceeded|daily.*limit|D1_ERROR/i.test(detail)) {
        return json(req, 503, { error: "database temporarily unavailable", detail: "The Cloudflare D1 daily read limit for this account is exhausted. It resets at midnight UTC — please try again then." });
      }
      return json(req, 500, { error: "server error", detail: detail.slice(0, 200) });
    }
  },
};
