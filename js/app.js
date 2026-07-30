"use strict";
/* =========================================================
   ▼▼ 調整用設定（ここだけ書き換えれば OK）▼▼

   LAYER_INTERVAL … 地層が固まる周期
     "day"    : 24時間ごと（本番用・デフォルト）
     "hour"   : 1時間ごと
     "minute" : 1分ごと
     数値     : 秒数で自由指定（テストや細かい調整用）
                例:  30        → 30秒ごと
                     60 * 10   → 10分ごと
                     60 * 60 * 2 → 2時間ごと

   EMIT_MULTIPLIER … 「2」キー1回で降る粒の数（押下回数 × これ）
   AMBIENT_COUNT   … 感情選択モードで中央に漂う待機粒の数
   PARTICLE_MAX    … 落下中の粒の同時上限（性能保護）
   RESTING_MAX     … 積もった粒の描画上限（超えた分は古い順に圧密）
   GROUND_RATIO    … 地表（粒の着地基準線）の高さ = 画面の何割か
   ========================================================= */
const LAYER_INTERVAL  = 60 * 60 * 2;   // テスト中: 30秒。本番は "day" に戻す
const EMIT_MULTIPLIER = 3;
const AMBIENT_COUNT   = 60;
const PARTICLE_MAX    = 400;
const RESTING_MAX     = 900;
const GROUND_RATIO    = 0.78;
const GLOW_SCALE      = 1.4;   // 粒の光のにじみ幅（1.0でにじみ無し、大きいほど広がる）
const GLOW_CORE       = 0.55;  // 粒の中心の白さ（0で無し、1で真っ白）
/* ========================================================= */

/* =========================================================
   地層日記 — パーティクル版
   - 感情は「色」として扱い、粒（パーティクル）で表現する
   - キー「1」: 感情選択モード（中央に感情名 + 周囲に待機粒、押すたび順送り）
   - キー「2」: 選択中の感情色の粒が上から降り、地層の上に積もる
   - 周期が来ると、その間に降った粒の平均色と量から新しい層ができる
   - 保存: サーバ(data/) / 公開版はブラウザ内 / フォルダ保存 の三刀流
   ========================================================= */

/* ---------- 感情定義（8基本感情 / Plutchik 1980）----------
   色の根拠:
   - Jonauskaite et al. (2020) Psychological Science
     30カ国4,598人の国際色彩感情調査。黄=喜び、赤=怒り(と愛)、
     黒・暗色=悲しみ/恐怖、茶=嫌悪 などの連想が文化を超えて安定。
   - Hanada (2018) Color Research & Application のメタ分析も同傾向
     （怒り=赤、恐怖=黒、悲しみ=青/黒、幸福=黄）。
   - 実証データが薄い「信頼」「期待」「驚き」は Plutchik の感情環
     （信頼=緑、期待=橙、驚き=水色）を採用。
   ※恐怖は実証どおり黒に近づけつつ、暗背景で見えるよう明度を確保。 */
const EMOTIONS = [
  { id:"joy",          label:"喜び", color:"#E0B73F" },  // 黄（国際調査で最も普遍的な連想）
  { id:"trust",        label:"信頼", color:"#7FA65A" },  // 緑（Plutchik）
  { id:"fear",         label:"恐怖", color:"#474250" },  // 黒に近い暗灰紫（恐怖=黒/暗色）
  { id:"surprise",     label:"驚き", color:"#5AA8A0" },  // 水色（Plutchik）
  { id:"sadness",      label:"悲しみ", color:"#4E6E9E" },// 青（"feeling blue"・国際調査）
  { id:"disgust",      label:"嫌悪", color:"#6E7038" },  // オリーブ（嫌悪=茶/濁った黄緑）
  { id:"anger",        label:"怒り", color:"#C03A30" },  // 赤（最も頑健な連想）
  { id:"anticipation", label:"期待", color:"#C97C3F" },  // 橙（Plutchik）
];
const EMO = Object.fromEntries(EMOTIONS.map(e => [e.id, e]));

/* ---------- 乱数・ノイズ（決定論的：seed が同じなら同じ地層） ---------- */
function hash2(x, y, seed){
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(seed, 974634213);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function valueNoise(x, y, seed){
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi, seed),     b = hash2(xi + 1, yi, seed);
  const c = hash2(xi, yi + 1, seed), d = hash2(xi + 1, yi + 1, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function fbm(x, y, seed, oct){
  let s = 0, amp = 0.5, f = 1, norm = 0;
  for(let i = 0; i < oct; i++){
    s += valueNoise(x * f, y * f, seed + i * 131) * amp;
    norm += amp; amp *= 0.5; f *= 2;
  }
  return s / norm; // 0..1
}

/* ---------- 色ユーティリティ ---------- */
function hexToRgb(hex){
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function rgbToHex(rgb){
  return "#" + rgb.map(v => Math.round(v).toString(16).padStart(2, "0")).join("");
}
function mix(c1, c2, t){
  return [0,1,2].map(i => c1[i] + (c2[i] - c1[i]) * t);
}
function rgbStr(c){ return `rgb(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])})`; }
function rgbaStr(c, a){ return `rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${a})`; }
const EARTH = hexToRgb("#5C4E3B");   // 堆積後に混ざる「土の色」
const WHITE = [255, 255, 255];
// 粒の表示色 = 感情色を少し明るく（暗い背景で映えるように）
function particleColor(rgb){ return mix(rgb, WHITE, 0.18); }

/* --- 柔らかく光る粒のスプライト ---
   中心はほんのり白く、縁はぼけて透けるグラデーション円を
   色ごとに一度だけ描いてキャッシュする（shadowBlur より大幅に軽い）。 */
const spriteCache = new Map();
function particleSprite(color){
  // 色をわずかに量子化してキーにする（色フェード中のキャッシュ爆発を防ぐ）
  const q = color.map(v => Math.round(v / 8) * 8);
  const key = q.join(",");
  let s = spriteCache.get(key);
  if(s){ return s; }
  if(spriteCache.size > 240){ spriteCache.clear(); }
  const SIZE = 64, half = SIZE / 2;
  s = document.createElement("canvas");
  s.width = s.height = SIZE;
  const g = s.getContext("2d");
  const grad = g.createRadialGradient(half, half, 0, half, half, half);
  const core = mix(q, WHITE, GLOW_CORE);          // 中心: ほんのり白
  grad.addColorStop(0.00, rgbaStr(core, 1));
  grad.addColorStop(0.35, rgbaStr(q, 0.95));      // 本体の色
  grad.addColorStop(0.68, rgbaStr(q, 0.40));      // 縁: 柔らかくぼける
  grad.addColorStop(1.00, rgbaStr(q, 0));         // 外周: 透けて消える
  g.fillStyle = grad;
  g.fillRect(0, 0, SIZE, SIZE);
  spriteCache.set(key, s);
  return s;
}
function drawParticle(x, y, r, color, alpha){
  const R = r * GLOW_SCALE;                        // にじみの分だけ少し大きく描く
  ctx.globalAlpha = alpha;
  ctx.drawImage(particleSprite(color), x - R, y - R, R * 2, R * 2);
}

/* ---------- 周期キー ---------- */
function todayStr(){   // 現在の「周期キー」を返す（= フォルダ名になる）
  const p = n => String(n).padStart(2, "0");
  if(typeof LAYER_INTERVAL === "number"){
    const ms = Math.max(1, LAYER_INTERVAL) * 1000;
    const t = new Date(Math.floor(Date.now() / ms) * ms);
    return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}` +
           `_${p(t.getHours())}-${p(t.getMinutes())}-${p(t.getSeconds())}`;
  }
  const d = new Date();
  const base = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  if(LAYER_INTERVAL === "hour"){ return `${base}_${p(d.getHours())}`; }
  if(LAYER_INTERVAL === "minute"){ return `${base}_${p(d.getHours())}-${p(d.getMinutes())}`; }
  return base;   // "day"
}

/* ---------- 状態 ---------- */
const state = {
  seed: 1,
  days: [],                                  // 過去の day.json（= 層）過去→現在
  today: { date: todayStr(), entries: [] },  // 今日の分（entries = 放出の記録）
};
let previewDeposit = false;

/* ---------- 保存（サーバ / ブラウザ / 実フォルダ） ---------- */
let STATIC_MODE = false;
const LOCAL_KEY = "chisou-nikki-v1";
function loadLocalStore(){
  try{
    const raw = localStorage.getItem(LOCAL_KEY);
    if(raw){ return JSON.parse(raw); }
  }catch(e){}
  const fresh = { seed: (Math.random() * 1e9) | 0, days: [] };
  try{ localStorage.setItem(LOCAL_KEY, JSON.stringify(fresh)); }catch(e){}
  return fresh;
}
function applyState(j){
  state.seed = j.seed;
  const t = todayStr();
  state.days = j.days.filter(d => d.date < t);
  const todayData = j.days.find(d => d.date === t);
  state.today = { date: t, entries: todayData ? todayData.entries : [] };
}
async function fetchState(){
  try{
    const res = await fetch("/api/state");
    if(!res.ok){ throw new Error(); }
    applyState(await res.json());
    STATIC_MODE = false;
  }catch(e){
    STATIC_MODE = true;
    applyState(loadLocalStore());
  }
}
// 放出1件あたりの粒数（旧・文字時代のデータは1件=1粒として扱う）
function countOf(e){ return e.count || 1; }
function averageColorRgb(entries){
  if(!entries.length){ return [92, 78, 59]; }
  let r = 0, g = 0, b = 0, w = 0;
  for(const e of entries){
    const wi = countOf(e);
    r += e.color_rgb[0] * wi; g += e.color_rgb[1] * wi; b += e.color_rgb[2] * wi; w += wi;
  }
  return [r / w, g / w, b / w].map(Math.round);
}
function buildDayJson(){
  const entries = state.today.entries;
  const total = entries.reduce((s, e) => s + countOf(e), 0);
  const avg = averageColorRgb(entries);
  return {
    version: 2,                                  // v2 = パーティクル形式
    date: state.today.date,
    emission_count: entries.length,              // 「2」を押した回数
    total_particles: total,                      // 降った粒の総数（層の厚さの元）
    layer: {
      color_rgb: avg,
      color_hex: rgbToHex(avg),
      thickness: Math.max(12, Math.min(90, 12 + total * 0.8)),
    },
    entries,                                     // [{ts, emotion, emotion_label, color_rgb, count, x_norm}]
  };
}
async function saveToday(){
  const day = buildDayJson();
  writeDayFile(day);
  if(STATIC_MODE){
    try{
      const j = loadLocalStore();
      const i = j.days.findIndex(d => d.date === day.date);
      if(i >= 0){ j.days[i] = day; } else { j.days.push(day); }
      localStorage.setItem(LOCAL_KEY, JSON.stringify(j));
    }catch(e){ setStatus("ブラウザへの保存に失敗しました。"); }
    return;
  }
  try{
    const res = await fetch("/api/save", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(day),
    });
    if(!res.ok){ throw new Error(); }
  }catch(e){
    setStatus("保存に失敗しました。サーバ（node server.js）が起動しているか確認してください。");
  }
}

/* ---------- 実フォルダへの保存・書き出し・読み込み ---------- */
let dirHandle = null;
function idb(){
  return new Promise((ok, ng) => {
    const r = indexedDB.open("chisou-nikki", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("handles");
    r.onsuccess = () => ok(r.result);
    r.onerror = () => ng(r.error);
  });
}
async function idbSet(k, v){
  const db = await idb();
  return new Promise((ok, ng) => {
    const tx = db.transaction("handles", "readwrite");
    tx.objectStore("handles").put(v, k);
    tx.oncomplete = () => ok(); tx.onerror = () => ng(tx.error);
  });
}
async function idbGet(k){
  const db = await idb();
  return new Promise((ok, ng) => {
    const rq = db.transaction("handles", "readonly").objectStore("handles").get(k);
    rq.onsuccess = () => ok(rq.result); rq.onerror = () => ng(rq.error);
  });
}
async function writeConfigFile(){
  if(!dirHandle){ return; }
  const fh = await dirHandle.getFileHandle("config.json", { create: true });
  const w = await fh.createWritable();
  await w.write(JSON.stringify({ version: 1, seed: state.seed }, null, 2));
  await w.close();
}
async function writeDayFile(day){
  if(!dirHandle || !day.entries.length){ return; }
  try{
    const dh = await dirHandle.getDirectoryHandle(day.date, { create: true });
    const fh = await dh.getFileHandle("day.json", { create: true });
    const w = await fh.createWritable();
    await w.write(JSON.stringify(day, null, 2));
    await w.close();
  }catch(e){
    dirHandle = null; const bd = $("btnDir"); if(bd){ bd.classList.remove("on"); }
    setStatus("フォルダへの保存に失敗しました。もう一度「フォルダ保存」を押してください。");
  }
}
async function onFolderButton(){
  try{
    if(!dirHandle){
      const h = await idbGet("dir").catch(() => null);
      if(h && await h.requestPermission({ mode: "readwrite" }) === "granted"){
        dirHandle = h; $("btnDir").classList.add("on");
        await writeConfigFile(); await writeDayFile(buildDayJson());
        setStatus("フォルダ保存を再開しました。");
        return;
      }
    }
    dirHandle = await window.showDirectoryPicker({ mode: "readwrite" });
    await idbSet("dir", dirHandle);
    $("btnDir").classList.add("on");
    await writeConfigFile(); await writeDayFile(buildDayJson());
    setStatus("フォルダ保存を有効にしました。以後、降らせるたびに自動保存されます。");
  }catch(e){ /* 選択キャンセル */ }
}
async function restoreFolder(){
  if(!("showDirectoryPicker" in window)){ return; }
  const b = $("btnDir"); if(!b){ return; }
  b.hidden = false;
  try{
    const h = await idbGet("dir");
    if(h && await h.queryPermission({ mode: "readwrite" }) === "granted"){
      dirHandle = h; b.classList.add("on");
    }
  }catch(e){}
}
function exportData(){
  const j = STATIC_MODE
    ? loadLocalStore()
    : { seed: state.seed,
        days: [...state.days, ...(state.today.entries.length ? [buildDayJson()] : [])] };
  const blob = new Blob([JSON.stringify(j, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `chisou-nikki-${todayStr()}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
  setStatus("ダウンロードフォルダに書き出しました。");
}
async function importData(file){
  try{
    const j = JSON.parse(await file.text());
    if(!j || !Array.isArray(j.days)){ throw new Error(); }
    if(STATIC_MODE){
      localStorage.setItem(LOCAL_KEY, JSON.stringify(j));
      applyState(j);
    }else{
      for(const d of j.days){
        await fetch("/api/save", { method: "POST",
          headers: { "Content-Type": "application/json" }, body: JSON.stringify(d) });
      }
      await fetchState();
    }
    restoreToday(); buildStrata(); updateMeta();
    setStatus("読み込みました。");
  }catch(e){ setStatus("読み込めませんでした。書き出したJSONファイルを選んでください。"); }
}

/* ---------- キャンバスと視点（カメラ） ---------- */
const canvas = document.getElementById("stage");
const ctx = canvas.getContext("2d");
let W = 0, H = 0, DPR = 1;
let strataCanvas = null;
let SH = 1;
let surfaceLine = [];
let surfMin = 1;
let scrollDepth = 0;
let viewY = null;
let groundY = 0;               // 粒の着地基準線
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

function resize(){
  DPR = Math.min(devicePixelRatio || 1, 2);
  W = innerWidth; H = innerHeight;
  canvas.width = W * DPR; canvas.height = H * DPR;
  canvas.style.width = W + "px"; canvas.style.height = H + "px";
  groundY = Math.max(H * 0.35, H * GROUND_RATIO);
  buildStrata();
  layoutResting();
}
function baseViewY(){ return groundY - surfMin; }
function maxScrollDepth(){ return Math.max(0, baseViewY() + SH - H); }
function targetViewY(){
  scrollDepth = Math.max(0, Math.min(maxScrollDepth(), scrollDepth));
  return baseViewY() - scrollDepth;
}

/* ---------- 地層テクスチャ生成（従来と同一） ---------- */
function currentLayers(){
  const layers = state.days.map(d => ({ color: d.layer.color_hex, thickness: d.layer.thickness }));
  if(previewDeposit && state.today.entries.length){
    const j = buildDayJson();
    layers.push({ color: j.layer.color_hex, thickness: j.layer.thickness });
  }
  const totalReal = layers.reduce((s, l) => s + l.thickness, 0);
  const soil = Math.max(48, (H - groundY) + 24 - totalReal);
  layers.unshift({ color: "#4A3D2C", thickness: soil });   // 何もない「土」の基盤
  return layers;
}
function buildStrata(){
  const layers = currentLayers();
  const total = layers.reduce((s, l) => s + l.thickness, 0);
  SH = Math.max(1, Math.ceil(total + 16));
  strataCanvas = document.createElement("canvas");
  strataCanvas.width = Math.max(1, W); strataCanvas.height = SH;
  surfaceLine = new Float32Array(Math.max(1, W)).fill(SH);
  surfMin = SH;
  if(!layers.length || W === 0){ return; }

  const seed = state.seed;
  const tops = [];
  let bottom = new Float32Array(W).fill(SH);
  for(let i = 0; i < layers.length; i++){
    const t = Math.max(3, layers[i].thickness);
    const amp = Math.min(7, t * 0.35);
    const top = new Float32Array(W);
    for(let x = 0; x < W; x++){
      const wob = (fbm(x * 0.008, i * 37.7, seed + i * 17, 3) * 2 - 1) * amp;
      top[x] = Math.min(bottom[x] - 2, bottom[x] - t + wob);
    }
    tops.push(top);
    bottom = top;
  }
  let mn = SH;
  for(let x = 0; x < W; x++){
    surfaceLine[x] = tops[tops.length - 1][x];
    if(surfaceLine[x] < mn){ mn = surfaceLine[x]; }
  }
  surfMin = mn;

  const sctx = strataCanvas.getContext("2d");
  const yMin = Math.max(0, Math.floor(surfMin) - 2);
  if(SH - yMin <= 0){ return; }
  const img = sctx.createImageData(W, SH - yMin);
  const data = img.data;
  const cols = layers.map(l => mix(hexToRgb(l.color), EARTH, 0.30));

  for(let x = 0; x < W; x++){
    for(let y = yMin; y < SH; y++){
      if(y < tops[layers.length - 1][x]){ continue; }
      let cur = layers.length - 1;
      while(cur > 0 && y >= tops[cur - 1][x]){ cur--; }
      const base = cols[cur];
      const ls = state.seed + cur * 977;

      const patch = fbm(x * 0.012, y * 0.045, ls, 4);
      const warp  = fbm(x * 0.006, y * 0.006, ls + 5, 3) * 8;
      const lam   = Math.sin(y * 0.85 + warp) * 0.05;
      const grain = (hash2(x, y, ls + 9) - 0.5) * 0.13;
      const edge  = (y - tops[cur][x] < 1.6) ? 0.72 : 1;
      const olded = 1 - (layers.length - 1 - cur) * 0.018;

      const shade = (0.80 + (patch - 0.5) * 0.34 + lam + grain) * edge * Math.max(0.7, olded);
      const p = ((y - yMin) * W + x) * 4;
      data[p]     = Math.max(0, Math.min(255, base[0] * shade));
      data[p + 1] = Math.max(0, Math.min(255, base[1] * shade));
      data[p + 2] = Math.max(0, Math.min(255, base[2] * shade));
      data[p + 3] = 255;
    }
  }
  sctx.putImageData(img, 0, yMin);
}
function surfaceYAt(x){
  const xi = Math.max(0, Math.min(W - 1, Math.round(x)));
  return surfaceLine.length ? surfaceLine[xi] : SH;
}

/* ---------- パーティクル ----------
   落下粒（worldY）: 上から「ふわふわ」降り、地層の上に積もる
   待機粒（screen）: 感情選択モード中、中央の感情名の周囲を漂う
------------------------------------- */
const resting = [];   // {x, y(world), r, color[]}
const falling = [];   // + vy, phase, sway, drift
const BUCKET = 36;
let pile = {};
let tick = 0;

function pileKey(x){ return Math.floor(x / BUCKET); }

function spawnFalling(colorRgb, n){
  const col = particleColor(colorRgb);
  for(let i = 0; i < n; i++){
    if(falling.length >= PARTICLE_MAX){ break; }
    const x = 8 + Math.random() * Math.max(16, W - 16);   // 横幅いっぱいに散らばる
    falling.push({
      x,
      y: (-20 - (viewY === null ? 0 : viewY)) - Math.random() * 140,  // 画面上端の上から時間差で
      r: 3 + Math.random() * 4,
      color: col,
      vy: 0.2 + Math.random() * 0.3,
      sway: 0.5 + Math.random() * 0.9,          // 横揺れの強さ
      phase: Math.random() * Math.PI * 2,
      drift: Math.random() * 1000,              // ノイズ風の個体差
    });
  }
}
function landParticle(p){
  const b = pileKey(p.x);
  p.y = surfaceYAt(p.x) - p.r - (pile[b] || 0);
  pile[b] = (pile[b] || 0) + p.r * 1.5;
  resting.push(p);
  if(resting.length > RESTING_MAX){ resting.splice(0, resting.length - RESTING_MAX); } // 圧密
}
function layoutResting(){
  pile = {};
  for(const p of resting){
    const b = pileKey(p.x);
    p.y = surfaceYAt(p.x) - p.r - (pile[b] || 0);
    pile[b] = (pile[b] || 0) + p.r * 1.5;
  }
}
function restoreToday(){
  resting.length = 0; falling.length = 0; pile = {};
  // 保存された放出記録から、積もった粒を再構成する
  for(const e of state.today.entries){
    const col = particleColor(e.color_rgb);
    const n = countOf(e);
    for(let i = 0; i < n; i++){
      const x = 8 + Math.random() * Math.max(16, W - 16);   // 横幅いっぱい
      const p = { x, y: 0, r: 3 + Math.random() * 4, color: col };
      const b = pileKey(x);
      p.y = surfaceYAt(x) - p.r - (pile[b] || 0);
      pile[b] = (pile[b] || 0) + p.r * 1.5;
      resting.push(p);
    }
  }
}

/* --- 待機粒（感情選択モード） --- */
const ambient = [];
let ambientAlpha = 0;       // 表示の濃さ（0..1、なめらかに追従）
let ambientTarget = 0;
let ambientHideTimer = null;
let emoIndex = 0;
function ensureAmbient(){
  while(ambient.length < AMBIENT_COUNT){
    ambient.push({
      angle: Math.random() * Math.PI * 2,
      radius: 70 + Math.random() * 150,
      speed: (Math.random() - 0.5) * 0.006,
      bob: 6 + Math.random() * 14,
      phase: Math.random() * Math.PI * 2,
      r: 2 + Math.random() * 3.5,
      color: particleColor(hexToRgb(EMOTIONS[emoIndex].color)),
    });
  }
}
function retargetAmbientColors(){
  const target = particleColor(hexToRgb(EMOTIONS[emoIndex].color));
  for(const a of ambient){ a.targetColor = target; }
}
function showEmotion(){
  const e = EMOTIONS[emoIndex];
  const lbl = $("emoLabel");
  if(lbl){
    lbl.textContent = e.label;
    lbl.style.color = rgbStr(particleColor(hexToRgb(e.color)));
    lbl.classList.add("show");
  }
  ambientTarget = 1;
  ensureAmbient();
  retargetAmbientColors();
  clearTimeout(ambientHideTimer);
  ambientHideTimer = setTimeout(() => {       // しばらく操作がなければ静かに消える
    ambientTarget = 0;
    const l = $("emoLabel"); if(l){ l.classList.remove("show"); }
  }, 6000);
}

/* ---------- 描画ループ ---------- */
function frame(){
  tick++;
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  ctx.clearRect(0, 0, W, H);

  const tv = targetViewY();
  if(viewY === null){ viewY = tv; }
  viewY += (tv - viewY) * (reduceMotion ? 1 : 0.16);

  if(strataCanvas){ ctx.drawImage(strataCanvas, 0, viewY); }

  // 落下粒の更新（worldY）: ゆっくり加速 + sin とノイズ風で「ふわふわ」
  for(let i = falling.length - 1; i >= 0; i--){
    const p = falling[i];
    p.vy = Math.min(p.vy + 0.02, 1.1);
    p.y += p.vy;
    const wind = (fbm(p.drift, tick * 0.004, state.seed + 55, 2) - 0.5) * 1.2;
    p.x += Math.sin(tick * 0.03 + p.phase) * p.sway * 0.35 + wind * 0.4;
    p.x = Math.max(4, Math.min(W - 4, p.x));
    const b = pileKey(p.x);
    if(p.y >= surfaceYAt(p.x) - p.r - (pile[b] || 0)){
      falling.splice(i, 1);
      landParticle(p);
    }
  }

  if(!previewDeposit){
    // 積もった粒
    for(const p of resting){
      drawParticle(p.x, viewY + p.y, p.r, p.color, 0.95);
    }
    // 落下中の粒
    for(const p of falling){
      drawParticle(p.x, viewY + p.y, p.r, p.color, 0.9);
    }
    ctx.globalAlpha = 1;
  }

  // 待機粒（画面座標・中央の感情名の周囲）
  ambientAlpha += (ambientTarget - ambientAlpha) * 0.08;
  if(ambientAlpha > 0.01){
    const cx = W / 2, cy = H * 0.38;
    for(const a of ambient){
      a.angle += a.speed;
      if(a.targetColor){ a.color = mix(a.color, a.targetColor, 0.08); }
      const wob = Math.sin(tick * 0.02 + a.phase) * a.bob;
      const x = cx + Math.cos(a.angle) * (a.radius + wob);
      const y = cy + Math.sin(a.angle) * (a.radius * 0.55 + wob * 0.6);
      drawParticle(x, y, a.r, a.color, 0.8 * ambientAlpha);
    }
    ctx.globalAlpha = 1;
  }

  requestAnimationFrame(frame);
}

/* ---------- キー操作 ---------- */
function emitParticles(){
  const e = EMOTIONS[emoIndex];
  state.today.entries.push({
    ts: new Date().toISOString(),
    emotion: e.id,
    emotion_label: e.label,
    color_rgb: hexToRgb(e.color),
    count: EMIT_MULTIPLIER,
  });
  saveToday();
  scrollDepth = 0;
  spawnFalling(hexToRgb(e.color), EMIT_MULTIPLIER);
  updateMeta();
}
/* 入力の共通入口: キーボードの1/2とArduinoのボタンが同じ関数を呼ぶ */
function actionSelect(){                       // =「1」感情をえらぶ（押すたび順送り）
  if(ambientTarget >= 0.5){ emoIndex = (emoIndex + 1) % EMOTIONS.length; }
  showEmotion();
}
function actionEmit(){                          // =「2」粒をふらせる
  emitParticles();
}
addEventListener("keydown", ev => {
  if(ev.key === "1"){ if(!ev.repeat){ actionSelect(); } }
  else if(ev.key === "2"){ actionEmit(); }
});

/* ---------- Arduino ボタン（Web Serial） ----------
   ピン10のボタン → "1" 、ピン11のボタン → "2" が
   シリアル(115200bps)で1行ずつ届く。届いたら上と同じ関数を呼ぶ。
   HTTPS(GitHub Pages)と localhost で動作。Chrome / Edge のみ対応。 */
let serialPort = null;
async function readSerialLoop(){
  const decoder = new TextDecoderStream();
  serialPort.readable.pipeTo(decoder.writable).catch(() => {});
  const reader = decoder.readable.getReader();
  let buf = "";
  try{
    while(true){
      const { value, done } = await reader.read();
      if(done){ break; }
      buf += value;
      let i;
      while((i = buf.indexOf("\n")) >= 0){
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if(line === "1"){ actionSelect(); }
        else if(line === "2"){ actionEmit(); }
      }
    }
  }catch(e){ /* 切断 */ }
  serialPort = null;
  const b = $("btnSerial"); if(b){ b.classList.remove("on"); }
  setStatus("ボタンとの接続が切れました。");
}
async function connectSerial(){
  if(!("serial" in navigator)){
    setStatus("この環境はWeb Serial未対応です（Chrome / Edge で開いてください）。");
    return;
  }
  try{
    serialPort = await navigator.serial.requestPort();
    await serialPort.open({ baudRate: 115200 });
    const b = $("btnSerial"); if(b){ b.classList.add("on"); }
    setStatus("ボタンと接続しました。");
    readSerialLoop();
  }catch(e){ /* 選択キャンセル */ }
}
async function autoReconnectSerial(){
  if(!("serial" in navigator)){ return; }
  const b = $("btnSerial"); if(b){ b.hidden = false; }
  try{
    const ports = await navigator.serial.getPorts();   // 以前許可したポート
    if(ports.length === 1){
      serialPort = ports[0];
      await serialPort.open({ baudRate: 115200 });
      if(b){ b.classList.add("on"); }
      setStatus("ボタンと自動接続しました。");
      readSerialLoop();
    }
  }catch(e){ serialPort = null; }
}

/* ---------- スクロール操作（ホイール / ドラッグ） ---------- */
addEventListener("wheel", (e) => {
  scrollDepth += e.deltaY * 0.8;
}, { passive: true });
let dragging = false, lastPY = 0;
canvas.addEventListener("pointerdown", (e) => { dragging = true; lastPY = e.clientY; });
addEventListener("pointermove", (e) => {
  if(!dragging){ return; }
  scrollDepth += (e.clientY - lastPY);
  lastPY = e.clientY;
});
addEventListener("pointerup", () => { dragging = false; });

/* ---------- 周期ロールオーバー ---------- */
async function checkRollover(){
  if(state.today.date !== todayStr()){
    try{
      await fetchState();
      restoreToday();
      buildStrata();
      updateMeta();
      setStatus("周期が切り替わりました。前の分がひとつの層になっています。");
    }catch(e){ /* 次の周期で再試行 */ }
  }
}

/* ---------- UI ---------- */
const $ = id => document.getElementById(id);
let statusTimer = null;
function setStatus(msg){
  const s = $("status"); if(!s){ return; }
  s.textContent = msg;
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => { s.textContent = ""; }, 6000);
}
let toastTimer = null;
function showToast(msg){
  const t = $("toast");
  if(!t){ setStatus(msg); return; }
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 2200);
}
function msUntilNextLayer(){
  const now = new Date();
  if(typeof LAYER_INTERVAL === "number"){
    const ms = Math.max(1, LAYER_INTERVAL) * 1000;
    return ms - (Date.now() % ms);
  }
  const n = new Date(now);
  if(LAYER_INTERVAL === "hour"){ n.setHours(now.getHours() + 1, 0, 0, 0); }
  else if(LAYER_INTERVAL === "minute"){ n.setMinutes(now.getMinutes() + 1, 0); n.setMilliseconds(0); }
  else{ n.setHours(24, 0, 0, 0); }                 // "day": 次の0時
  return n - now;
}
function fmtRemain(ms){
  let s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600); s -= h * 3600;
  const m = Math.floor(s / 60); const sec = s - m * 60;
  if(h){ return `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`; }
  if(m){ return `${m}:${String(sec).padStart(2, "0")}`; }
  return `${sec}秒`;
}
function updateMeta(){
  $("metaDate").textContent = `${todayStr()} ｜ 次の層まで ${fmtRemain(msUntilNextLayer())}`;
  const n = state.days.length;
  const total = state.today.entries.reduce((s, e) => s + countOf(e), 0);
  $("metaLayers").textContent = `${n ? n + " 層" : "まだ層はありません"} ／ 今日 ${total} 粒`;
}

/* ---------- 起動 ---------- */
function on(id, ev, fn){
  const el = $(id);
  if(el){ el.addEventListener(ev, fn); }
  else{ console.warn(`要素 #${id} が見つかりません。index.html が古い可能性があります。`); }
}
on("btnPreview", "click", () => {
  if(!previewDeposit && !state.today.entries.length){
    showToast("まだ粒が降っていません"); return;
  }
  previewDeposit = !previewDeposit;
  $("btnPreview").classList.toggle("on", previewDeposit);
  buildStrata();
  setStatus(previewDeposit ? "今日が層になった姿です（保存データは変わりません）。" : "記録の表示に戻りました。");
});
on("btnSerial", "click", connectSerial);
on("btnDir", "click", onFolderButton);
on("btnExport", "click", exportData);
on("btnImport", "click", () => $("importFile") && $("importFile").click());
on("importFile", "change", e => {
  if(e.target.files[0]){ importData(e.target.files[0]); e.target.value = ""; }
});
addEventListener("resize", resize);

(async () => {
  await fetchState();
  await restoreFolder();
  await autoReconnectSerial();
  if(STATIC_MODE){
    setStatus("公開版モード: 記録はこのブラウザの中だけに保存されます。");
  }
  resize();
  restoreToday();
  updateMeta();
  checkRollover();
  setInterval(updateMeta, 1000);                    // 残り秒数を1秒刻みで更新
  setInterval(checkRollover,
    typeof LAYER_INTERVAL === "number" ? 1000
    : LAYER_INTERVAL === "day" ? 30000 : 3000);
  requestAnimationFrame(frame);
})();
