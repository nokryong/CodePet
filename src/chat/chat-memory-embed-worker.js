// On-demand E5 inference. No native binaries or models in the installer.
const { parentPort, workerData } = require("node:worker_threads");
const { createHash, randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const ort = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/";
const e5 = "https://huggingface.co/Xenova/multilingual-e5-small/resolve/761b726dd34fb83930e26aab4e9ac3899aa1fa78/";
const assets = [
  [ort, "ort.wasm.min.mjs", "6ef726f355b791129f7ddf3f62e7877a16b9b777abe87004b8ab306e6b9cf265"],
  [ort, "ort-wasm-simd-threaded.mjs", "30dd851d9c00622940500f71ddd2ff8820c5cb65270816080175b958705385a8"],
  [ort, "ort-wasm-simd-threaded.wasm", "71aef04959c5c1b6de461b6538e2058e306610034a85aad2742d0c7fd4533fe4"],
  ["https://cdn.jsdelivr.net/npm/@huggingface/tokenizers@0.2.0/dist/", "tokenizers.mjs", "1c4a848f86156201c033d6cd08c4cf81ae1088552acec3367f31ef086edf5af0"],
  [e5, "tokenizer.json", "0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39"],
  [e5, "tokenizer_config.json", "a1d6bc8734a6f635dc158508bef000f8e2e5a759c7d92f984b2c86e5ff53425b"],
  [e5 + "onnx/", "model_quantized.onnx", "f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193"],
];

async function asset([base, name, sha]) {
  const dest = path.join(workerData.dir, name);
  const valid = bytes => createHash("sha256").update(bytes).digest("hex") === sha;
  if (await fs.readFile(dest).then(valid, () => false)) return;
  const response = await fetch(base + name, { signal: AbortSignal.timeout(180000) });
  if (!response.ok) throw Error("Download failed " + response.status);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!valid(bytes)) throw Error("Asset verification failed " + name);
  const temp = dest + "." + randomUUID();
  try {
    await fs.writeFile(temp, bytes, { flag: "wx", mode: 0o600 });
    await fs.rename(temp, dest);
  } finally { await fs.rm(temp, { force: true }); }
}

async function initialize() {
  await fs.mkdir(workerData.dir, { recursive: true });
  for (const item of assets) await asset(item);
  const file = name => path.join(workerData.dir, name);
  const json = async name => JSON.parse(await fs.readFile(file(name), "utf8"));
  const { Tokenizer } = await import(pathToFileURL(file("tokenizers.mjs")).href);
  const tokenizer = new Tokenizer(await json("tokenizer.json"), await json("tokenizer_config.json"));
  const runtime = await import(pathToFileURL(file("ort.wasm.min.mjs")).href);
  runtime.env.wasm.numThreads = 1;
  runtime.env.wasm.wasmBinary = await fs.readFile(file("ort-wasm-simd-threaded.wasm"));
  const session = await runtime.InferenceSession.create(await fs.readFile(file("model_quantized.onnx")), { executionProviders: ["wasm"] });
  return async text => {
    const sequence = tokenizer.encode(text).ids;
    const ids = sequence.length > 512 ? [...sequence.slice(0, 511), sequence.at(-1)] : sequence;
    const feeds = {};
    for (const name of session.inputNames) {
      const values = name === "input_ids" ? ids : ids.map(() => name === "attention_mask" ? 1 : 0);
      feeds[name] = new runtime.Tensor("int64", BigInt64Array.from(values, BigInt), [1, ids.length]);
    }
    const { last_hidden_state: output } = await session.run(feeds);
    const vector = new Float32Array(output.dims[2]);
    for (let i = 0; i < output.data.length; i++) vector[i % vector.length] += output.data[i] / ids.length;
    return Array.from(vector);
  };
}

let ready;
parentPort.on("message", async ({ id, input }) => {
  try {
    const embed = await (ready ||= initialize());
    const vectors = [];
    for (const text of input) vectors.push(await embed(text));
    parentPort.postMessage({ id, vectors });
  } catch (error) {
    parentPort.postMessage({ id, error: error.message });
  }
});
