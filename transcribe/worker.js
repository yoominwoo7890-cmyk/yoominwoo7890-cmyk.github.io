// Speech recognition and voice fingerprints. Runs off the main thread; nothing leaves the browser.
import { env, AutoTokenizer, AutoProcessor, WhisperForConditionalGeneration, WeSpeakerResNetModel, Tensor } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js';

let tok, proc, model, voice, files = {};      // files: path -> {json} | {size, parts}

// Model files are read piece by piece straight into the engine, so the page never holds a second copy.
const idb = new Promise(r => { try { const q = indexedDB.open('models', 1); q.onupgradeneeded = () => q.result.createObjectStore('f'); q.onsuccess = () => r(q.result); q.onerror = () => r(null); } catch { r(null); } });
const tx = async (m, f) => { const d = await idb; if (!d) return null; return new Promise(r => { try { const t = d.transaction('f', m), q = f(t.objectStore('f')); t.oncomplete = () => r(q.result); t.onerror = t.onabort = () => r(null); } catch { r(null); } }); };
async function bytes(name, size) {
  const key = name + '@1', hit = await tx('readonly', s => s.get(key));
  if (hit?.byteLength === size) { postMessage({ got: size }); return hit; }   // a different size means an old or broken copy
  const r = await fetch('./m/' + name); if (!r.ok) throw Error('인식 파일을 내려받지 못했습니다 (' + r.status + '). 인터넷 연결을 확인해 주세요.');
  const rd = r.body.getReader(), parts = []; let n = 0;
  for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); n += value.length; postMessage({ got: value.length }); }
  if (n !== size) throw Error('인식 파일을 끝까지 받지 못했습니다. 인터넷 연결을 확인하고 다시 눌러 주세요.');
  const o = new Uint8Array(n); n = 0; while (parts.length) { const p = parts.shift(); o.set(p, n); n += p.length; }
  await tx('readwrite', s => s.put(o.buffer, key)); return o.buffer;
}
// Each part is a small WebAssembly module whose last n bytes are a slice of the gzip-compressed model.
function stream(f) {
  let i = 0;
  return new ReadableStream({ async pull(c) {
    if (i >= f.parts.length) return c.close();
    const [name, n, whole] = f.parts[i++], b = await bytes(name, whole); c.enqueue(new Uint8Array(b, b.byteLength - n, n));
  } }, { highWaterMark: 0 }).pipeThrough(new DecompressionStream('gzip'));
}
env.allowLocalModels = false; env.allowRemoteModels = true;
env.useBrowserCache = false; env.useWasmCache = false;
env.fetch = async u => {
  const p = String(u).split('/resolve/main/'), f = files[p[0].split('/').pop() + '/' + p[1]];
  if (!f) return new Response('', { status: 404 });
  return f.parts ? new Response(stream(f), { headers: { 'content-length': String(f.size) } }) : new Response(JSON.stringify(f.json));
};

async function load({ list, glue, threads, wasmSize, lean }) {
  files = list;
  const w = env.backends.onnx.wasm;
  w.wasmBinary = await bytes('ort-wasm-simd-threaded.asyncify.wasm', wasmSize); w.wasmPaths = { mjs: glue }; w.numThreads = threads; w.proxy = false;
  files['speech/tokenizer.json'] = { json: JSON.parse(new TextDecoder().decode(await bytes('tokenizer.json', 2480466))) };
  const session_options = lean;
  model = await WhisperForConditionalGeneration.from_pretrained('app/speech', { device: 'wasm', dtype: 'q8', session_options });
  voice = await WeSpeakerResNetModel.from_pretrained('app/voice', { device: 'wasm', dtype: 'fp32', session_options });
  tok = await AutoTokenizer.from_pretrained('app/speech');
  proc = await AutoProcessor.from_pretrained('app/speech');
  files = {}; w.wasmBinary = undefined;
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

const T0 = 50364;
async function listen(input_features, lang, sec, extra) {
  const ids = await model.generate({ input_features, language: lang, task: 'transcribe', return_timestamps: true, max_new_tokens: Math.min(440, Math.ceil(40 + sec * 14)), ...extra });
  const segs = []; let start = null, buf = [];
  const flush = end => { const text = tok.decode(buf, { skip_special_tokens: true }).trim(); if (text) segs.push({ s: Math.min(start ?? 0, sec), e: Math.min(end ?? sec, sec), text }); buf = []; };
  for (const id of Array.from(ids.tolist()[0], Number)) {
    if (id >= T0) { const t = (id - T0) * 0.02; if (buf.length) flush(t); start = t; }
    else if (id < 50257) buf.push(id);
  }
  if (buf.length) flush(sec);
  return segs;
}
// Phrases Whisper makes up when it hears no words (from video subtitles it was trained on)
const MADEUP = /^(시청해\s?주셔서 감사합니다|구독[,과 ]*\s?좋아요.*|다음 영상에서 만나요|(MBC|KBS|SBS|YTN) 뉴스.*|한글\s?자막.*|자막\s?제공.*|이 영상은.*|thank(s| you) for watching.*|ご視聴ありがとうございました)[.!。\s]*$/i;
function looped(text) {
  const w = text.split(/[\s,.!?]+/).filter(Boolean); if (w.length >= 8 && new Set(w).size / w.length < 0.35) return true;
  return /(.{2,30}?)\1{4,}/u.test(text.replace(/\s+/g, ' '));
}
function failed(segs, sec) {
  const text = segs.map(g => g.text).join(' ');
  return !text || looped(text) || segs.every(g => MADEUP.test(g.text)) || (sec > 6 && text.replace(/[\s.,!?]/g, '').length < sec * 0.5);
}
async function chunk({ audio, lang, speakers }) {
  const { input_features } = await proc(audio), sec = audio.length / 16000;
  if (lang === 'auto') lang = await detect(input_features);
  let segs = await listen(input_features, lang, sec), miss = false;
  const raw = segs.map(g => g.text).join(' ').slice(0, 60);
  if (failed(segs, sec)) {
    const again = await listen(input_features, lang, sec, { no_repeat_ngram_size: 3, repetition_penalty: 1.15, num_beams: 1 });
    const size = x => x.reduce((n, g) => n + g.text.length, 0), ok = !failed(again, sec), was = segs.filter(g => !looped(g.text) && !MADEUP.test(g.text));
    segs = ok ? again : was.length && size(was) ? was : again.filter(g => !looped(g.text) && !MADEUP.test(g.text)); miss = !ok && sec > 3 && size(segs) < sec * 0.5;
  }
  // Sometimes the model stops early. The chunk ends where the sound ends, so a long rest after the last line still holds speech.
  const last = segs.at(-1)?.e ?? sec;
  if (!miss && segs.length && sec - last > 2) {
    const t = audio.slice(Math.floor(Math.max(0, last - 0.1) * 16000)), n = t.length / 16000;
    const more = await listen((await proc(t)).input_features, lang, n);
    if (!failed(more, n) || (n <= 6 && more.length)) segs.push(...more.filter(g => !looped(g.text) && g.text !== segs.at(-1).text).map(g => ({ ...g, s: g.s + sec - n, e: g.e + sec - n })));
  }
  segs = segs.filter(g => !MADEUP.test(g.text));
  if (miss && segs.every(g => /^(감사합니다|고맙습니다|thank you)[.!\s]*$/i.test(g.text))) segs = [];
  if (speakers) for (const g of segs) g.v = await print(audio.subarray(Math.floor(g.s * 16000), Math.ceil(g.e * 16000)));
  return { segs, lang, miss: miss || !segs.length, raw };
}

let q = Promise.resolve();
onmessage = ({ data: m }) => {
  q = q.then(async () => {
    try { postMessage({ id: m.id, ok: m.type === 'load' ? (await load(m), true) : await chunk(m) }); }
    catch (e) { postMessage({ id: m.id, err: String(e?.message ?? e) }); }
  });
};
postMessage({ ready: true });
