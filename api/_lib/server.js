#!/usr/bin/env node
// Leafy Lucky 로또/연금복권 추천 REST API (의존성 없음, Node 18+)
//   실행: node api/_lib/server.js     (PORT 환경변수, 기본 8787)
//   환경변수: API_KEY(설정하면 /api/* 에 X-API-Key 헤더 필요), RATE_LIMIT(IP당 분당 요청 점수, 기본 60, 0=끔), CORS_ORIGIN(기본 *)
// 데이터는 ../data/draws.json, ../data/pension720.json 을 읽고 파일이 바뀌면 자동으로 다시 읽는다.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');

const DATA = path.join(__dirname, '..', '..', 'data');
const N = 45, TOTAL = 8145060;
const API_KEY = process.env.API_KEY || '';
const RATE_LIMIT = process.env.RATE_LIMIT === undefined ? 60 : +process.env.RATE_LIMIT;
const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';
const DISCLAIMER = '추첨은 매 회차 독립적인 무작위라 어떤 번호든 당첨 확률은 같습니다. 추천은 재미·참고용입니다.';

// ---------- 데이터 로딩 (파일 수정시간이 바뀌면 다시 읽음) ----------
const cache = {};
function load(name){
  const f = path.join(DATA, name);
  const mt = fs.statSync(f).mtimeMs;
  if (!cache[name] || cache[name].mt !== mt) cache[name] = {mt, v: JSON.parse(fs.readFileSync(f, 'utf8')), derived: {}};
  return cache[name];
}
const lottoDraws = () => load('draws.json');
const pensionDraws = () => load('pension720.json');

// ---------- 난수 (seed 지정 시 재현 가능) ----------
function makeRng(seed){
  if (seed === undefined || seed === null || seed === '') return Math.random;
  let h = 1779033703 ^ String(seed).length;
  for (const ch of String(seed)) { h = Math.imul(h ^ ch.charCodeAt(0), 3432918353); h = (h << 13) | (h >>> 19); }
  let a = (h >>> 0) || 1;
  return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// ---------- 로또 모델 ----------
function countsOf(ds){
  const freq = new Array(N+1).fill(0);
  const gaps = Array.from({length:7}, () => new Array(N+2).fill(0));
  for (const d of ds){
    let prev = 0;
    d.forEach((n,i) => { freq[n]++; gaps[i][n-prev]++; prev = n; });
    gaps[6][N+1-prev]++;
  }
  return {freq, gaps, T: ds.length};
}
function modelFrom(c){
  const {freq, gaps, T} = c;
  const lnum = Float64Array.from(freq, v => Math.log((v+1)/(T*6+N)));
  const lgap = gaps.map(g => Float64Array.from(g, v => Math.log((v+1)/(T+N))));
  const pnum = freq.map(v => (v+1)/(T*6+N));
  const pgap = gaps.map(g => g.map(v => (v+1)/(T+N)));
  return {freq, gaps, T, lnum, lgap, pnum, pgap};
}
const scoreOf = (m, c) => { let s = 0, p = 0; c.forEach((x,i) => { s += m.lnum[x] + m.lgap[i][x-p]; p = x; }); return s + m.lgap[6][N+1-p]; };

function enumerate(m, cb){
  const A=m.lnum, G0=m.lgap[0], G1=m.lgap[1], G2=m.lgap[2], G3=m.lgap[3], G4=m.lgap[4], G5=m.lgap[5], G6=m.lgap[6];
  for (let a=1;a<=40;a++){ const s1=A[a]+G0[a];
   for (let b=a+1;b<=41;b++){ const s2=s1+A[b]+G1[b-a];
    for (let c=b+1;c<=42;c++){ const s3=s2+A[c]+G2[c-b];
     for (let d=c+1;d<=43;d++){ const s4=s3+A[d]+G3[d-c];
      for (let e=d+1;e<=44;e++){ const s5=s4+A[e]+G4[e-d];
       for (let f=e+1;f<=45;f++) cb(s5+A[f]+G5[f-e]+G6[46-f], a,b,c,d,e,f);
  }}}}}
}
function rankOf(m, S){
  const A=m.lnum, G0=m.lgap[0], G1=m.lgap[1], G2=m.lgap[2], G3=m.lgap[3], G4=m.lgap[4], G5=m.lgap[5], G6=m.lgap[6];
  let cnt = 0;
  for (let a=1;a<=40;a++){ const s1=A[a]+G0[a]; if (s1<=S) continue;
   for (let b=a+1;b<=41;b++){ const s2=s1+A[b]+G1[b-a]; if (s2<=S) continue;
    for (let c=b+1;c<=42;c++){ const s3=s2+A[c]+G2[c-b]; if (s3<=S) continue;
     for (let d=c+1;d<=43;d++){ const s4=s3+A[d]+G3[d-c]; if (s4<=S) continue;
      for (let e=d+1;e<=44;e++){ const s5=s4+A[e]+G4[e-d]; if (s5<=S) continue;
       for (let f=e+1;f<=45;f++){ if (s5+A[f]+G5[f-e]+G6[46-f] > S) cnt++; }
  }}}}}
  return cnt + 1;
}
function topCombos(m, K=4000){
  let buf = [], thr = -Infinity;
  const c = [0,0,0,0,0,0];
  const trim = () => { buf.sort((a,b) => b.s-a.s); buf.length = Math.min(buf.length, K); thr = buf.length >= K ? buf[K-1].s : -Infinity; };
  (function rec(i, prev, s){
    const n = N - (5 - i);
    for (let x = prev+1; x <= n; x++){
      const ns = s + m.lnum[x] + m.lgap[i][x-prev] + (i === 5 ? m.lgap[6][N+1-x] : 0);
      c[i] = x;
      if (i === 5){ if (ns > thr){ buf.push({s:ns, c:c.slice()}); if (buf.length > K*2) trim(); } }
      else rec(i+1, x, ns);
    }
  })(0, 0, 0);
  trim();
  return buf;
}
const overlap = (a, b) => a.filter(x => b.includes(x)).length;
function pickDiverse(cands, maxOv, count){
  const res = [];
  for (const cd of cands){ if (res.every(r => overlap(r.c, cd.c) <= maxOv)){ res.push(cd); if (res.length === count) break; } }
  return res;
}
function sampleOne(m, rnd){
  const c = []; let prev = 0;
  for (let i=0;i<6;i++){
    const maxV = N - (5 - i), w = []; let tot = 0;
    for (let x=prev+1; x<=maxV; x++){ const v = m.pnum[x]*m.pgap[i][x-prev]*(i === 5 ? m.pgap[6][N+1-x] : 1); w.push(v); tot += v; }
    let r = rnd()*tot, k = 0; while (k < w.length-1 && r > w[k]) { r -= w[k]; k++; }
    prev += 1 + k; c.push(prev);
  }
  return c;
}
function sampleSets(m, maxOv, count, rnd){
  const res = []; let guard = 0;
  while (res.length < count && guard++ < 5000){ const c = sampleOne(m, rnd); if (res.every(r => overlap(r.c, c) <= maxOv)) res.push({c, s: scoreOf(m, c)}); }
  return res;
}

// ---------- 부족한 차이 채우기 ----------
const comb = (n, k) => { if (k<0||k>n) return 0; let r = 1; for (let i=1;i<=k;i++) r = r*(n-k+i)/i; return r; };
function deficitSets(ds, maxOv, alpha, count, rnd){
  const T = ds.length, c = countsOf(ds), tot = comb(45,6);
  const obsG = new Array(N+2).fill(0);
  for (let i=1;i<=5;i++) c.gaps[i].forEach((v,k) => { obsG[k] += v; });
  const dG = new Array(N+2).fill(0), dF = new Array(N+2).fill(0), eG = new Array(N+2).fill(0), eF = new Array(N+2).fill(0);
  for (let k=1;k<=40;k++){ eG[k] = T*(45-k)*comb(44-k,4)/tot; dG[k] = eG[k] - obsG[k]; }
  for (let a=1;a<=40;a++){ eF[a] = T*comb(45-a,5)/tot; dF[a] = eF[a] - c.gaps[0][a]; }
  const top = dG.map((v,k) => ({gap:k, shortfall: Math.round(v*10)/10})).slice(1,41).filter(x => x.shortfall > 0).sort((x,y) => y.shortfall-x.shortfall).slice(0,5);
  const pick = (lo, hi, d, e) => {
    let sd = 0, se = 0;
    for (let v=lo; v<=hi; v++){ sd += Math.max(0,d[v]); se += e[v]; }
    const w = []; let tot2 = 0;
    for (let v=lo; v<=hi; v++){ const x = alpha*(sd>0 ? Math.max(0,d[v])/sd : 0) + (1-alpha)*(se>0 ? e[v]/se : 1/(hi-lo+1)) + 1e-9; w.push(x); tot2 += x; }
    let r = rnd()*tot2, i = 0; while (i < w.length-1 && r > w[i]) { r -= w[i]; i++; }
    return lo + i;
  };
  const res = []; let guard = 0;
  while (res.length < count && guard++ < 5000){
    const cc = [pick(1,40,dF,eF)], used = [];
    for (let i=1;i<6;i++){ const k = pick(1, 45-(5-i)-cc[i-1], dG, eG); used.push(k); cc.push(cc[i-1]+k); }
    if (!res.every(r => overlap(r.c, cc) <= maxOv)) continue;
    dF[cc[0]] -= 1; used.forEach(k => { dG[k] -= 1; });
    res.push({c: cc});
  }
  return {sets: res, shortfalls: top};
}
function deficitModelFrom(c, alpha){
  const T = c.T, tot = comb(45,6), obsG = new Array(N+2).fill(0);
  for (let i=1;i<=5;i++) c.gaps[i].forEach((v,k) => { obsG[k] += v; });
  const EPS = 1e-9, mk = () => new Float64Array(N+2).fill(Math.log(EPS));
  const mix = (e, o) => { let sd = 0, se = 0; for (let v=1; v<=40; v++){ sd += Math.max(0, e[v]-o[v]); se += e[v]; }
    return v => alpha*(sd>0 ? Math.max(0,e[v]-o[v])/sd : 0) + (1-alpha)*e[v]/se + EPS; };
  const eG = [], eF = [];
  for (let v=1; v<=40; v++){ eG[v] = T*(45-v)*comb(44-v,4)/tot; eF[v] = T*comb(45-v,5)/tot; }
  const pG = mix(eG, obsG), pF = mix(eF, c.gaps[0]);
  const lg0 = mk(), lgk = mk();
  for (let v=1; v<=40; v++){ lg0[v] = Math.log(pF(v)); lgk[v] = Math.log(pG(v)); }
  return {lnum: new Float64Array(N+2), lgap: [lg0, lgk, lgk, lgk, lgk, lgk, new Float64Array(N+2)]};
}

// ---------- 상위 N개 조합에서 뽑기 ----------
const NB = 120000, OFF = 120, SC = 1000;
const bin = s => { const b = Math.floor((s+OFF)*SC); return b < 0 ? 0 : b >= NB ? NB-1 : b; };
function poolModel(ds, model, alpha){   // 모델과 점수 히스토그램은 데이터가 같으면 재사용
  const key = `pool:${model}:${alpha}:${ds.length}`;
  const store = lottoDraws().derived;
  if (!store[key]){
    const m = model === 'deficit' ? deficitModelFrom(countsOf(ds), alpha) : modelFrom(countsOf(ds));
    const hist = new Uint32Array(NB);
    enumerate(m, s => { hist[bin(s)]++; });
    store[key] = {m, hist};
  }
  return store[key];
}
function poolSets(ds, topN, maxOv, count, model, alpha, rnd){
  const {m, hist} = poolModel(ds, model, alpha);
  let cum = 0, tb = NB-1;
  for (let b=NB-1; b>=0; b--){ cum += hist[b]; if (cum >= topN){ tb = b; break; } }
  const R = 200, res = []; let seen = 0;
  enumerate(m, (s,a,b,c,d,e,f) => {
    if (bin(s) < tb) return;
    seen++;
    if (res.length < R) res.push([a,b,c,d,e,f]);
    else { const j = Math.floor(rnd()*seen); if (j < R) res[j] = [a,b,c,d,e,f]; }
  });
  for (let i=res.length-1;i>0;i--){ const j = Math.floor(rnd()*(i+1)); [res[i],res[j]] = [res[j],res[i]]; }
  const sets = [];
  for (const c of res){ if (sets.every(x => overlap(x, c) <= maxOv)){ sets.push(c); if (sets.length === count) break; } }
  return {poolSize: cum, sets: sets.map(c => ({c, rank: rankOf(m, scoreOf(m, c))}))};
}

// ---------- 다음 회차 ----------
function nextLotto(){
  const rows = lottoDraws().v, last = rows[rows.length-1];
  const [y,m,d] = last.d.split('-').map(Number);
  let no = last.no+1, dt = new Date(y,m-1,d+7,20,0,0);
  const now = new Date();
  while (now > dt){ no++; dt = new Date(dt.getFullYear(),dt.getMonth(),dt.getDate()+7,20,0,0); }
  return {round: no, drawDate: `${dt.getFullYear()}-${String(dt.getMonth()+1).padStart(2,'0')}-${String(dt.getDate()).padStart(2,'0')}`};
}
function nextPension(){
  const rows = pensionDraws().v, last = rows[rows.length-1];
  const [y,m,d] = last.d.split('-').map(Number);
  let no = last.no+1, dt = new Date(y,m-1,d+7,19,5,0);
  const now = new Date();
  while (now > dt){ no++; dt = new Date(dt.getFullYear(),dt.getMonth(),dt.getDate()+7,19,5,0); }
  return {round: no, drawDate: `${dt.getFullYear()}-${String(dt.getMonth()+1).padStart(2,'0')}-${String(dt.getDate()).padStart(2,'0')}`};
}

// ---------- 당첨 판정 ----------
function judge645(nums, win){
  const m = nums.filter(x => win.n.includes(x)).length, bonus = !!win.b && nums.includes(win.b);
  let rank = null;
  if (m === 6) rank = 1; else if (m === 5 && bonus) rank = 2; else if (m === 5) rank = 3; else if (m === 4) rank = 4; else if (m === 3) rank = 5;
  return {matched: m, bonusMatched: bonus, rank};
}
function judge720(c, win){
  const full = c.n.every((x,i) => x === win.n[i]);
  let k = 0; while (k < 6 && c.n[5-k] === win.n[5-k]) k++;
  const bonus = c.n.every((x,i) => x === win.b[i]);
  let rank = null;
  if (full && c.g === win.g) rank = '1등'; else if (full) rank = '2등'; else if (bonus) rank = '보너스'; else if (k >= 1) rank = ['', '7등','6등','5등','4등','3등'][k];
  return {rank, matchedTail: k, bonusMatched: bonus};
}

// ---------- 연금복권 모델 ----------
function pModel(ds){
  const g = new Array(6).fill(0), d = Array.from({length:6}, () => new Array(10).fill(0));
  ds.forEach(r => { g[r.g]++; r.n.forEach((x,i) => d[i][x]++); });
  const T = ds.length;
  return {pg: g.map((v,k) => k ? (v+1)/(T+5) : 0), pd: d.map(a => a.map(v => (v+1)/(T+10))), counts: {g, d, T}};
}
function pTop(m){
  let beam = [1,2,3,4,5].map(g => ({g, n: [], s: Math.log(m.pg[g])}));
  for (let i=0; i<6; i++){
    const nx = [];
    for (const b of beam) for (let x=0; x<10; x++) nx.push({g: b.g, n: b.n.concat(x), s: b.s + Math.log(m.pd[i][x])});
    nx.sort((a,b) => b.s - a.s); beam = nx.slice(0, 200);
  }
  return beam;
}
function pickPension(m, method, count, rnd){
  if (method === 'random'){
    const pick = w => { let r = rnd()*w.reduce((a,b)=>a+b,0), i = 0; while (i < w.length-1 && r > w[i]){ r -= w[i]; i++; } return i; };
    return Array.from({length:count}, () => ({g: 1+pick(m.pg.slice(1)), n: m.pd.map(w => pick(w))}));
  }
  const res = [];
  for (const c of pTop(m)){
    const same = r => (r.g === c.g ? 1 : 0) + r.n.filter((x,i) => x === c.n[i]).length;
    if (res.every(r => same(r) <= 4)){ res.push({g: c.g, n: c.n}); if (res.length === count) break; }
  }
  return res;
}

// ---------- HTTP ----------
class HttpError extends Error { constructor(status, msg){ super(msg); this.status = status; } }
const intParam = (q, name, def, lo, hi) => {
  if (q.get(name) === null || q.get(name) === '') return def;
  const v = Number(q.get(name));
  if (!Number.isInteger(v) || v < lo || v > hi) throw new HttpError(400, `${name} 는 ${lo}~${hi} 사이의 정수여야 합니다.`);
  return v;
};
const enumParam = (q, name, def, list) => {
  const v = q.get(name) ?? def;
  if (!list.includes(v)) throw new HttpError(400, `${name} 는 ${list.join(' | ')} 중 하나여야 합니다.`);
  return v;
};
const floatParam = (q, name, def, lo, hi) => {
  if (q.get(name) === null || q.get(name) === '') return def;
  const v = Number(q.get(name));
  if (!isFinite(v) || v < lo || v > hi) throw new HttpError(400, `${name} 는 ${lo}~${hi} 사이의 숫자여야 합니다.`);
  return v;
};
const lottoRange = q => { const k = intParam(q, 'range', 0, 0, 100000); const all = lottoDraws().v.map(d => d.n); return k ? all.slice(-k) : all; };
const gapsOf = c => c.map((x,i) => x - (i ? c[i-1] : 0));
const setOut = r => ({numbers: r.c, gaps: gapsOf(r.c), ...(r.rank ? {modelRank: r.rank, modelRankPercent: Math.round(r.rank/TOTAL*10000)/100} : {}), ...(r.s !== undefined ? {score: Math.round(r.s*1000)/1000} : {})});

const routes = [];
const route = (method, re, fn) => routes.push({method, re, fn});

route('GET', /^\/$/, () => ({
  name: 'Leafy Lucky API', disclaimer: DISCLAIMER,
  endpoints: [
    'GET  /health',
    'GET  /api/lotto/latest',
    'GET  /api/lotto/draws?from=&to=&limit=',
    'GET  /api/lotto/draws/{round}',
    'GET  /api/lotto/next',
    'GET  /api/lotto/recommend?method=prob|random|deficit|pool&count=5&overlap=3&range=0&mix=0.7&n=1000000&model=prob|deficit&seed=',
    'GET  /api/lotto/stats?range=0',
    'POST /api/lotto/check   {"numbers":[1,2,3,4,5,6],"round":1254}',
    'GET  /api/pension/latest',
    'GET  /api/pension/draws?from=&to=&limit=',
    'GET  /api/pension/draws/{round}',
    'GET  /api/pension/recommend?method=top|random&count=5&range=0&seed=',
    'POST /api/pension/check {"group":4,"digits":"408182","round":345}',
  ],
}));
route('GET', /^\/health$/, () => ({status: 'ok', lottoRounds: lottoDraws().v.length, pensionRounds: pensionDraws().v.length}));

route('GET', /^\/api\/lotto\/latest$/, () => { const v = lottoDraws().v; const l = v[v.length-1]; return {latest: {round: l.no, date: l.d, numbers: l.n, bonus: l.b}, next: nextLotto()}; });
route('GET', /^\/api\/lotto\/next$/, () => nextLotto());
route('GET', /^\/api\/lotto\/draws$/, (q) => {
  const v = lottoDraws().v, from = intParam(q, 'from', 1, 1, 1e6), to = intParam(q, 'to', v.length, 1, 1e6), limit = intParam(q, 'limit', 50, 1, 2000);
  const rows = v.filter(d => d.no >= from && d.no <= to).slice(-limit).map(d => ({round: d.no, date: d.d, numbers: d.n, bonus: d.b}));
  return {count: rows.length, draws: rows};
});
route('GET', /^\/api\/lotto\/draws\/(\d+)$/, (q, m) => {
  const d = lottoDraws().v.find(x => x.no === +m[1]); if (!d) throw new HttpError(404, '해당 회차가 없습니다.');
  return {round: d.no, date: d.d, numbers: d.n, bonus: d.b};
});
route('GET', /^\/api\/lotto\/stats$/, (q) => {
  const ds = lottoRange(q), c = countsOf(ds), T = c.T, tot = comb(45,6);
  const gaps = new Array(N+2).fill(0); for (let i=1;i<=5;i++) c.gaps[i].forEach((v,k) => { gaps[k] += v; });
  return {rounds: T,
    numberFrequency: c.freq.slice(1).map((v,i) => ({number: i+1, count: v, percent: Math.round(v/(T*6)*10000)/100})),
    gapDistribution: Array.from({length:40}, (_,i) => { const k = i+1; return {gap: k, count: gaps[k], theoretical: Math.round(T*(45-k)*comb(44-k,4)/tot*10)/10}; })};
});

route('GET', /^\/api\/lotto\/recommend$/, (q) => {
  const method = enumParam(q, 'method', 'prob', ['prob', 'random', 'deficit', 'pool']);
  const count = intParam(q, 'count', 5, 1, 10), maxOv = intParam(q, 'overlap', 3, 0, 5);
  const ds = lottoRange(q), rnd = makeRng(q.get('seed')), nd = nextLotto();
  const base = {round: nd.round, method, disclaimer: DISCLAIMER, params: {count, overlap: maxOv, rounds: ds.length}};
  if (method === 'prob') return {...base, sets: pickDiverse(topCombos(modelFrom(countsOf(ds))), maxOv, count).map(setOut)};
  if (method === 'random') return {...base, sets: sampleSets(modelFrom(countsOf(ds)), maxOv, count, rnd).map(setOut)};
  const mix = floatParam(q, 'mix', 0.7, 0, 1);
  if (method === 'deficit'){ const r = deficitSets(ds, maxOv, mix, count, rnd); return {...base, params: {...base.params, mix}, topShortfalls: r.shortfalls, sets: r.sets.map(setOut)}; }
  const topN = intParam(q, 'n', 1000000, 5, TOTAL), model = enumParam(q, 'model', 'prob', ['prob', 'deficit']);
  const all = lottoDraws().v.map(d => d.n);
  const r = poolSets(all, topN, maxOv, count, model, mix, rnd);   // 풀 방식은 항상 전체 회차로 학습
  return {...base, params: {count, overlap: maxOv, rounds: all.length, topN, model, mix}, poolSize: r.poolSize, sets: r.sets.map(setOut)};
});
route('POST', /^\/api\/lotto\/check$/, (q, m, body) => {
  const nums = body && body.numbers;
  if (!Array.isArray(nums) || nums.length !== 6 || new Set(nums).size !== 6 || !nums.every(x => Number.isInteger(x) && x >= 1 && x <= 45)) throw new HttpError(400, 'numbers 는 1~45 사이의 서로 다른 정수 6개여야 합니다.');
  const v = lottoDraws().v, no = body.round === undefined ? v[v.length-1].no : body.round;
  const win = v.find(d => d.no === no); if (!win) throw new HttpError(404, '해당 회차의 당첨 데이터가 아직 없습니다.');
  return {round: no, winning: {numbers: win.n, bonus: win.b}, numbers: nums.slice().sort((a,b) => a-b), result: judge645(nums, win)};
});

route('GET', /^\/api\/pension\/latest$/, () => { const v = pensionDraws().v, l = v[v.length-1]; return {latest: {round: l.no, date: l.d, group: l.g, digits: l.n.join(''), bonus: l.b.join('')}, next: nextPension()}; });
route('GET', /^\/api\/pension\/draws$/, (q) => {
  const v = pensionDraws().v, from = intParam(q, 'from', 1, 1, 1e6), to = intParam(q, 'to', v.length, 1, 1e6), limit = intParam(q, 'limit', 50, 1, 2000);
  const rows = v.filter(d => d.no >= from && d.no <= to).slice(-limit).map(d => ({round: d.no, date: d.d, group: d.g, digits: d.n.join(''), bonus: d.b.join('')}));
  return {count: rows.length, draws: rows};
});
route('GET', /^\/api\/pension\/draws\/(\d+)$/, (q, m) => {
  const d = pensionDraws().v.find(x => x.no === +m[1]); if (!d) throw new HttpError(404, '해당 회차가 없습니다.');
  return {round: d.no, date: d.d, group: d.g, digits: d.n.join(''), bonus: d.b.join('')};
});
route('GET', /^\/api\/pension\/recommend$/, (q) => {
  const method = enumParam(q, 'method', 'top', ['top', 'random']), count = intParam(q, 'count', 5, 1, 5);
  const k = intParam(q, 'range', 0, 0, 100000), all = pensionDraws().v, ds = k ? all.slice(-k) : all;
  const sets = pickPension(pModel(ds), method, count, makeRng(q.get('seed')));
  return {round: nextPension().round, method, disclaimer: DISCLAIMER, params: {count, rounds: ds.length}, sets: sets.map(r => ({group: r.g, digits: r.n.join(''), text: `${r.g}조 ${r.n.join('')}`}))};
});
route('POST', /^\/api\/pension\/check$/, (q, m, body) => {
  const g = body && body.group, digits = String((body && body.digits) ?? '');
  if (!Number.isInteger(g) || g < 1 || g > 5 || !/^\d{6}$/.test(digits)) throw new HttpError(400, 'group 는 1~5, digits 는 숫자 6자리 문자열이어야 합니다.');
  const v = pensionDraws().v, no = body.round === undefined ? v[v.length-1].no : body.round;
  const win = v.find(d => d.no === no); if (!win) throw new HttpError(404, '해당 회차의 당첨 데이터가 아직 없습니다.');
  return {round: no, winning: {group: win.g, digits: win.n.join(''), bonus: win.b.join('')}, ticket: {group: g, digits}, result: judge720({g, n: digits.split('').map(Number)}, win)};
});

function send(res, status, obj, pretty){
  const body = JSON.stringify(obj, null, pretty ? 2 : 0);
  res.writeHead(status, {'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': CORS_ORIGIN, 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, X-API-Key', 'Cache-Control': 'no-store'});
  res.end(body);
}
// ---------- 공개용 보호: 요청 제한(메모리, 서버 한 대 기준) + 선택적 API 키 ----------
const hits = new Map();
function limited(req, cost){
  if (!RATE_LIMIT) return 0;
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  const now = Date.now(), h = hits.get(ip) || {t: now, n: 0};
  if (now - h.t > 60000){ h.t = now; h.n = 0; }
  h.n += cost; hits.set(ip, h);
  if (hits.size > 5000) for (const [k, v] of hits) if (now - v.t > 60000) hits.delete(k);
  return h.n > RATE_LIMIT ? Math.ceil((h.t + 60000 - now) / 1000) : 0;
}
const server = http.createServer((req, res) => {
  if (req.method === 'OPTIONS') return send(res, 204, {});
  let u; try { u = new URL(req.url, 'http://localhost'); } catch (e) { return send(res, 400, {error: '잘못된 요청 주소입니다.'}); }
  const p = u.pathname.replace(/\/+$/, '') || '/';
  const matched = routes.filter(r => r.re.test(p));
  if (!matched.length) return send(res, 404, {error: '없는 주소입니다. GET / 에서 목록을 확인하세요.'});
  const r = matched.find(x => x.method === req.method);
  if (!r) return send(res, 405, {error: `${req.method} 는 지원하지 않습니다.`});
  if (p.startsWith('/api/')){
    if (API_KEY && (req.headers['x-api-key'] || u.searchParams.get('key')) !== API_KEY) return send(res, 401, {error: 'API 키가 필요합니다. X-API-Key 헤더로 보내세요.'});
    const wait = limited(req, u.searchParams.get('method') === 'pool' ? 6 : 1);
    if (wait) { res.setHeader('Retry-After', wait); return send(res, 429, {error: `요청이 너무 많아요. ${wait}초 뒤에 다시 시도하세요.`}); }
  }
  const run = body => { try { send(res, 200, r.fn(u.searchParams, p.match(r.re), body), u.searchParams.has('pretty')); } catch (e) { send(res, e.status || 500, {error: e.status ? e.message : '서버 오류가 발생했습니다.'}); if (!e.status) console.error(e); } };
  if (req.method === 'POST'){
    let data = ''; req.on('data', c => { data += c; if (data.length > 10000) req.destroy(); });
    req.on('end', () => { let body; try { body = data ? JSON.parse(data) : {}; } catch (e) { return send(res, 400, {error: 'JSON 형식이 아닙니다.'}); } run(body); });
  } else run();
});
if (require.main === module){
  const port = +process.env.PORT || 8787;
  server.listen(port, () => console.log(`Leafy Lucky API: http://localhost:${port}`));
}
module.exports = {server};
// 서버리스(Vercel 등)용: (req, res) 핸들러
module.exports.handler = (req, res) => server.emit('request', req, res);
