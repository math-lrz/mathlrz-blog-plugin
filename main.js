"use strict";

const {
  Plugin,
  ItemView,
  Modal,
  Setting,
  PluginSettingTab,
  Notice,
  TFile,
  TFolder,
  Platform,
  setIcon,
  requestUrl,
  normalizePath,
} = require("obsidian");

const VIEW_TYPE_BLOG = "mathlrz-blog-manager";
const PLUGIN_VERSION = "3.5.0";
const PLUGIN_DIR = ".obsidian/plugins/mathlrz-blog";
const TOMBSTONES_PATH = `${PLUGIN_DIR}/tombstones.json`;
const TOMBSTONE_TTL_MS = 90 * 24 * 60 * 60 * 1000; // 保留 90 天删除记录
const PLUGIN_FILES = ["manifest.json", "main.js", "styles.css"];
const MAX_IMAGE_BYTES = 20 * 1024 * 1024; // iOS 内存保护阈值 20MB

const CATEGORIES = [
  { id: "philosophy", name: "哲学" },
  { id: "math", name: "数学" },
  { id: "cs", name: "计算机" },
  { id: "notes", name: "随笔" },
  { id: "mc", name: "MC" },
];

const CALLOUT_BLOCKS = [
  { type: "definition", label: "定义", desc: "Definition", template: "> [!definition] 名称\n> 在此写下定义。\n\n" },
  { type: "theorem", label: "定理", desc: "Theorem", template: "> [!theorem] 名称\n> 在此写下定理陈述。\n\n> [!proof]\n> 在此写下证明。\n\n" },
  { type: "lemma", label: "引理", desc: "Lemma", template: "> [!lemma] 名称\n> 在此写下引理。\n\n" },
  { type: "proposition", label: "命题", desc: "Proposition", template: "> [!proposition] 名称\n> 在此写下命题。\n\n" },
  { type: "corollary", label: "推论", desc: "Corollary", template: "> [!corollary] 名称\n> 在此写下推论。\n\n" },
  { type: "proof", label: "证明", desc: "Proof", template: "> [!proof]\n> 在此写下证明过程。\n\n" },
  { type: "example", label: "例", desc: "Example", template: "> [!example] 名称\n> 在此写下例子。\n\n" },
  { type: "note", label: "注", desc: "Note", template: "> [!note]\n> 在此写下补充说明。\n\n" },
];

const DEFAULT_SETTINGS = {
  owner: "math-lrz",
  repo: "math-lrz.github.io",
  branch: "main",
  postsFolder: "_posts",
  draftsFolder: "_drafts",
  imagesFolder: "assets/img/posts",
  defaultCategory: "notes",
  defaultStatus: "published",
  openOnStartup: true,
  autoSyncOnStartup: false,
  autoCheckPluginUpdate: true,
  lastSyncTime: "",
};

// ─────────────────────────────────────────────
//  基础工具（纯 Web API，桌面端与 iOS 通用）
// ─────────────────────────────────────────────

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8");

function pad2(n) {
  return String(n).padStart(2, "0");
}

function nowInfo() {
  const d = new Date();
  const datePart = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const timePart = `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  const abs = Math.abs(off);
  const tz = `${sign}${pad2(Math.floor(abs / 60))}${pad2(abs % 60)}`;
  return {
    datePart,
    full: `${datePart} ${timePart} ${tz}`,
    shortTime: `${datePart} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`,
    stamp: `${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`,
    draftStamp: `${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}`,
  };
}

function sanitizeSlug(raw, fallback) {
  const s = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]/g, "")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  return s || fallback;
}

function encodeGHPath(p) {
  return p.split("/").map(encodeURIComponent).join("/");
}

function toLF(text) {
  return String(text).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

function isMd(p) {
  return p.toLowerCase().endsWith(".md");
}

function isIgnored(p) {
  const name = p.split("/").pop() || "";
  return !name || name === ".gitkeep" || name === ".DS_Store" || name === "Thumbs.db";
}

function bytesToBase64(bytes) {
  const chunk = 0x8000;
  const parts = [];
  for (let i = 0; i < bytes.length; i += chunk) {
    parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunk)));
  }
  return btoa(parts.join(""));
}

function base64ToBytes(b64) {
  const bin = atob(String(b64 || "").replace(/\s+/g, ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function sha1Fallback(bytes) {
  const len = bytes.length;
  const bits = len * 8;
  const total = Math.ceil((len + 9) / 64) * 64;
  const buf = new Uint8Array(total);
  buf.set(bytes);
  buf[len] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(total - 8, Math.floor(bits / 0x100000000), false);
  dv.setUint32(total - 4, bits >>> 0, false);

  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;
  const w = new Uint32Array(80);

  for (let i = 0; i < total; i += 64) {
    for (let j = 0; j < 16; j++) w[j] = dv.getUint32(i + j * 4, false);
    for (let j = 16; j < 80; j++) {
      const n = w[j - 3] ^ w[j - 8] ^ w[j - 14] ^ w[j - 16];
      w[j] = ((n << 1) | (n >>> 31)) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4;
    for (let j = 0; j < 80; j++) {
      let f, k;
      if (j < 20) { f = (b & c) | (~b & d); k = 0x5a827999; }
      else if (j < 40) { f = b ^ c ^ d; k = 0x6ed9eba1; }
      else if (j < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8f1bbcdc; }
      else { f = b ^ c ^ d; k = 0xca62c1d6; }
      const t = (((a << 5) | (a >>> 27)) + f + e + k + w[j]) >>> 0;
      e = d; d = c; c = ((b << 30) | (b >>> 2)) >>> 0; b = a; a = t;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
  }
  return [h0, h1, h2, h3, h4].map((v) => v.toString(16).padStart(8, "0")).join("");
}

async function gitBlobSha(bytes) {
  const head = encoder.encode(`blob ${bytes.length}\0`);
  const all = new Uint8Array(head.length + bytes.length);
  all.set(head, 0);
  all.set(bytes, head.length);
  if (globalThis.crypto && globalThis.crypto.subtle && globalThis.crypto.subtle.digest) {
    try {
      const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-1", all));
      let hex = "";
      for (let i = 0; i < digest.length; i++) hex += digest[i].toString(16).padStart(2, "0");
      return hex;
    } catch (_) {}
  }
  return sha1Fallback(all);
}

// ─────────────────────────────────────────────
//  Front Matter、字数与摘要工具
// ─────────────────────────────────────────────

function unquote(val) {
  const s = String(val || "").trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    const inner = s.slice(1, -1);
    return s.startsWith('"') ? inner.replace(/\\"/g, '"').replace(/\\\\/g, "\\") : inner.replace(/''/g, "'");
  }
  return s;
}

function quote(val) {
  return `"${String(val || "").replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function parseFrontMatter(raw) {
  const text = toLF(raw);
  const m = text.match(/^---\n([\s\S]*?)\n---(?:\n([\s\S]*))?$/);
  if (!m) return { meta: {}, body: text };

  const meta = {};
  let listKey = null;
  for (const line of m[1].split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const lm = line.match(/^\s+-\s+(.*)$/);
    if (lm && listKey) {
      meta[listKey].push(unquote(lm[1]));
      continue;
    }
    listKey = null;
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    const [, k, vRaw] = kv;
    const v = vRaw.trim();
    if (!v) {
      if (k === "tags" || k === "aliases" || k === "categories") {
        meta[k] = [];
        listKey = k;
      } else meta[k] = "";
    } else if (v.startsWith("[") && v.endsWith("]")) {
      const inner = v.slice(1, -1).trim();
      meta[k] = inner ? inner.split(",").map(unquote).filter(Boolean) : [];
    } else {
      meta[k] = unquote(v);
    }
  }
  if (typeof meta.tags === "string") {
    meta.tags = meta.tags.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean);
  } else if (!Array.isArray(meta.tags)) {
    meta.tags = [];
  }
  return { meta, body: m[2] !== undefined ? m[2] : "" };
}

function buildMarkdown(meta, body) {
  const lines = ["---", `title: ${quote(meta.title || "")}`];
  if (meta.date) lines.push(`date: ${meta.date}`);
  if (meta.category) lines.push(`category: ${meta.category}`);
  const tags = Array.isArray(meta.tags) ? meta.tags.map((t) => String(t).trim()).filter(Boolean) : [];
  if (tags.length) lines.push(`tags: [${tags.map((t) => (/[,\[\]:#"']/.test(t) ? quote(t) : t)).join(", ")}]`);
  if (meta.description && String(meta.description).trim()) {
    lines.push(`description: ${quote(String(meta.description).trim())}`);
  }
  const skip = new Set(["title", "date", "category", "tags", "description"]);
  for (const [k, v] of Object.entries(meta)) {
    if (skip.has(k) || v === undefined || v === null || v === "") continue;
    if (Array.isArray(v)) {
      if (v.length) lines.push(`${k}: [${v.map(quote).join(", ")}]`);
    } else if (typeof v === "boolean" || typeof v === "number") {
      lines.push(`${k}: ${v}`);
    } else {
      lines.push(`${k}: ${quote(v)}`);
    }
  }
  lines.push("---");
  const cleanBody = toLF(body || "").replace(/^\n+/, "");
  return cleanBody ? `${lines.join("\n")}\n\n${cleanBody}` : `${lines.join("\n")}\n\n`;
}

function shortDate(dateStr, mtime) {
  const m = String(dateStr || "").match(/^(\d{4}-\d{2}-\d{2})/);
  if (m) return m[1];
  const d = new Date(mtime || Date.now());
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function toTimestamp(dateStr, mtime) {
  if (!dateStr) return mtime || 0;
  const iso = String(dateStr)
    .trim()
    .replace(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}(?::\d{2})?)\s*([+-]\d{2}):?(\d{2})?$/, (_, d, t, h, m) => `${d}T${t}${h}:${m || "00"}`);
  const ts = Date.parse(iso);
  return Number.isNaN(ts) ? (Date.parse(dateStr) || mtime || 0) : ts;
}

function parseFileName(basename, published) {
  if (published) {
    const m = basename.match(/^(\d{4}-\d{2}-\d{2})-(.+)$/);
    if (m) return { datePrefix: m[1], slug: m[2] };
  }
  return { datePrefix: "", slug: basename };
}

function countWords(markdownBody) {
  const clean = String(markdownBody || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/%%[\s\S]*?%%/g, " ")
    .replace(/!\[\[[^\]]*\]\]/g, " ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[#>*_`~|:-]/g, " ");
  const cjk = (clean.match(/[\u4e00-\u9fa5]/g) || []).length;
  const latin = (clean.replace(/[\u4e00-\u9fa5]/g, " ").match(/[A-Za-z0-9]+/g) || []).length;
  return cjk + latin;
}

function formatNum(n) {
  if (n >= 10000) return `${(n / 10000).toFixed(1)}w`;
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function extractExcerpt(description, body) {
  if (description && String(description).trim()) return String(description).trim();
  const lines = toLF(body || "").split("\n");
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("#") || line.startsWith("```") || line.startsWith("$$") || line.startsWith(">") || line.startsWith("{:") || line.startsWith("![[") || line.startsWith("![")) {
      continue;
    }
    const clean = line
      .replace(/%%[\s\S]*?%%/g, "")
      .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
      .replace(/\[\[([^\]]+)\]\]/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/[*_`~=]/g, "")
      .trim();
    if (clean.length >= 6) return clean.slice(0, 120);
  }
  return "";
}

function extractImages(body) {
  const set = new Set();
  const s = String(body || "");
  let m;
  const wiki = /!\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g;
  while ((m = wiki.exec(s)) !== null) if (m[1].trim()) set.add(m[1].trim());
  const md = /!\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  while ((m = md.exec(s)) !== null) {
    const t = m[1].trim();
    if (t && !/^https?:\/\//i.test(t) && !t.startsWith("data:")) {
      set.add(decodeURIComponent(t.replace(/^\/+/, "")));
    }
  }
  return Array.from(set);
}

function buildPostUrl(owner, category, dateStr, slug) {
  const year = (String(dateStr || "").match(/^(\d{4})/) || ["", String(new Date().getFullYear())])[1];
  const cat = category || "notes";
  return `https://${owner}.github.io/${cat}/${year}/${slug}/`;
}

function compareSemver(a, b) {
  const pa = String(a || "0.0.0").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = String(b || "0.0.0").split(".").map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

async function copyTextSafe(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (_) {}
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "-9999px";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch (_) {
    return false;
  }
}

// ─────────────────────────────────────────────
//  GitHub REST API
// ─────────────────────────────────────────────

class GitHubAPI {
  constructor(plugin) {
    this.plugin = plugin;
  }

  async req(method, urlPath, body) {
    const token = this.plugin.getToken();
    if (!token) throw new Error("请先连接 GitHub Token");
    const opts = {
      url: `https://api.github.com${urlPath}`,
      method,
      headers: {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        Authorization: `Bearer ${token}`,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      throw: false,
    };
    if (body !== undefined) opts.body = JSON.stringify(body);
    const res = await requestUrl(opts);
    if (res.status >= 200 && res.status < 300) return res.json;
    const msg = (res.json && res.json.message) || "";
    if (res.status === 401) throw new Error("Token 无效或已过期");
    if (res.status === 403) throw new Error(`权限不足 ${msg}`);
    if (res.status === 409) throw new Error("版本冲突，请先点「同步」");
    throw new Error(`GitHub ${res.status}${msg ? ": " + msg : ""}`);
  }

  async reqPublicOrAuth(method, urlPath, body) {
    const token = this.plugin.getToken();
    const headers = {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    const opts = {
      url: `https://api.github.com${urlPath}`,
      method,
      headers,
      throw: false,
    };
    if (body !== undefined) opts.body = JSON.stringify(body);
    const res = await requestUrl(opts);
    if (res.status >= 200 && res.status < 300) return res.json;
    const msg = (res.json && res.json.message) || "";
    if (res.status === 401) throw new Error("Token 无效或已过期");
    if (res.status === 403) throw new Error(`权限不足或请求受限 ${msg}`);
    if (res.status === 404) throw new Error(`未找到远程文件（404）`);
    if (res.status === 409) throw new Error("版本冲突，请先点「同步」");
    throw new Error(`GitHub ${res.status}${msg ? ": " + msg : ""}`);
  }

  async loadTombstones() {
    const { owner, repo, branch } = this.plugin.settings;
    try {
      const data = await this.reqPublicOrAuth(
        "GET",
        `/repos/${owner}/${repo}/contents/${encodeGHPath(TOMBSTONES_PATH)}?ref=${encodeURIComponent(branch)}`
      );
      let text = "";
      if (data.content && data.encoding === "base64") {
        text = decoder.decode(base64ToBytes(data.content));
      } else if (data.sha) {
        const blob = await this.reqPublicOrAuth("GET", `/repos/${owner}/${repo}/git/blobs/${data.sha}`);
        text = decoder.decode(base64ToBytes(blob.content));
      }
      const parsed = JSON.parse(text || "{}");
      return {
        deleted: parsed && parsed.deleted && typeof parsed.deleted === "object" ? parsed.deleted : {},
        sha: data.sha || null,
      };
    } catch (e) {
      // 文件尚未创建时返回空记录
      return { deleted: {}, sha: null };
    }
  }

  async saveTombstones(deletedMap, existingSha) {
    const now = Date.now();
    const pruned = {};
    for (const [k, v] of Object.entries(deletedMap || {})) {
      const at = typeof v === "number" ? v : (v && v.at) || now;
      if (now - at <= TOMBSTONE_TTL_MS) {
        pruned[k] = typeof v === "object" && v !== null ? { at, sha: v.sha || "" } : { at, sha: "" };
      }
    }
    const payload = JSON.stringify({ deleted: pruned }, null, 2) + "\n";
    return this.upload(
      TOMBSTONES_PATH,
      bytesToBase64(encoder.encode(payload)),
      "sync: update deletion tombstones",
      existingSha || undefined
    );
  }

  async getRemoteFileSha(filePath) {
    const { owner, repo, branch } = this.plugin.settings;
    try {
      const data = await this.req(
        "GET",
        `/repos/${owner}/${repo}/contents/${encodeGHPath(filePath)}?ref=${encodeURIComponent(branch)}`
      );
      return data && data.sha ? data.sha : null;
    } catch (_) {
      return null;
    }
  }

  async downloadPluginFile(fileName) {
    const { owner, repo, branch } = this.plugin.settings;
    const filePath = `${PLUGIN_DIR}/${fileName}`;
    const data = await this.reqPublicOrAuth(
      "GET",
      `/repos/${owner}/${repo}/contents/${encodeGHPath(filePath)}?ref=${encodeURIComponent(branch)}`
    );
    if (data.content && data.encoding === "base64") {
      return { text: toLF(decoder.decode(base64ToBytes(data.content))), sha: data.sha };
    }
    const blob = await this.reqPublicOrAuth("GET", `/repos/${owner}/${repo}/git/blobs/${data.sha}`);
    return { text: toLF(decoder.decode(base64ToBytes(blob.content))), sha: data.sha };
  }

  async checkRepo() {
    const { owner, repo } = this.plugin.settings;
    return this.req("GET", `/repos/${owner}/${repo}`);
  }

  async listRemote() {
    const { owner, repo, branch, postsFolder, draftsFolder, imagesFolder } = this.plugin.settings;
    const ref = await this.req("GET", `/repos/${owner}/${repo}/git/ref/heads/${encodeGHPath(branch)}`);
    const tree = await this.req("GET", `/repos/${owner}/${repo}/git/trees/${ref.object.sha}?recursive=1`);
    const prefixes = [`${postsFolder}/`, `${draftsFolder}/`, `${imagesFolder}/`];
    const map = {};
    for (const item of tree.tree || []) {
      if (item.type !== "blob") continue;
      if (!prefixes.some((p) => item.path.startsWith(p))) continue;
      if (isIgnored(item.path)) continue;
      map[item.path] = item.sha;
    }
    return map;
  }

  async download(filePath) {
    const { owner, repo, branch } = this.plugin.settings;
    const data = await this.req("GET", `/repos/${owner}/${repo}/contents/${encodeGHPath(filePath)}?ref=${encodeURIComponent(branch)}`);
    if (data.content && data.encoding === "base64") {
      return { bytes: base64ToBytes(data.content), sha: data.sha };
    }
    const blob = await this.req("GET", `/repos/${owner}/${repo}/git/blobs/${data.sha}`);
    return { bytes: base64ToBytes(blob.content), sha: data.sha };
  }

  async upload(filePath, base64, message, sha) {
    const { owner, repo, branch } = this.plugin.settings;
    const payload = { message, content: base64, branch };
    if (sha) payload.sha = sha;
    const data = await this.req("PUT", `/repos/${owner}/${repo}/contents/${encodeGHPath(filePath)}`, payload);
    return data.content.sha;
  }

  async remove(filePath, sha, message) {
    const { owner, repo, branch } = this.plugin.settings;
    await this.req("DELETE", `/repos/${owner}/${repo}/contents/${encodeGHPath(filePath)}`, {
      message,
      sha,
      branch,
    });
  }
}

// ─────────────────────────────────────────────
//  弹窗：新建 / 编辑文章信息（完整字段 + 标签补全 + 网址预览）
// ─────────────────────────────────────────────

class PostModal extends Modal {
  constructor(app, plugin, opts) {
    super(app);
    this.plugin = plugin;
    this.mode = opts.mode; // create | edit
    this.post = opts.post || null;
    this.allTags = opts.allTags || [];
    this.onSubmit = opts.onSubmit;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", {
      text: this.mode === "create" ? "新建博客文章" : "编辑文章信息",
      cls: "mb-modal-title",
    });

    const now = nowInfo();
    const p = this.post || {};
    const form = contentEl.createDiv({ cls: "mb-form" });

    // 标题
    const fTitle = form.createDiv({ cls: "mb-field" });
    fTitle.createEl("label", { text: "文章标题 *" });
    const titleInput = fTitle.createEl("input", {
      type: "text",
      placeholder: "例如：集合论里的康托尔定理",
      value: p.title || "",
    });

    // 分类 + 状态
    const row1 = form.createDiv({ cls: "mb-two-col" });
    const fCat = row1.createDiv({ cls: "mb-field" });
    fCat.createEl("label", { text: "栏目分类" });
    const catSel = fCat.createEl("select");
    for (const c of CATEGORIES) {
      const opt = catSel.createEl("option", { value: c.id, text: `${c.name} (${c.id})` });
      if ((p.category || this.plugin.settings.defaultCategory) === c.id) opt.selected = true;
    }

    const fStatus = row1.createDiv({ cls: "mb-field" });
    fStatus.createEl("label", { text: "状态" });
    const statusSel = fStatus.createEl("select");
    const optPub = statusSel.createEl("option", { value: "published", text: "已发布 (_posts/)" });
    const optDraft = statusSel.createEl("option", { value: "draft", text: "草稿箱 (_drafts/)" });
    if ((p.status || this.plugin.settings.defaultStatus) === "draft") optDraft.selected = true;
    else optPub.selected = true;

    // 日期 + 短名
    const row2 = form.createDiv({ cls: "mb-two-col" });
    const fDate = row2.createDiv({ cls: "mb-field" });
    fDate.createEl("label", { text: "日期时间" });
    const dateInput = fDate.createEl("input", {
      type: "text",
      value: p.date || now.full,
    });

    const fSlug = row2.createDiv({ cls: "mb-field" });
    fSlug.createEl("label", { text: "网址短名（留空自动生成）" });
    const slugInput = fSlug.createEl("input", {
      type: "text",
      placeholder: p.slug || "如 cantor-theorem",
      value: p.slug || "",
    });

    // 网址实时预览
    const urlPreview = form.createDiv({ cls: "mb-url-preview" });
    const updatePreview = () => {
      const st = statusSel.value;
      const slug = sanitizeSlug(slugInput.value, p.slug || (st === "published" ? `post-${now.stamp}` : `draft-${now.draftStamp}`));
      if (st === "draft") {
        urlPreview.setText(`草稿路径：_drafts/${slug}.md（不会发布到线上）`);
      } else {
        urlPreview.setText(`线上网址：${buildPostUrl(this.plugin.settings.owner, catSel.value, dateInput.value, slug)}`);
      }
    };
    updatePreview();
    catSel.onchange = updatePreview;
    statusSel.onchange = updatePreview;
    dateInput.oninput = updatePreview;
    slugInput.oninput = updatePreview;

    // 标签 + 已有标签一键点击
    const fTags = form.createDiv({ cls: "mb-field" });
    fTags.createEl("label", { text: "标签（逗号分隔，可选）" });
    const tagsInput = fTags.createEl("input", {
      type: "text",
      placeholder: "例如：集合论, 证明",
      value: Array.isArray(p.tags) ? p.tags.join(", ") : "",
    });
    if (this.allTags.length) {
      const suggest = fTags.createDiv({ cls: "mb-tag-suggest" });
      for (const tg of this.allTags.slice(0, 12)) {
        const chip = suggest.createEl("button", { type: "button", text: `+ ${tg}` });
        chip.onclick = () => {
          const cur = tagsInput.value.split(/[,，]+/).map((s) => s.trim()).filter(Boolean);
          if (!cur.includes(tg)) cur.push(tg);
          tagsInput.value = cur.join(", ");
        };
      }
    }

    // 摘要
    const fDesc = form.createDiv({ cls: "mb-field" });
    fDesc.createEl("label", { text: "摘要（可选，留空自动提取首段）" });
    const descInput = fDesc.createEl("textarea", {
      rows: 2,
      placeholder: "显示在博客列表与分享卡片中…",
    });
    descInput.value = p.description || "";

    // 按钮
    const btns = form.createDiv({ cls: "mb-modal-btns" });
    const cancelBtn = btns.createEl("button", { text: "取消", cls: "mb-btn" });
    cancelBtn.onclick = () => this.close();
    const okBtn = btns.createEl("button", {
      text: this.mode === "create" ? "创建并开始写作" : "保存修改",
      cls: "mb-btn mb-btn-primary",
    });

    const submit = async () => {
      const title = titleInput.value.trim();
      if (!title) {
        new Notice("请输入文章标题");
        titleInput.focus();
        return;
      }
      okBtn.disabled = true;
      try {
        const status = statusSel.value;
        const fallback = status === "published" ? `post-${now.stamp}` : `draft-${now.draftStamp}`;
        await this.onSubmit({
          title,
          category: catSel.value,
          status,
          slug: sanitizeSlug(slugInput.value, p.slug || fallback),
          date: dateInput.value.trim() || now.full,
          tags: tagsInput.value.split(/[,，]+/).map((s) => s.trim()).filter(Boolean),
          description: descInput.value.trim(),
        });
        this.close();
      } catch (e) {
        new Notice(`失败：${e.message}`);
        okBtn.disabled = false;
      }
    };

    okBtn.onclick = submit;
    titleInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        submit();
      }
    });
    setTimeout(() => titleInput.focus(), 40);
  }

  onClose() {
    this.contentEl.empty();
  }
}

class CalloutModal extends Modal {
  constructor(app, onPick) {
    super(app);
    this.onPick = onPick;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", { text: "插入定义 / 定理 / 证明", cls: "mb-modal-title" });
    const grid = contentEl.createDiv({ cls: "mb-callout-grid" });
    for (const item of CALLOUT_BLOCKS) {
      const btn = grid.createEl("button", { cls: "mb-callout-item" });
      btn.createEl("strong", { text: item.label });
      btn.createEl("span", { text: item.desc });
      btn.onclick = () => {
        this.onPick(item);
        this.close();
      };
    }
  }

  onClose() {
    this.contentEl.empty();
  }
}

class DeleteModal extends Modal {
  constructor(app, post, hasRemote, hasToken, onConfirm) {
    super(app);
    this.post = post;
    this.hasRemote = hasRemote;
    this.hasToken = hasToken;
    this.onConfirm = onConfirm;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", { text: "删除文章", cls: "mb-modal-title" });
    contentEl.createEl("p", { text: `确定要删除《${this.post.title}》吗？本地文件将移入回收站。` });
    contentEl.createEl("div", { text: this.post.path, cls: "mb-hint" });

    let delRemote = this.hasRemote;
    if (this.hasRemote) {
      const row = contentEl.createDiv({ cls: "mb-check" });
      row.style.marginTop = "12px";
      const cb = row.createEl("input", { type: "checkbox" });
      cb.checked = true;
      cb.id = "mb-del-r";
      cb.onchange = () => (delRemote = cb.checked);
      const lbl = row.createEl("label", {
        text: this.hasToken ? "同时从 GitHub 远程删除" : "标记为同步时从 GitHub 删除",
      });
      lbl.htmlFor = "mb-del-r";
    }

    const btns = contentEl.createDiv({ cls: "mb-modal-btns" });
    btns.createEl("button", { text: "取消", cls: "mb-btn" }).onclick = () => this.close();
    const ok = btns.createEl("button", { text: "确认删除", cls: "mb-btn mb-btn-primary" });
    ok.onclick = async () => {
      ok.disabled = true;
      try {
        await this.onConfirm(delRemote);
        this.close();
      } catch (e) {
        new Notice(`删除失败：${e.message}`);
        ok.disabled = false;
      }
    };
  }

  onClose() {
    this.contentEl.empty();
  }
}

class TokenModal extends Modal {
  constructor(app, plugin, onSaved) {
    super(app);
    this.plugin = plugin;
    this.onSaved = onSaved;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", { text: "连接 GitHub", cls: "mb-modal-title" });

    const hint = contentEl.createEl("p", { cls: "mb-hint" });
    hint.appendText("填入 GitHub Token 后，电脑与 iOS 手机均可一键同步文章与图片。Token 仅保存在当前设备本地，绝不会写入仓库。 ");
    const link = hint.createEl("a", {
      text: "前往 GitHub 创建 Token ↗",
      href: "https://github.com/settings/tokens/new?description=mathlrz-blog&scopes=repo",
    });
    link.setAttr("target", "_blank");

    const f = contentEl.createDiv({ cls: "mb-field" });
    f.style.marginTop = "10px";
    f.createEl("label", { text: "Personal Access Token" });
    const input = f.createEl("input", {
      type: "password",
      placeholder: "ghp_... 或 github_pat_...",
      value: this.plugin.getToken(),
    });

    const btns = contentEl.createDiv({ cls: "mb-modal-btns" });
    btns.createEl("button", { text: "取消", cls: "mb-btn" }).onclick = () => this.close();
    const save = btns.createEl("button", { text: "保存并验证", cls: "mb-btn mb-btn-primary" });
    save.onclick = async () => {
      const val = input.value.trim();
      if (!val) {
        this.plugin.setToken("");
        new Notice("已清除 Token");
        this.close();
        if (this.onSaved) this.onSaved();
        return;
      }
      save.disabled = true;
      this.plugin.setToken(val);
      try {
        const info = await this.plugin.api.checkRepo();
        const ok = info.permissions && info.permissions.push;
        new Notice(ok ? `已连接 ${info.full_name}（可读写）` : "已连接，但该 Token 缺少写入权限");
        this.close();
        if (this.onSaved) this.onSaved();
      } catch (e) {
        new Notice(`验证失败：${e.message}`);
        save.disabled = false;
      }
    };
    setTimeout(() => input.focus(), 40);
  }

  onClose() {
    this.contentEl.empty();
  }
}

class ConflictModal extends Modal {
  constructor(app, filePath, resolve) {
    super(app);
    this.filePath = filePath;
    this.resolve = resolve;
    this.done = false;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", { text: "同步冲突", cls: "mb-modal-title" });
    contentEl.createEl("p", { text: `「${this.filePath}」在本地和 GitHub 上都有修改，请选择保留版本：` });
    const btns = contentEl.createDiv({ cls: "mb-modal-btns" });
    const pick = (v) => {
      this.done = true;
      this.resolve(v);
      this.close();
    };
    btns.createEl("button", { text: "先跳过", cls: "mb-btn" }).onclick = () => pick("skip");
    btns.createEl("button", { text: "保留远程", cls: "mb-btn" }).onclick = () => pick("remote");
    btns.createEl("button", { text: "保留本地", cls: "mb-btn mb-btn-primary" }).onclick = () => pick("local");
  }

  onClose() {
    this.contentEl.empty();
    if (!this.done) this.resolve("skip");
  }
}

// ─────────────────────────────────────────────
//  纸墨朱印主视图（完整功能 · 呼吸感排版）
// ─────────────────────────────────────────────

class BlogView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.query = "";
    this.statusFilter = "all"; // all | published | draft
    this.catFilter = "all";
    this.tagFilter = "";
    this.sortBy = "date-desc"; // date-desc | date-asc | mtime-desc | words-desc
    this.posts = [];
  }

  getViewType() {
    return VIEW_TYPE_BLOG;
  }

  getDisplayText() {
    return "我的博客";
  }

  getIcon() {
    return "feather";
  }

  async onOpen() {
    const content = this.containerEl.children[1];
    content.empty();
    const shell = content.createDiv({ cls: "mb-shell" });

    // 页眉：朱印 + 标题 + 主操作
    const header = shell.createDiv({ cls: "mb-header" });
    const brand = header.createDiv({ cls: "mb-brand" });
    brand.createDiv({ cls: "mb-seal", text: "写" });
    const brandText = brand.createDiv({ cls: "mb-brand-text" });
    brandText.createEl("h1", { text: "mathlrz", cls: "mb-title" });
    this.subtitleEl = brandText.createDiv({ cls: "mb-subtitle" });

    const headAct = header.createDiv({ cls: "mb-head-actions" });

    this.syncBtn = headAct.createEl("button", { cls: "mb-btn" });
    this.syncBtn.onclick = () => {
      if (!this.plugin.getToken()) {
        new TokenModal(this.app, this.plugin, () => this.refresh()).open();
      } else {
        this.plugin.syncAll();
      }
    };

    const newBtn = headAct.createEl("button", { cls: "mb-btn mb-btn-primary" });
    const newIco = newBtn.createSpan();
    setIcon(newIco, "plus");
    newBtn.createSpan({ text: "写新文章" });
    newBtn.onclick = () => this.plugin.openCreateModal(this.getAllTags());

    const gearBtn = headAct.createEl("button", { cls: "mb-btn mb-btn-icon" });
    gearBtn.setAttr("aria-label", "插件设置");
    setIcon(gearBtn, "settings");
    gearBtn.onclick = () => this.plugin.openSettings();

    // 温和的未连接提示
    this.connectBarEl = shell.createDiv({ cls: "mb-connect-bar" });

    // 统计卡行（4 项核心数据）
    this.statsRowEl = shell.createDiv({ cls: "mb-stats-row" });

    // 搜索 + 状态 Tab + 矿物色分类筛选
    const toolbar = shell.createDiv({ cls: "mb-toolbar" });
    const searchRow = toolbar.createDiv({ cls: "mb-search-row" });

    const searchBox = searchRow.createDiv({ cls: "mb-search-box" });
    const sIco = searchBox.createSpan({ cls: "mb-search-ico" });
    setIcon(sIco, "search");
    this.searchInput = searchBox.createEl("input", {
      type: "text",
      placeholder: "搜索标题、标签、摘要或正文…",
      cls: "mb-search-input",
      value: this.query,
    });
    this.clearBtn = searchBox.createEl("button", { cls: "mb-search-clear" });
    setIcon(this.clearBtn, "x");
    this.clearBtn.style.display = this.query ? "inline-flex" : "none";
    this.clearBtn.onclick = () => {
      this.query = "";
      this.searchInput.value = "";
      this.clearBtn.style.display = "none";
      this.renderList();
      this.searchInput.focus();
    };
    this.searchInput.addEventListener("input", () => {
      this.query = this.searchInput.value;
      this.clearBtn.style.display = this.query ? "inline-flex" : "none";
      this.renderList();
    });

    const sortSel = searchRow.createEl("select", { cls: "mb-sort-select" });
    for (const [val, label] of [
      ["date-desc", "日期最新"],
      ["date-asc", "日期最早"],
      ["mtime-desc", "最近修改"],
      ["words-desc", "字数最多"],
    ]) {
      const opt = sortSel.createEl("option", { value: val, text: label });
      if (this.sortBy === val) opt.selected = true;
    }
    sortSel.onchange = () => {
      this.sortBy = sortSel.value;
      this.renderList();
    };

    const filterBar = toolbar.createDiv({ cls: "mb-filter-bar" });
    this.statusTabsEl = filterBar.createDiv({ cls: "mb-status-tabs" });
    this.catPillsEl = filterBar.createDiv({ cls: "mb-cat-pills" });

    this.activeTagEl = shell.createDiv();

    // 文章卡片列表
    this.listEl = shell.createDiv({ cls: "mb-list" });

    // 页脚
    this.footerEl = shell.createDiv({ cls: "mb-footer" });

    await this.refresh();
  }

  getAllTags() {
    const counts = {};
    for (const p of this.posts) {
      for (const tg of p.tags || []) {
        counts[tg] = (counts[tg] || 0) + 1;
      }
    }
    return Object.entries(counts)
      .sort((a, b) => b[1] - a[1])
      .map(([tg]) => tg);
  }

  getPendingCount() {
    const dirtyPosts = this.posts.filter((p) => this.plugin.syncState(p) !== "synced").length;
    return dirtyPosts + Object.keys(this.plugin.pendingDeletes || {}).length;
  }

  async refresh() {
    if (!this.listEl) return;
    this.posts = await this.plugin.loadPosts();
    this.renderSyncBtn(false);
    this.renderConnectBar();
    this.renderStats();
    this.renderFilters();
    this.renderActiveTag();
    this.renderList();
    this.renderFooter();
  }

  setBusy(busy, label) {
    this.renderSyncBtn(busy, label);
  }

  renderSyncBtn(busy, label) {
    if (!this.syncBtn) return;
    this.syncBtn.empty();
    this.syncBtn.disabled = busy;
    this.syncBtn.toggleClass("mb-is-spinning", busy);
    const ico = this.syncBtn.createSpan();
    setIcon(ico, "refresh-cw");
    this.syncBtn.createSpan({ text: busy ? (label || "同步中") : "同步" });
    const pending = this.getPendingCount();
    if (!busy && pending > 0 && this.plugin.getToken()) {
      this.syncBtn.createSpan({ text: String(pending), cls: "mb-btn-badge" });
    }
  }

  renderConnectBar() {
    this.connectBarEl.empty();
    if (this.plugin.getToken()) {
      this.connectBarEl.style.display = "none";
      return;
    }
    this.connectBarEl.style.display = "flex";
    const left = this.connectBarEl.createDiv({ cls: "mb-connect-text" });
    const ico = left.createSpan();
    setIcon(ico, "cloud");
    left.createSpan({ text: "连接 GitHub 后即可一键推送与多端同步（电脑与 iOS 通用）" });
    const btn = this.connectBarEl.createEl("button", { text: "立即连接", cls: "mb-btn mb-btn-primary" });
    btn.style.height = "30px";
    btn.style.fontSize = "0.8em";
    btn.onclick = () => new TokenModal(this.app, this.plugin, () => this.refresh()).open();
  }

  renderStats() {
    const pub = this.posts.filter((p) => p.status === "published").length;
    const draft = this.posts.filter((p) => p.status === "draft").length;
    const totalWords = this.posts.reduce((acc, p) => acc + (p.words || 0), 0);
    const pending = this.getPendingCount();

    this.subtitleEl.setText(
      `写作工作台 · 共 ${this.posts.length} 篇${this.plugin.settings.lastSyncTime ? ` · 上次同步 ${this.plugin.settings.lastSyncTime}` : ""}`
    );

    this.statsRowEl.empty();
    for (const [num, label] of [
      [String(pub), "已发布"],
      [String(draft), "草稿箱"],
      [formatNum(totalWords), "总字数"],
      [String(pending), "待同步"],
    ]) {
      const card = this.statsRowEl.createDiv({ cls: "mb-stat-card" });
      card.createDiv({ text: num, cls: "mb-stat-num" });
      card.createDiv({ text: label, cls: "mb-stat-label" });
    }
  }

  renderFilters() {
    const pub = this.posts.filter((p) => p.status === "published").length;
    const draft = this.posts.filter((p) => p.status === "draft").length;

    this.statusTabsEl.empty();
    for (const [id, label, count] of [
      ["all", "全部", this.posts.length],
      ["published", "已发布", pub],
      ["draft", "草稿", draft],
    ]) {
      const btn = this.statusTabsEl.createEl("button", {
        cls: `mb-tab${this.statusFilter === id ? " is-active" : ""}`,
      });
      btn.createSpan({ text: label });
      btn.createSpan({ text: String(count), cls: "mb-tab-num" });
      btn.onclick = () => {
        this.statusFilter = id;
        this.renderFilters();
        this.renderList();
      };
    }

    this.catPillsEl.empty();
    const allBtn = this.catPillsEl.createEl("button", {
      text: "全部",
      cls: `mb-pill${this.catFilter === "all" ? " is-active" : ""}`,
    });
    allBtn.onclick = () => {
      this.catFilter = "all";
      this.renderFilters();
      this.renderList();
    };

    for (const c of CATEGORIES) {
      const cnt = this.posts.filter((p) => p.category === c.id).length;
      const pill = this.catPillsEl.createEl("button", {
        cls: `mb-pill${this.catFilter === c.id ? " is-active" : ""}`,
      });
      pill.setAttr("data-cat", c.id);
      pill.createSpan({ cls: "mb-pill-dot" });
      pill.createSpan({ text: cnt > 0 ? `${c.name} ${cnt}` : c.name });
      pill.onclick = () => {
        this.catFilter = this.catFilter === c.id ? "all" : c.id;
        this.renderFilters();
        this.renderList();
      };
    }
  }

  renderActiveTag() {
    this.activeTagEl.empty();
    if (!this.tagFilter) {
      this.activeTagEl.style.display = "none";
      return;
    }
    this.activeTagEl.style.display = "flex";
    const chip = this.activeTagEl.createEl("button", { cls: "mb-active-tag" });
    chip.createSpan({ text: `标签筛选：#${this.tagFilter}` });
    const x = chip.createSpan();
    setIcon(x, "x");
    chip.onclick = () => {
      this.tagFilter = "";
      this.renderActiveTag();
      this.renderList();
    };
  }

  renderList() {
    const q = this.query.trim().toLowerCase();
    const items = this.posts.filter((p) => {
      if (this.statusFilter !== "all" && p.status !== this.statusFilter) return false;
      if (this.catFilter !== "all" && p.category !== this.catFilter) return false;
      if (this.tagFilter && !(p.tags || []).includes(this.tagFilter)) return false;
      if (!q) return true;
      return [
        p.title,
        p.description,
        p.excerpt,
        this.plugin.catName(p.category),
        p.slug,
        p.path,
        (p.tags || []).join(" "),
        p.body,
      ]
        .join("\n")
        .toLowerCase()
        .includes(q);
    });

    items.sort((a, b) => {
      if (this.sortBy === "date-asc") return a.timestamp - b.timestamp;
      if (this.sortBy === "mtime-desc") return b.mtime - a.mtime;
      if (this.sortBy === "words-desc") return (b.words || 0) - (a.words || 0);
      return b.timestamp - a.timestamp;
    });

    this.listEl.empty();

    if (!items.length) {
      const empty = this.listEl.createDiv({ cls: "mb-empty" });
      empty.createDiv({
        cls: "mb-empty-title",
        text: this.posts.length ? "没有找到符合条件的文章" : "笔端尚空，静待落墨",
      });
      if (!this.posts.length) {
        const b = empty.createEl("button", { text: "写第一篇文章", cls: "mb-btn mb-btn-primary" });
        b.onclick = () => this.plugin.openCreateModal(this.getAllTags());
      } else {
        const r = empty.createEl("button", { text: "清除筛选条件", cls: "mb-btn" });
        r.onclick = () => {
          this.query = "";
          this.searchInput.value = "";
          this.clearBtn.style.display = "none";
          this.statusFilter = "all";
          this.catFilter = "all";
          this.tagFilter = "";
          this.renderFilters();
          this.renderActiveTag();
          this.renderList();
        };
      }
      return;
    }

    for (const post of items) {
      const card = this.listEl.createDiv({ cls: "mb-card" });
      card.setAttr("data-cat", post.category || "notes");

      // 顶部元信息
      const meta = card.createDiv({ cls: "mb-card-meta" });
      if (post.category) {
        const catEl = meta.createSpan({ cls: "mb-cat-label" });
        catEl.createSpan({ cls: "mb-cat-dot" });
        catEl.createSpan({ text: this.plugin.catName(post.category) });
      }
      meta.createSpan({ text: shortDate(post.date, post.mtime) });
      meta.createSpan({
        text: post.status === "published" ? "已发布" : "草稿",
        cls: `mb-status-pill ${post.status === "published" ? "mb-status-published" : "mb-status-draft"}`,
      });
      const readMin = Math.max(1, Math.ceil((post.words || 0) / 300));
      meta.createSpan({ text: `${formatNum(post.words || 0)} 字 · ${readMin} 分钟` });

      const st = this.plugin.syncState(post);
      const syncChip = meta.createSpan({ cls: `mb-sync-chip mb-sync-${st}` });
      syncChip.createSpan({ cls: "mb-sync-dot" });
      syncChip.createSpan({
        text: st === "synced" ? "已同步" : st === "dirty" ? "待推送" : "未上传",
      });

      // 标题
      const titleEl = card.createEl("h2", { text: post.title, cls: "mb-card-title" });
      titleEl.onclick = () => this.plugin.openFile(post.file);

      // 摘要 / 首段预览
      if (post.excerpt) {
        const exEl = card.createDiv({ text: post.excerpt, cls: "mb-card-excerpt" });
        exEl.onclick = () => this.plugin.openFile(post.file);
      }

      // 标签
      if (post.tags && post.tags.length) {
        const tagsEl = card.createDiv({ cls: "mb-tags" });
        for (const tg of post.tags) {
          const tBtn = tagsEl.createEl("button", { text: `#${tg}`, cls: "mb-tag" });
          tBtn.onclick = () => {
            this.tagFilter = this.tagFilter === tg ? "" : tg;
            this.renderActiveTag();
            this.renderList();
          };
        }
      }

      // 底部操作栏（功能齐全、图标精致）
      const foot = card.createDiv({ cls: "mb-card-foot" });
      const acts = foot.createDiv({ cls: "mb-card-actions" });

      const mkAct = (icon, label, cls, onClick) => {
        const b = acts.createEl("button", { cls: `mb-act ${cls || ""}` });
        const i = b.createSpan();
        setIcon(i, icon);
        b.createSpan({ text: label });
        b.onclick = onClick;
        return b;
      };

      mkAct("pencil", "编辑", "", () => this.plugin.openFile(post.file));
      mkAct("sliders-horizontal", "信息", "", () => this.plugin.openEditModal(post, this.getAllTags()));

      if (post.status === "draft") {
        mkAct("send", "发布", "mb-act-accent", () => this.plugin.toggleStatus(post, "published"));
      } else {
        mkAct("archive", "转草稿", "", () => this.plugin.toggleStatus(post, "draft"));
      }

      const pushBtn = mkAct("upload-cloud", "推送", "", async () => {
        pushBtn.disabled = true;
        try {
          await this.plugin.pushOne(post.file);
        } finally {
          pushBtn.disabled = false;
        }
      });

      if (post.status === "published") {
        const postUrl = buildPostUrl(this.plugin.settings.owner, post.category, post.date, post.slug);
        mkAct("link", "链接", "", async () => {
          const ok = await copyTextSafe(postUrl);
          new Notice(ok ? "已复制文章网址" : postUrl);
        });
      }

      mkAct("trash-2", "删除", "mb-act-danger", () => this.plugin.openDeleteModal(post));

      foot.createSpan({
        text: post.path,
        cls: "mb-card-slug",
      });
    }
  }

  renderFooter() {
    this.footerEl.empty();
    const left = this.footerEl.createDiv({ cls: "mb-footer-links" });
    const calloutBtn = left.createEl("button", { cls: "mb-text-link" });
    const cIco = calloutBtn.createSpan();
    setIcon(cIco, "sparkles");
    calloutBtn.createSpan({
      text: Platform.isMobile
        ? "插入定义 / 定理 / 证明块"
        : "快捷键：Alt+N 新建 · Alt+P 推送 · Alt+S 同步 · Alt+T 定理块",
    });
    calloutBtn.onclick = () => this.plugin.openCalloutModal();

    const right = this.footerEl.createDiv({ cls: "mb-footer-links" });
    const verBtn = right.createEl("button", { text: `v${PLUGIN_VERSION} · 检查更新`, cls: "mb-text-link" });
    verBtn.onclick = async () => {
      verBtn.disabled = true;
      try {
        await this.plugin.checkAndOfferPluginUpdate({ silent: false });
      } finally {
        verBtn.disabled = false;
      }
    };
    if (this.plugin.getToken()) {
      const tkBtn = right.createEl("button", { text: "GitHub 设置", cls: "mb-text-link" });
      tkBtn.onclick = () => new TokenModal(this.app, this.plugin, () => this.refresh()).open();
    }
    const site = right.createEl("a", {
      href: `https://${this.plugin.settings.owner}.github.io`,
      cls: "mb-text-link",
    });
    site.createSpan({ text: "访问线上博客" });
    const eIco = site.createSpan();
    setIcon(eIco, "arrow-up-right");
    site.setAttr("target", "_blank");
  }
}

// ─────────────────────────────────────────────
//  设置页
// ─────────────────────────────────────────────

class BlogSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl("h2", { text: "mathlrz 博客设置" });

    new Setting(containerEl)
      .setName("GitHub Token")
      .setDesc("仅存当前设备本地，不写入文章库或仓库。电脑与 iOS 各自填一次即可。")
      .addText((text) => {
        text.inputEl.type = "password";
        text.setPlaceholder("ghp_... 或 github_pat_...")
          .setValue(this.plugin.getToken())
          .onChange(async (v) => {
            this.plugin.setToken(v.trim());
            await this.plugin.refreshViews();
          });
      })
      .addButton((btn) =>
        btn.setButtonText("测试连接").setCta().onClick(async () => {
          btn.setDisabled(true);
          try {
            const info = await this.plugin.api.checkRepo();
            new Notice(
              info.permissions && info.permissions.push
                ? `连接正常：${info.full_name}（可推送）`
                : "已连接，但缺少写入权限"
            );
          } catch (e) {
            new Notice(e.message);
          } finally {
            btn.setDisabled(false);
          }
        })
      );

    new Setting(containerEl)
      .setName("默认文章分类")
      .addDropdown((dd) => {
        for (const c of CATEGORIES) dd.addOption(c.id, c.name);
        dd.setValue(this.plugin.settings.defaultCategory).onChange(async (v) => {
          this.plugin.settings.defaultCategory = v;
          await this.plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName("新建文章默认状态")
      .addDropdown((dd) => {
        dd.addOption("published", "已发布 (_posts/)")
          .addOption("draft", "草稿箱 (_drafts/)")
          .setValue(this.plugin.settings.defaultStatus)
          .onChange(async (v) => {
            this.plugin.settings.defaultStatus = v;
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("启动时打开博客面板")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.openOnStartup).onChange(async (v) => {
          this.plugin.settings.openOnStartup = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("启动时自动同步 GitHub")
      .setDesc("已配置 Token 时，每次打开自动拉取与推送最新文章和图片。")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.autoSyncOnStartup).onChange(async (v) => {
          this.plugin.settings.autoSyncOnStartup = v;
          await this.plugin.saveSettings();
        })
      );

    containerEl.createEl("h3", { text: "仓库信息" });
    new Setting(containerEl).setName("GitHub 用户名").addText((t) =>
      t.setValue(this.plugin.settings.owner).onChange(async (v) => {
        this.plugin.settings.owner = v.trim() || DEFAULT_SETTINGS.owner;
        await this.plugin.saveSettings();
      })
    );
    new Setting(containerEl).setName("仓库名").addText((t) =>
      t.setValue(this.plugin.settings.repo).onChange(async (v) => {
        this.plugin.settings.repo = v.trim() || DEFAULT_SETTINGS.repo;
        await this.plugin.saveSettings();
      })
    );
    new Setting(containerEl).setName("分支").addText((t) =>
      t.setValue(this.plugin.settings.branch).onChange(async (v) => {
        this.plugin.settings.branch = v.trim() || DEFAULT_SETTINGS.branch;
        await this.plugin.saveSettings();
      })
    );

    containerEl.createEl("h3", { text: `插件多端同步（当前 v${PLUGIN_VERSION}）` });
    new Setting(containerEl)
      .setName("自动检查插件更新")
      .setDesc("每次同步文章时顺便对比 GitHub 上的插件版本，方便电脑与 iPhone 自动保持一致（不会影响你的本地 Token）。")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.autoCheckPluginUpdate).onChange(async (v) => {
          this.plugin.settings.autoCheckPluginUpdate = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("从 GitHub 更新插件到本机")
      .setDesc("拉取仓库 .obsidian/plugins/mathlrz-blog/ 下的最新代码并覆盖本机插件文件（iOS 同样可用），更新后重启 Obsidian 生效。")
      .addButton((btn) =>
        btn.setButtonText("立即更新").setCta().onClick(async () => {
          btn.setDisabled(true);
          btn.setButtonText("更新中…");
          try {
            await this.plugin.updatePluginFromGitHub();
          } finally {
            btn.setDisabled(false);
            btn.setButtonText("立即更新");
          }
        })
      );

    if (!Platform.isMobile) {
      new Setting(containerEl)
        .setName("推送本机插件到 GitHub")
        .setDesc("（仅桌面端）当你修改了本机插件代码后，一键上传到 GitHub，随后 iPhone 点「立即更新」即可同步。")
        .addButton((btn) =>
          btn.setButtonText("上传插件").onClick(async () => {
            btn.setDisabled(true);
            btn.setButtonText("上传中…");
            try {
              await this.plugin.pushPluginToGitHub();
            } finally {
              btn.setDisabled(false);
              btn.setButtonText("上传插件");
            }
          })
        );
    }
  }
}

// ─────────────────────────────────────────────
//  主插件类
// ─────────────────────────────────────────────

module.exports = class MathlrzBlogPlugin extends Plugin {
  async onload() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, this.loadLocal("settings", {}));
    this.manifestMap = this.loadLocal("manifest", {});
    this.pendingDeletes = this.loadLocal("pending-deletes", {});
    this.api = new GitHubAPI(this);
    this.busy = false;
    this.timer = null;

    this.registerView(VIEW_TYPE_BLOG, (leaf) => new BlogView(leaf, this));

    // 左侧边栏羽毛按钮（朱印点缀）
    this.addRibbonIcon("feather", "我的博客", () => this.openView());

    // 桌面底部状态栏快捷同步指示（移动端不创建）
    this.statusBarEl = !Platform.isMobile && this.addStatusBarItem ? this.addStatusBarItem() : null;
    if (this.statusBarEl) {
      this.statusBarEl.style.cursor = "pointer";
      this.statusBarEl.onclick = () => {
        const f = this.app.workspace.getActiveFile();
        if (f && this.isPostPath(f.path)) this.pushOne(f);
        else this.openView();
      };
    }

    this.addCommand({
      id: "open-manager",
      name: "打开我的博客面板",
      callback: () => this.openView(),
    });
    this.addCommand({
      id: "new-post",
      name: "新建博客文章",
      callback: () => this.openCreateModal(),
    });
    this.addCommand({
      id: "push-current",
      name: "推送当前文章到 GitHub",
      callback: async () => {
        const f = this.app.workspace.getActiveFile();
        if (f && this.isPostPath(f.path)) await this.pushOne(f);
        else await this.syncAll();
      },
    });
    this.addCommand({
      id: "sync-all",
      name: "双向同步全部文章与图片",
      callback: () => this.syncAll(),
    });
    this.addCommand({
      id: "insert-callout",
      name: "插入定义 / 定理 / 证明块",
      callback: () => this.openCalloutModal(),
    });
    this.addCommand({
      id: "update-plugin",
      name: "从 GitHub 更新插件（Win/iOS 通用）",
      callback: () => this.updatePluginFromGitHub(),
    });

    this.addSettingTab(new BlogSettingTab(this.app, this));

    const refreshIfPost = (f) => {
      if (f && f.path && this.isPostPath(f.path)) this.scheduleRefresh();
    };
    this.registerEvent(this.app.vault.on("create", refreshIfPost));
    this.registerEvent(this.app.vault.on("modify", refreshIfPost));
    this.registerEvent(this.app.vault.on("delete", refreshIfPost));
    this.registerEvent(
      this.app.vault.on("rename", (f, oldPath) => {
        if (this.isPostPath(f.path) || this.isPostPath(oldPath)) this.scheduleRefresh();
      })
    );
    this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.updateStatusBar()));

    this.app.workspace.onLayoutReady(async () => {
      this.injectSidebarButtons();
      if (this.settings.openOnStartup) await this.openView();
      this.updateStatusBar();
      if (this.settings.autoSyncOnStartup && this.getToken()) {
        await this.syncAll({ silent: true });
      }
    });
    this.registerEvent(this.app.workspace.on("layout-change", () => this.injectSidebarButtons()));
  }

  injectSidebarButtons() {
    const explorers = this.app.workspace.getLeavesOfType("file-explorer");
    for (const leaf of explorers) {
      const rootEl = leaf && leaf.view && leaf.view.containerEl;
      if (!rootEl) continue;

      // 1) 在左侧文件栏顶部按钮栏放一个朱红羽毛图标按钮
      const navBtns = rootEl.querySelector(".nav-buttons-container");
      if (navBtns && !navBtns.querySelector(".mb-sidebar-nav-btn")) {
        const iconBtn = navBtns.createDiv({
          cls: "clickable-icon nav-action-button mb-sidebar-nav-btn",
          attr: { "aria-label": "我的博客", title: "打开我的博客" },
        });
        setIcon(iconBtn, "feather");
        iconBtn.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          this.openView();
        });
      }

      // 2) 在左侧文件栏文件列表最顶部放一个醒目的「我的博客」快捷按钮（手机端侧滑打开立刻就能点）
      const filesContainer = rootEl.querySelector(".nav-files-container");
      if (filesContainer && !filesContainer.querySelector(".mb-sidebar-entry")) {
        const entryBtn = document.createElement("button");
        entryBtn.type = "button";
        entryBtn.className = "mb-sidebar-entry";
        const seal = document.createElement("span");
        seal.className = "mb-sidebar-seal";
        seal.textContent = "写";
        const label = document.createElement("span");
        label.textContent = "我的博客 · 文章管理";
        entryBtn.appendChild(seal);
        entryBtn.appendChild(label);
        entryBtn.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          this.openView();
        });
        filesContainer.prepend(entryBtn);
      }
    }
  }

  removeSidebarButtons() {
    document.querySelectorAll(".mb-sidebar-nav-btn, .mb-sidebar-entry").forEach((el) => el.remove());
  }

  onunload() {
    if (this.timer) clearTimeout(this.timer);
    this.removeSidebarButtons();
  }

  key(name) {
    const v = this.app.vault.getName ? this.app.vault.getName() : "default";
    return `mathlrz-blog:${v}:${name}`;
  }

  loadLocal(name, fallback) {
    try {
      const raw = window.localStorage.getItem(this.key(name));
      return raw ? JSON.parse(raw) : fallback;
    } catch (_) {
      return fallback;
    }
  }

  saveLocal(name, val) {
    try {
      window.localStorage.setItem(this.key(name), JSON.stringify(val));
    } catch (_) {}
  }

  getToken() {
    try {
      return window.localStorage.getItem(this.key("token")) || "";
    } catch (_) {
      return "";
    }
  }

  setToken(token) {
    try {
      if (token) window.localStorage.setItem(this.key("token"), token);
      else window.localStorage.removeItem(this.key("token"));
    } catch (_) {}
  }

  saveSync() {
    this.saveLocal("manifest", this.manifestMap);
    this.saveLocal("pending-deletes", this.pendingDeletes);
  }

  async saveSettings() {
    this.saveLocal("settings", this.settings);
    await this.refreshViews();
  }

  catName(id) {
    const c = CATEGORIES.find((x) => x.id === id);
    return c ? c.name : id || "未分类";
  }

  isPostPath(p) {
    const { postsFolder, draftsFolder } = this.settings;
    return isMd(p) && (p.startsWith(`${postsFolder}/`) || p.startsWith(`${draftsFolder}/`));
  }

  async updateStatusBar() {
    if (!this.statusBarEl) return;
    const f = this.app.workspace.getActiveFile();
    if (!f || !this.isPostPath(f.path)) {
      this.statusBarEl.setText("mathlrz");
      return;
    }
    const raw = await this.app.vault.read(f);
    const { body } = parseFrontMatter(raw);
    const sha = await gitBlobSha(encoder.encode(toLF(raw)));
    const entry = this.manifestMap[f.path];
    const st = !entry || !entry.remoteSha ? "未上传" : sha === entry.remoteSha ? "已同步" : "待推送";
    this.statusBarEl.setText(`${formatNum(countWords(body))} 字 · ${st}`);
  }

  openSettings() {
    try {
      if (this.app.setting && this.app.setting.open) {
        this.app.setting.open();
        this.app.setting.openTabById(this.manifest.id);
      }
    } catch (_) {
      new Notice("请在 Obsidian 设置 → 社区插件 → 我的博客 中配置");
    }
  }

  async ensureAdapterFolder(folderPath) {
    const parts = normalizePath(folderPath).split("/").filter(Boolean);
    let cur = "";
    for (const part of parts) {
      cur = cur ? `${cur}/${part}` : part;
      try {
        if (!(await this.app.vault.adapter.exists(cur))) {
          await this.app.vault.adapter.mkdir(cur);
        }
      } catch (_) {}
    }
  }

  async checkAndOfferPluginUpdate(opts = {}) {
    try {
      const remoteManifestRes = await this.api.downloadPluginFile("manifest.json");
      const remoteManifest = JSON.parse(remoteManifestRes.text);
      const remoteVer = remoteManifest.version || "0.0.0";
      if (compareSemver(remoteVer, PLUGIN_VERSION) > 0) {
        new Notice(`发现插件新版本 v${remoteVer}（当前 v${PLUGIN_VERSION}），在「设置 → 立即更新」同步`, 7000);
        return { hasUpdate: true, remoteVersion: remoteVer };
      }
      if (!opts.silent) {
        new Notice(`当前已是最新版本 v${PLUGIN_VERSION}`);
      }
      return { hasUpdate: false, remoteVersion: remoteVer };
    } catch (e) {
      if (!opts.silent) {
        new Notice(`检查更新失败：${e.message}`);
      }
      return { hasUpdate: false, error: e.message };
    }
  }

  async updatePluginFromGitHub() {
    try {
      const dir = (this.manifest && this.manifest.dir) ? normalizePath(this.manifest.dir) : PLUGIN_DIR;
      await this.ensureAdapterFolder(dir);
      const remoteManifestRes = await this.api.downloadPluginFile("manifest.json");
      const remoteManifest = JSON.parse(remoteManifestRes.text);

      for (const fileName of PLUGIN_FILES) {
        const res = fileName === "manifest.json"
          ? remoteManifestRes
          : await this.api.downloadPluginFile(fileName);
        await this.app.vault.adapter.write(`${dir}/${fileName}`, res.text);
      }

      new Notice(`已更新插件到 v${remoteManifest.version}，请重启或重新加载 Obsidian 生效`, 8000);
      return remoteManifest.version;
    } catch (e) {
      new Notice(`插件更新失败：${e.message}`);
      throw e;
    }
  }

  async pushPluginToGitHub() {
    if (!this.getToken()) {
      new TokenModal(this.app, this, () => this.pushPluginToGitHub()).open();
      return;
    }
    try {
      const dir = (this.manifest && this.manifest.dir) ? normalizePath(this.manifest.dir) : PLUGIN_DIR;
      let pushed = 0;
      for (const fileName of PLUGIN_FILES) {
        const localPath = `${dir}/${fileName}`;
        const content = toLF(await this.app.vault.adapter.read(localPath));
        const bytes = encoder.encode(content);
        const localSha = await gitBlobSha(bytes);
        const remotePath = `${PLUGIN_DIR}/${fileName}`;
        let remoteSha;
        try {
          const ex = await this.api.reqPublicOrAuth(
            "GET",
            `/repos/${this.settings.owner}/${this.settings.repo}/contents/${encodeGHPath(remotePath)}?ref=${encodeURIComponent(this.settings.branch)}`
          );
          remoteSha = ex.sha;
        } catch (_) {}
        if (remoteSha === localSha) continue;
        await this.api.upload(
          remotePath,
          bytesToBase64(bytes),
          `plugin: update ${fileName} (v${PLUGIN_VERSION})`,
          remoteSha
        );
        pushed++;
      }
      new Notice(pushed ? `已上传 ${pushed} 个插件文件到 GitHub（v${PLUGIN_VERSION}）` : "GitHub 上的插件已是最新");
    } catch (e) {
      new Notice(`上传插件失败：${e.message}`);
    }
  }

  async openView() {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE_BLOG)[0];
    if (!leaf) {
      leaf = workspace.getLeaf(false);
      await leaf.setViewState({ type: VIEW_TYPE_BLOG, active: true });
    }
    workspace.revealLeaf(leaf);
    if (Platform.isMobile && workspace.leftSplit && !workspace.leftSplit.collapsed) {
      workspace.leftSplit.collapse();
    }
    if (leaf.view && leaf.view.refresh) await leaf.view.refresh();
  }

  scheduleRefresh() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.refreshViews();
      this.updateStatusBar();
    }, 200);
  }

  async refreshViews() {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_BLOG)) {
      if (leaf.view && leaf.view.refresh) await leaf.view.refresh();
    }
    this.updateStatusBar();
  }

  setViewsBusy(busy, label) {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_BLOG)) {
      if (leaf.view && leaf.view.setBusy) leaf.view.setBusy(busy, label);
    }
  }

  openCalloutModal() {
    new CalloutModal(this.app, async (item) => {
      const editor = this.app.workspace.activeEditor && this.app.workspace.activeEditor.editor;
      if (editor) {
        editor.replaceSelection(item.template);
        new Notice(`已插入「${item.label}」`);
      } else {
        try {
          await navigator.clipboard.writeText(item.template);
          new Notice(`当前未打开编辑器，已复制「${item.label}」模板`);
        } catch (_) {
          new Notice("请先打开一篇文章再插入");
        }
      }
    }).open();
  }

  async ensureFolder(p) {
    const clean = normalizePath(p);
    if (!(this.app.vault.getAbstractFileByPath(clean) instanceof TFolder)) {
      await this.app.vault.createFolder(clean);
    }
  }

  async fileSha(file) {
    if (isMd(file.path)) {
      return gitBlobSha(encoder.encode(toLF(await this.app.vault.read(file))));
    }
    return gitBlobSha(new Uint8Array(await this.app.vault.readBinary(file)));
  }

  syncState(post) {
    const entry = this.manifestMap[post.path];
    if (!entry || !entry.remoteSha) return "local";
    return post.localSha === entry.remoteSha ? "synced" : "dirty";
  }

  async loadPosts() {
    const { postsFolder, draftsFolder } = this.settings;
    const files = this.app.vault.getMarkdownFiles().filter(
      (f) => !isIgnored(f.path) && (f.path.startsWith(`${postsFolder}/`) || f.path.startsWith(`${draftsFolder}/`))
    );
    const out = [];
    for (const file of files) {
      const published = file.path.startsWith(`${postsFolder}/`);
      const raw = await this.app.vault.read(file);
      const { meta, body } = parseFrontMatter(raw);
      const { datePrefix, slug } = parseFileName(file.basename, published);
      const date = meta.date || datePrefix || "";
      out.push({
        file,
        path: file.path,
        status: published ? "published" : "draft",
        slug,
        title: meta.title || slug || file.basename,
        category: meta.category || "",
        date,
        timestamp: toTimestamp(date, file.stat.mtime),
        mtime: file.stat.mtime,
        tags: meta.tags || [],
        description: meta.description || "",
        excerpt: extractExcerpt(meta.description, body),
        words: countWords(body),
        meta,
        body,
        localSha: await gitBlobSha(encoder.encode(toLF(raw))),
      });
    }
    return out;
  }

  async openFile(file) {
    await this.app.workspace.getLeaf(false).openFile(file);
  }

  targetPath(status, dateStr, slug) {
    const { postsFolder, draftsFolder } = this.settings;
    return status === "published"
      ? normalizePath(`${postsFolder}/${shortDate(dateStr, Date.now())}-${slug}.md`)
      : normalizePath(`${draftsFolder}/${slug}.md`);
  }

  uniquePath(target, ignore) {
    if (target === ignore || !this.app.vault.getAbstractFileByPath(target)) return target;
    const dot = target.lastIndexOf(".");
    const base = dot >= 0 ? target.slice(0, dot) : target;
    const ext = dot >= 0 ? target.slice(dot) : "";
    let i = 2;
    while (this.app.vault.getAbstractFileByPath(`${base}-${i}${ext}`)) i++;
    return `${base}-${i}${ext}`;
  }

  markOldForDelete(oldPath) {
    const entry = this.manifestMap[oldPath];
    this.pendingDeletes[oldPath] = {
      sha: (entry && entry.remoteSha) || "",
      at: Date.now(),
    };
    if (entry) delete this.manifestMap[oldPath];
    this.saveSync();
  }

  normalizePendingEntry(val) {
    if (!val) return null;
    if (typeof val === "string") return { sha: val, at: Date.now() };
    return { sha: val.sha || "", at: val.at || Date.now() };
  }

  openCreateModal(allTags = []) {
    new PostModal(this.app, this, {
      mode: "create",
      allTags,
      onSubmit: async (data) => {
        const folder = data.status === "published" ? this.settings.postsFolder : this.settings.draftsFolder;
        await this.ensureFolder(folder);
        const dest = this.uniquePath(this.targetPath(data.status, data.date, data.slug), "");
        const content = buildMarkdown(
          { title: data.title, date: data.date, category: data.category, tags: data.tags, description: data.description },
          ""
        );
        const created = await this.app.vault.create(dest, content);
        await this.refreshViews();
        await this.openFile(created);
      },
    }).open();
  }

  openEditModal(post, allTags = []) {
    new PostModal(this.app, this, {
      mode: "edit",
      post,
      allTags,
      onSubmit: async (data) => {
        const folder = data.status === "published" ? this.settings.postsFolder : this.settings.draftsFolder;
        await this.ensureFolder(folder);
        const { meta, body } = parseFrontMatter(await this.app.vault.read(post.file));
        const updated = buildMarkdown(
          { ...meta, title: data.title, date: data.date, category: data.category, tags: data.tags, description: data.description },
          body
        );
        await this.app.vault.modify(post.file, updated);
        const dest = this.uniquePath(this.targetPath(data.status, data.date, data.slug), post.path);
        if (dest !== post.path) {
          this.markOldForDelete(post.path);
          await this.app.fileManager.renameFile(post.file, dest);
        }
        new Notice(`已保存《${data.title}》`);
        await this.refreshViews();
      },
    }).open();
  }

  async toggleStatus(post, nextStatus) {
    const folder = nextStatus === "published" ? this.settings.postsFolder : this.settings.draftsFolder;
    await this.ensureFolder(folder);
    const date = nextStatus === "published" ? nowInfo().full : post.date;
    const { meta, body } = parseFrontMatter(await this.app.vault.read(post.file));
    await this.app.vault.modify(post.file, buildMarkdown({ ...meta, date }, body));
    const dest = this.uniquePath(this.targetPath(nextStatus, date, post.slug), post.path);
    if (dest !== post.path) {
      this.markOldForDelete(post.path);
      await this.app.fileManager.renameFile(post.file, dest);
    }
    new Notice(nextStatus === "published" ? "已发布到本地目录，点「推送」或「同步」上线" : "已转为草稿");
    await this.refreshViews();
  }

  openDeleteModal(post) {
    const entry = this.manifestMap[post.path];
    const hasToken = Boolean(this.getToken());
    const hasRemote = Boolean((entry && entry.remoteSha) || hasToken);
    new DeleteModal(this.app, post, hasRemote, hasToken, async (delRemote) => {
      const oldPath = post.path;
      const oldSha = entry ? entry.remoteSha : null;
      const deletedAt = Date.now();
      await this.app.fileManager.trashFile(post.file);
      delete this.manifestMap[oldPath];

      if (delRemote) {
        if (this.getToken()) {
          try {
            const remoteSha = oldSha || (await this.api.getRemoteFileSha(oldPath));
            if (remoteSha) {
              await this.api.remove(oldPath, remoteSha, `blog: delete ${post.title}`);
            }
            // 无论远程文件是否刚删成功，都写入跨端墓碑，确保另一端同步时不会把旧文件重新上传
            const tb = await this.api.loadTombstones();
            tb.deleted[oldPath] = { at: deletedAt, sha: remoteSha || "" };
            await this.api.saveTombstones(tb.deleted, tb.sha);
            delete this.pendingDeletes[oldPath];
            this.saveSync();
            new Notice("已删除并记录跨端同步（GitHub 及其他设备将同步删除）");
          } catch (_) {
            this.pendingDeletes[oldPath] = { sha: oldSha || "", at: deletedAt };
            this.saveSync();
            new Notice("本地已删，远程将在下次同步删除");
          }
        } else {
          this.pendingDeletes[oldPath] = { sha: oldSha || "", at: deletedAt };
          this.saveSync();
          new Notice("本地已删，同步时将删除远程并通知其他设备");
        }
      } else {
        this.saveSync();
        new Notice("仅删除本地文件");
      }
      await this.refreshViews();
    }).open();
  }

  async uploadFile(file, existingSha, msg) {
    let bytes;
    if (isMd(file.path)) {
      bytes = encoder.encode(toLF(await this.app.vault.read(file)));
    } else {
      const rawBuf = await this.app.vault.readBinary(file);
      if (rawBuf.byteLength > MAX_IMAGE_BYTES) {
        throw new Error(`图片过大（超过 20MB）：${file.name}，建议压缩后再上传`);
      }
      bytes = new Uint8Array(rawBuf);
    }
    const localSha = await gitBlobSha(bytes);
    const remoteSha = await this.api.upload(file.path, bytesToBase64(bytes), msg, existingSha);
    this.manifestMap[file.path] = { remoteSha, localSha };
    delete this.pendingDeletes[file.path];
    this.saveSync();
  }

  async downloadFile(filePath, remoteSha) {
    const { bytes, sha } = await this.api.download(filePath);
    const dir = filePath.split("/").slice(0, -1).join("/");
    if (dir) await this.ensureFolder(dir);
    const existing = this.app.vault.getAbstractFileByPath(filePath);
    if (isMd(filePath)) {
      const text = toLF(decoder.decode(bytes));
      const localSha = await gitBlobSha(encoder.encode(text));
      if (existing instanceof TFile) await this.app.vault.modify(existing, text);
      else await this.app.vault.create(filePath, text);
      this.manifestMap[filePath] = { remoteSha: sha || remoteSha, localSha };
    } else {
      const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      if (existing instanceof TFile) await this.app.vault.modifyBinary(existing, buf);
      else await this.app.vault.createBinary(filePath, buf);
      this.manifestMap[filePath] = { remoteSha: sha || remoteSha, localSha: await gitBlobSha(bytes) };
    }
    this.saveSync();
  }

  async pushOne(file) {
    if (!this.getToken()) {
      new TokenModal(this.app, this, () => this.pushOne(file)).open();
      return;
    }
    if (this.busy) return;
    this.busy = true;
    this.setViewsBusy(true, "推送中");
    try {
      const remote = await this.api.listRemote();
      const tb = await this.api.loadTombstones();
      let tbDirty = false;
      const raw = await this.app.vault.read(file);
      const { meta, body } = parseFrontMatter(raw);
      const title = meta.title || file.basename;

      let imgs = 0;
      for (const link of extractImages(body)) {
        let img = this.app.vault.getAbstractFileByPath(normalizePath(link));
        if (!(img instanceof TFile)) {
          img = this.app.vault.getAbstractFileByPath(normalizePath(`${this.settings.imagesFolder}/${link}`));
        }
        if (!(img instanceof TFile)) img = this.app.metadataCache.getFirstLinkpathDest(link, "");
        if (img instanceof TFile && img.path.startsWith(`${this.settings.imagesFolder}/`)) {
          if (remote[img.path] !== (await this.fileSha(img))) {
            await this.uploadFile(img, remote[img.path], `blog: image ${img.name}`);
            if (tb.deleted[img.path]) { delete tb.deleted[img.path]; tbDirty = true; }
            imgs++;
          }
        }
      }

      const sha = await this.fileSha(file);
      if (remote[file.path] === sha) {
        this.manifestMap[file.path] = { remoteSha: sha, localSha: sha };
        new Notice(imgs ? `已上传 ${imgs} 张图片，文章本身已是最新` : `《${title}》已是最新`);
      } else {
        await this.uploadFile(file, remote[file.path], `blog: ${title}`);
        if (tb.deleted[file.path]) { delete tb.deleted[file.path]; tbDirty = true; }
        new Notice(`已推送《${title}》${imgs ? `（含 ${imgs} 张图片）` : ""}`);
      }

      for (const [delPath, rawDel] of Object.entries({ ...this.pendingDeletes })) {
        const del = this.normalizePendingEntry(rawDel);
        if (delPath !== file.path) {
          const targetSha = remote[delPath] || del.sha;
          if (remote[delPath]) {
            await this.api.remove(delPath, targetSha, `blog: remove ${delPath}`);
          }
          tb.deleted[delPath] = { at: del.at, sha: targetSha || "" };
          tbDirty = true;
          delete this.pendingDeletes[delPath];
        }
      }

      if (tbDirty) {
        await this.api.saveTombstones(tb.deleted, tb.sha);
      }

      this.settings.lastSyncTime = nowInfo().shortTime;
      this.saveSync();
      await this.saveSettings();
    } catch (e) {
      new Notice(`推送失败：${e.message}`);
    } finally {
      this.busy = false;
      this.setViewsBusy(false);
    }
  }

  localFiles() {
    const { postsFolder, draftsFolder, imagesFolder } = this.settings;
    const prefixes = [`${postsFolder}/`, `${draftsFolder}/`, `${imagesFolder}/`];
    const map = {};
    for (const f of this.app.vault.getFiles()) {
      if (prefixes.some((p) => f.path.startsWith(p)) && !isIgnored(f.path)) map[f.path] = f;
    }
    return map;
  }

  askConflict(p) {
    return new Promise((resolve) => new ConflictModal(this.app, p, resolve).open());
  }

  async syncAll(opts = {}) {
    if (!this.getToken()) {
      new TokenModal(this.app, this, () => this.syncAll()).open();
      return;
    }
    if (this.busy) return;
    this.busy = true;
    this.setViewsBusy(true, "同步中");

    let pulled = 0, pushed = 0, removed = 0;
    try {
      const remote = await this.api.listRemote();
      const tb = await this.api.loadTombstones();
      let tbDirty = false;
      const local = this.localFiles();
      const paths = Array.from(
        new Set([
          ...Object.keys(remote),
          ...Object.keys(local),
          ...Object.keys(this.pendingDeletes),
          ...Object.keys(tb.deleted),
        ])
      ).sort();

      for (const p of paths) {
        const lf = local[p] || null;
        const rSha = remote[p] || null;
        const prev = this.manifestMap[p] || null;
        const del = this.normalizePendingEntry(this.pendingDeletes[p]);
        const tomb = tb.deleted[p] || null;
        const tombAt = tomb ? (typeof tomb === "number" ? tomb : (tomb.at || 0)) : 0;

        // 1. 本机待删除队列（包括离线删除、改名/发布留下的旧路径）
        if (del && !lf) {
          if (rSha) {
            await this.api.remove(p, rSha, `blog: delete ${p}`);
            removed++;
          }
          tb.deleted[p] = { at: del.at, sha: rSha || del.sha || "" };
          tbDirty = true;
          delete this.pendingDeletes[p];
          delete this.manifestMap[p];
          this.saveSync();
          continue;
        }

        // 2. 跨端墓碑：其他设备已删除该文件，且本地未在删除之后重新创建/修改 → 本地直接移入回收站，绝不复活上传
        if (lf && !rSha && tomb && (lf.stat ? lf.stat.mtime <= tombAt + 2000 : true)) {
          await this.app.fileManager.trashFile(lf);
          delete this.manifestMap[p];
          removed++;
          continue;
        }

        if (lf && rSha) {
          const lSha = await this.fileSha(lf);
          if (lSha === rSha) {
            this.manifestMap[p] = { remoteSha: rSha, localSha: lSha };
            if (tomb) { delete tb.deleted[p]; tbDirty = true; }
            continue;
          }
          if (prev && prev.remoteSha === rSha) {
            await this.uploadFile(lf, rSha, `blog: update ${p}`);
            pushed++;
          } else if (prev && prev.localSha === lSha) {
            await this.downloadFile(p, rSha);
            pulled++;
          } else {
            const pick = await this.askConflict(p);
            if (pick === "local") {
              await this.uploadFile(lf, rSha, `blog: update ${p}`);
              pushed++;
            } else if (pick === "remote") {
              await this.downloadFile(p, rSha);
              pulled++;
            }
          }
          continue;
        }

        if (lf && !rSha) {
          if (prev && prev.remoteSha) {
            const lSha = await this.fileSha(lf);
            if (lSha === prev.localSha) {
              await this.app.fileManager.trashFile(lf);
              delete this.manifestMap[p];
              removed++;
              continue;
            }
          }
          await this.uploadFile(lf, undefined, `blog: add ${p}`);
          if (tomb) { delete tb.deleted[p]; tbDirty = true; }
          pushed++;
          continue;
        }

        if (!lf && rSha) {
          // 如果本地明确删过且远程尚未处理，不拉回；否则拉取远程最新（含草稿 _drafts/）
          if (del) {
            await this.api.remove(p, rSha, `blog: delete ${p}`);
            tb.deleted[p] = { at: del.at, sha: rSha };
            tbDirty = true;
            delete this.pendingDeletes[p];
            removed++;
          } else {
            await this.downloadFile(p, rSha);
            pulled++;
          }
        }
      }

      if (tbDirty) {
        await this.api.saveTombstones(tb.deleted, tb.sha);
      }

      this.settings.lastSyncTime = nowInfo().shortTime;
      this.saveSync();
      await this.saveSettings();

      const msg = [];
      if (pulled) msg.push(`拉取 ${pulled}`);
      if (pushed) msg.push(`推送 ${pushed}`);
      if (removed) msg.push(`删除 ${removed}`);
      if (msg.length) new Notice(`同步完成：${msg.join("，")}`);
      else if (!opts.silent) new Notice("所有文章与图片均已是最新");

      if (this.settings.autoCheckPluginUpdate) {
        this.checkAndOfferPluginUpdate({ silent: true });
      }
    } catch (e) {
      new Notice(`同步失败：${e.message}`);
    } finally {
      this.busy = false;
      this.setViewsBusy(false);
    }
  }
};
