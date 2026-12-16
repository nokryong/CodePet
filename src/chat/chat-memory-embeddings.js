const { Worker } = require("node:worker_threads");
const { createHash, randomUUID } = require("node:crypto");
const path = require("node:path");
const fs = require("node:fs/promises");

const sha = value => createHash("sha256").update(value).digest("hex");
const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);

function embeddingSettings(value) {
  if (value?.mode === "device") return { mode: "device", model: "multilingual-e5-small@761b726d-q8" };
  if (value?.mode === "server") {
    try {
      const url = new URL(value.url);
      const model = String(value.model || "").trim();
      const remote = !LOCAL.has(url.hostname);
      if (!model || model.length > 128 || url.username || url.password || url.search || url.hash ||
        !["http:", "https:"].includes(url.protocol) || (remote && (value.remote !== true || url.protocol !== "https:"))) return { mode: "off" };
      url.pathname = url.pathname.replace(/(?:\/v1(?:\/embeddings)?)?\/?$/, "") + "/v1/embeddings";
      return { mode: "server", url: url.href, model, remote };
    } catch { /* Invalid configuration stays off. */ }
  }
  return { mode: "off" };
}

function unit(v) {
  if (!Array.isArray(v) || !v.length || v.length > 8192 || !v.every(Number.isFinite)) throw Error("Invalid embedding");
  const norm = Math.hypot(...v);
  if (!norm || !Number.isFinite(norm)) throw Error("Empty embedding");
  return v.map(x => x / norm);
}

class MemoryEmbeddings {
  constructor(root, config, request = globalThis.fetch) {
    this.config = embeddingSettings(config);
    this.dir = path.join(root, "models", "memory-e5-761b726d");
    this.index = path.join(root, "memory-index", sha(JSON.stringify(this.config)));
    this.request = request;
    this.abort = new AbortController();
    this.jobs = new Map();
    this.queue = Promise.resolve();
    this.counter = 0;
    this.retryAt = 0;
  }

  async embed(texts, prefix) {
    const { mode, model, url } = this.config;
    if (this.abort.signal.aborted || mode === "off") throw Error("Disabled");
    const input = /e5/i.test(model) ? texts.map(t => prefix + ": " + t) : texts;
    if (mode === "server") {
      const response = await this.request(url, { method: "POST", redirect: "error",
        headers: { "content-type": "application/json" }, body: JSON.stringify({ model, input }),
        signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(10000)]) });
      if (!response.ok) throw Error("Embedding server failed");
      const { data } = await response.json();
      if (!Array.isArray(data) || data.length !== input.length) throw Error("Invalid embedding count");
      return data.sort((a, b) => a.index - b.index).map((row, i) => {
        if (row.index !== i) throw Error("Invalid embedding index");
        return unit(row.embedding);
      });
    }
    clearTimeout(this.idle);
    const w = this.worker ||= new Worker(path.join(__dirname, "chat-memory-embed-worker.js"), { workerData: { dir: this.dir } });
    try {
      const vectors = await new Promise((resolve, reject) => {
        const id = ++this.counter;
        const finish = (error, value) => {
          w.off("error", fail).off("exit", fail).off("message", receive);
          if (error) reject(error);
          else resolve(value);
        };
        const fail = () => finish(Error("Embedding worker stopped"));
        const receive = msg => { if (id === msg.id) finish(msg.error && Error(msg.error), msg.vectors); };
        w.once("error", fail).once("exit", fail).on("message", receive);
        w.postMessage({ input, id });
      });
      return vectors.map(unit);
    } catch (err) {
      this.stopWorker();
      throw err;
    } finally { this.idle = setTimeout(() => this.stopWorker(), 90000).unref(); }
  }

  async rank(scope, records, query) {
    const file = path.join(this.index, sha(scope) + ".json");
    const saved = await fs.readFile(file, "utf8").then(JSON.parse).catch(() => ({}));
    const docs = records.map(record => {
      const text = [record.key, record.text].filter(Boolean).join(" ");
      const key = sha(record.id + "\0" + text);
      let vector;
      try { if (saved?.[key]) vector = unit(saved[key]); } catch { /* Re-embed malformed rows. */ }
      return { id: record.id, text, key, vector };
    });
    const missing = docs.filter(doc => !doc.vector);
    for (let i = 0; i < missing.length; i += 8) {
      const batch = missing.slice(i, i + 8);
      const vectors = await this.embed(batch.map(doc => doc.text), "passage");
      batch.forEach((doc, j) => { doc.vector = vectors[j]; });
    }
    if (missing.length || Object.keys(saved || {}).length !== docs.length) {
      await fs.mkdir(this.index, { recursive: true });
      const temp = file + "." + randomUUID();
      try {
        await fs.writeFile(temp, JSON.stringify(Object.fromEntries(docs.map(d => [d.key, d.vector]))), { mode: 0o600 });
        await fs.rename(temp, file);
      } finally { await fs.rm(temp, { force: true }); }
    }
    if (!docs.length) return [];
    const [q] = await this.embed([query], "query");
    if (docs.some(d => d.vector.length !== q.length)) {
      await fs.rm(file, { force: true });
      throw Error("Embedding dimension changed");
    }
    return docs
      .map(d => ({ id: d.id, score: d.vector.reduce((s, x, i) => s + x * q[i], 0) }))
      .filter(d => d.score >= (/e5/i.test(this.config.model) ? 0.78 : 0.5))
      .sort((a, b) => b.score - a.score).slice(0, 2).map(d => d.id);
  }

  async search(scope, records, query, budget = 200) {
    if (!query || this.config.mode === "off" || this.abort.signal.aborted || Date.now() < this.retryAt) return [];
    const key = sha(JSON.stringify([scope, query, records.map(r => [r.id, r.rev])]));
    let job = this.jobs.get(key);
    if (!job) {
      if (this.jobs.size >= 6) return [];
      job = this.queue.then(() => this.rank(scope, records, query)).catch(() => {
        if (!this.abort.signal.aborted) {
          this.retryAt = Date.now() + 60000;
          console.warn("[code-pet] 기억 임베딩을 준비하지 못해 단어 검색만 사용합니다.");
        }
        return [];
      }).finally(() => this.jobs.delete(key));
      this.jobs.set(key, job);
      this.queue = job;
    }
    let timer;
    try { return await Promise.race([job, new Promise(resolve => { timer = setTimeout(() => resolve([]), budget); })]); }
    finally { clearTimeout(timer); }
  }

  stopWorker() {
    clearTimeout(this.idle);
    this.worker?.terminate();
    this.worker = null;
  }

  close() {
    this.abort.abort();
    this.stopWorker();
    return this.queue;
  }
}

module.exports = { embeddingSettings, MemoryEmbeddings };
