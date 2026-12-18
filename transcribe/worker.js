// Speech recognition and voice fingerprints. Runs off the main thread; nothing leaves the browser.
import { env, AutoTokenizer, AutoProcessor, WhisperForConditionalGeneration, WeSpeakerResNetModel, Tensor } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js';

const files = new Map();          // path -> Uint8Array | object
let tok, proc, model, voice, stopped = false;

const reply = v => new Response(v instanceof Uint8Array ? v : JSON.stringify(v), { status: 200, headers: { 'content-length': String(v.byteLength ?? 0) } });
env.allowLocalModels = false; env.allowRemoteModels = true;
env.useBrowserCache = false; env.useWasmCache = false;
env.fetch = async u => {
  const p = String(u).split('/resolve/main/').map(s => s.split('/').pop() && s);
  const id = p[0].split('/').pop(), f = files.get(id + '/' + p[1]);
  return f ? reply(f) : new Response('', { status: 404 });
};

async function load({ list, wasm, glue, threads, hasVoice }) {
  for (const [k, v] of list) files.set(k, v);
  const w = env.backends.onnx.wasm;
  w.wasmBinary = wasm; w.wasmPaths = { mjs: glue }; w.numThreads = threads; w.proxy = false;
  const o = { device: 'wasm', dtype: 'q8' };
  if (hasVoice) voice = await WeSpeakerResNetModel.from_pretrained('app/voice', { device: 'wasm', dtype: 'fp32' });
  tok = await AutoTokenizer.from_pretrained('app/speech');
  proc = await AutoProcessor.from_pretrained('app/speech');
  model = await WhisperForConditionalGeneration.from_pretrained('app/speech', o);
  files.clear();
}

const LANGS = { ko: 50264, en: 50259, ja: 50266, zh: 50260, es: 50262, fr: 50265, de: 50261, vi: 50278 };
async function detect(input_features) {
  const out = await model({ input_features, decoder_input_ids: new Tensor('int64', BigInt64Array.from([50258n]), [1, 1]) });
  const d = out.logits.data; let best = 'ko';
  for (const k in LANGS) if (d[LANGS[k]] > d[LANGS[best]]) best = k;
  return best;
}

// 80-band log mel filterbank, Kaldi style, as the voice model expects
const N = 512, WIN = 400, HOP = 160;
const povey = Float32Array.from({ length: WIN }, (_, i) => (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (WIN - 1))) ** 0.85);
const mel = f => 1127 * Math.log(1 + f / 700);
const bank = (() => {
  const lo = mel(20), d = (mel(8000) - lo) / 81, B = [];
  for (let b = 0; b < 80; b++) {
    const l = lo + b * d, c = l + d, r = c + d, w = [];
    for (let k = 0; k < N / 2; k++) { const m = mel(k * 16000 / N); if (m > l && m < r) w.push([k, m <= c ? (m - l) / d : (r - m) / d]); }
    B.push(w);
  }
  return B;
})();
function fft(re, im) {
  for (let i = 1, j = 0; i < N; i++) { let b = N >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; } }
  for (let s = 2; s <= N; s <<= 1) {
    const h = s >> 1, a = -2 * Math.PI / s;
    for (let k = 0; k < h; k++) {
      const c = Math.cos(a * k), z = Math.sin(a * k);
      for (let i = k; i < N; i += s) { const j = i + h, x = re[j] * c - im[j] * z, y = re[j] * z + im[j] * c; re[j] = re[i] - x; im[j] = im[i] - y; re[i] += x; im[i] += y; }
    }
  }
}
function fbank(x) {
  const T = 1 + Math.floor((x.length - WIN) / HOP), out = new Float32Array(T * 80), re = new Float64Array(N), im = new Float64Array(N);
  for (let t = 0; t < T; t++) {
    re.fill(0); im.fill(0); let m = 0;
    for (let i = 0; i < WIN; i++) m += x[t * HOP + i];
    m /= WIN;
    for (let i = WIN - 1; i >= 0; i--) re[i] = ((x[t * HOP + i] - m) - 0.97 * (x[t * HOP + Math.max(0, i - 1)] - m)) * povey[i];
    fft(re, im);
    for (let b = 0; b < 80; b++) { let e = 0; for (const [k, w] of bank[b]) e += w * (re[k] ** 2 + im[k] ** 2); out[t * 80 + b] = Math.log(Math.max(e, 1.1920929e-7)); }
  }
  return [out, T];
}
async function print(x) {
  if (!voice || x.length < 16000 * 0.5) return null;
  if (x.length > 16000 * 8) x = x.subarray(0, 16000 * 8);
  const [f, T] = fbank(x), o = await voice.forward({ input_features: new Tensor('float32', f, [1, T, 80]) });
  return Array.from(Object.values(o)[0].data);
}

async function chunk({ audio, lang, speakers }) {
  const { input_features } = await proc(audio);
  if (lang === 'auto') lang = await detect(input_features);
  const sec = audio.length / 16000;
  const ids = await model.generate({ input_features, language: lang, task: 'transcribe', return_timestamps: true, max_new_tokens: Math.min(440, Math.ceil(40 + sec * 14)) });
  const seq = Array.from(ids.tolist()[0], Number), segs = [];
  const T0 = 50364; let start = null, buf = [];
  const flush = end => { const text = tok.decode(buf, { skip_special_tokens: true }).trim(); if (text) segs.push({ s: start ?? 0, e: Math.min(end ?? sec, sec), text }); buf = []; };
  for (const id of seq) {
    if (id >= T0) { const t = (id - T0) * 0.02; if (buf.length) { flush(t); start = t; } else start = t; }
    else if (id < 50257) buf.push(id);
  }
  if (buf.length) flush(sec);
  if (speakers) for (const g of segs) g.v = await print(audio.subarray(Math.floor(g.s * 16000), Math.ceil(g.e * 16000)));
  return { segs, lang };
}

let q = Promise.resolve();
onmessage = ({ data: m }) => {
  q = q.then(async () => {
    try { postMessage({ id: m.id, ok: m.type === 'load' ? (await load(m), true) : await chunk(m) }); }
    catch (e) { postMessage({ id: m.id, err: String(e?.message ?? e) }); }
  });
};
postMessage({ ready: true });
