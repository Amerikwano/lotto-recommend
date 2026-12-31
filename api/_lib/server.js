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

const comb = (n, k) => { if (k<0||k>n) return 0; let r = 1; for (let i=1;i<=k;i++) r = r*(n-k+i)/i; return r; };

// ---------- 상위 N개 조합에서 뽑기 ----------
const NB = 120000, OFF = 120, SC = 1000;
const bin = s => { const b = Math.floor((s+OFF)*SC); return b < 0 ? 0 : b >= NB ? NB-1 : b; };
function poolModel(ds){   // 모델과 점수 히스토그램은 데이터가 같으면 재사용
  const key = `pool:${ds.length}`;
  const store = lottoDraws().derived;
  if (!store[key]){
    const m = modelFrom(countsOf(ds));
    const hist = new Uint32Array(NB);
    enumerate(m, s => { hist[bin(s)]++; });
    store[key] = {m, hist};
  }
  return store[key];
}
function poolSets(ds, topN, maxOv, count, rnd){
  const {m, hist} = poolModel(ds);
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

// ---------- 소수 개수 맞춰 뽑기 (앱 ③) ----------
const PRIMES = [2,3,5,7,11,13,17,19,23,29,31,37,41,43];
const primeCount = c => c.filter(x => PRIMES.includes(x)).length;
// arr 에서 가중치 wt 로 k개를 비복원 추출
function takeWeighted(arr, k, wt, rnd){
  const a = arr.slice(), out = [];
  for (let i=0;i<k;i++){
    let t = 0; for (const x of a) t += wt(x);
    let r = rnd()*t, j = 0; while (j < a.length-1 && r > wt(a[j])){ r -= wt(a[j]); j++; }
    out.push(a.splice(j,1)[0]);
  }
  return out;
}
function primeSets(ds, maxOv, count, want, weighted, rnd){
  const freq = countsOf(ds).freq, wt = n => weighted ? freq[n]+1 : 1;
  const NP = Array.from({length:N}, (_,i) => i+1).filter(n => !PRIMES.includes(n));
  const hyp = Array.from({length:7}, (_,k) => comb(14,k)*comb(31,6-k)/comb(45,6));
  const drawK = () => { let r = rnd(), k = 0; while (k < 6 && r > hyp[k]){ r -= hyp[k]; k++; } return k; };
  const res = []; let guard = 0;
  while (res.length < count && guard++ < 5000){
    const k = want === 'auto' ? drawK() : +want;
    const c = takeWeighted(PRIMES, k, wt, rnd).concat(takeWeighted(NP, 6-k, wt, rnd)).sort((a,b) => a-b);
    if (res.every(r => overlap(r.c, c) <= maxOv)) res.push({c});
  }
  return res;
}

// ---------- 푸리에 (앱 ④, 실험용: 직전 256회 · 센 주기 3개) ----------
const FFT_W = 256, FFT_K = 3, FFT_COS = Array.from({length:FFT_W}, (_,i) => Math.cos(2*Math.PI*i/FFT_W));
function fftScores(ds){
  const W = FFT_W, sc = new Array(N+1).fill(0), occ = Array.from({length:N+1}, () => []);
  ds.slice(-W).forEach((d,t) => d.forEach(n => occ[n].push(t)));
  for (let n=1;n<=N;n++){
    const F = [];
    for (let k=1;k<=W/2;k++){ let re = 0, im = 0; for (const t of occ[n]){ const a = (k*t)%W; re += FFT_COS[a]; im -= FFT_COS[(a+W*3/4)%W]; } F.push([re*re+im*im, re]); }
    sc[n] = occ[n].length/W + F.sort((a,b) => b[0]-a[0]).slice(0,FFT_K).reduce((a,x) => a + x[1]*2/W, 0);
  }
  return sc;
}
// 첫 세트는 점수 상위 6개(고정 규칙), 나머지는 상위 15개 안에서 점수 가중 추첨
function fourierSets(ds, maxOv, count, rnd){
  const sc = fftScores(ds), mn = Math.min(...sc.slice(1)), order = Array.from({length:N}, (_,i) => i+1).sort((a,b) => sc[b]-sc[a]);
  const res = [{c: order.slice(0,6).sort((a,b) => a-b), rule: 'fixed'}]; let guard = 0;
  while (res.length < count && guard++ < 5000){
    const c = takeWeighted(order.slice(0,15), 6, n => sc[n]-mn+1e-6, rnd).sort((a,b) => a-b);
    if (res.every(r => overlap(r.c, c) <= maxOv)) res.push({c, rule: 'weighted'});
  }
  return res;
}

// ---------- 덜 나눠 갖는 번호 (앱 ⑤) ----------
// 번호별 인기도(양수=인기). index.html 의 POP 과 같은 값, scripts/popularity.py 로 계산
const POP = [0,12,9,20,19,17,8,29,10,21,17,25,26,4,-9,-14,-4,22,9,5,6,-10,-14,-7,6,7,-2,14,-14,-31,-14,0,-10,9,-4,-14,-25,-7,-8,-6,3,-20,-14,-24,-22,-23];
const popOf = c => c.reduce((a,n) => a + POP[n], 0);
const plainShape = c => { const g = c.slice(1).map((x,i) => x-c[i]); return g.some((x,i) => x===1 && g[i+1]===1) || g.every(x => x===g[0]); };   // 3연속·등간격은 사람들이 고르기 쉬워 제외
let popDist = null;   // 전체 조합의 인기도 누적분포 {min, cdf[]} (번호를 하나씩 더해 가는 정확한 계산)
function popCdf(){
  if (popDist) return popDist;
  const OFFS = 200, cnt = Array.from({length:7}, () => new Float64Array(2*OFFS+1)); cnt[0][OFFS] = 1;
  for (let n=1;n<=N;n++) for (let k=6;k>=1;k--) for (let v=0;v<=2*OFFS;v++){ const f = v-POP[n]; if (f>=0 && f<=2*OFFS) cnt[k][v] += cnt[k-1][f]; }
  let a = 0; return popDist = {min: -OFFS, cdf: Array.from(cnt[6], x => (a += x)/TOTAL)};
}
function unpopularSets(percent, maxOv, count, rnd){
  const {min, cdf} = popCdf(), all = Array.from({length:N}, (_,i) => i+1), res = []; let guard = 0;
  while (res.length < count && guard++ < 50000){
    const c = takeWeighted(all, 6, () => 1, rnd).sort((a,b) => a-b), p = cdf[popOf(c)-min];
    if (p*100 > percent || plainShape(c) || !res.every(r => overlap(r.c, c) <= maxOv)) continue;
    res.push({c, p: Math.max(0.01, Math.round(p*10000)/100)});
  }
  return res;
}

// ---------- 종합 5세트 (앱 ★): 파트마다 점수가 가장 좋은 조합 1개씩 ----------
// cands 는 점수순 상위 목록이라, 그 안에서 더 높은 점수를 센 값이 곧 전체 순위 (동점은 묶음의 가운데)
const rankIn = (cands, s) => { let hi = 0, eq = 0; for (const x of cands){ if (x.s > s+1e-9) hi++; else if (x.s >= s-1e-9) eq++; else break; } return hi + Math.round((eq+1)/2); };
const flatModel = f => ({lnum: Float64Array.from({length:N+2}, (_,n) => n>=1 && n<=N ? f(n) : 0), lgap: Array.from({length:7}, () => new Float64Array(N+2))});
let popTop = null;   // 인기도는 고정값이라 한 번만 계산
function comboSets(ds, all, maxOv, model){
  const cand = topCombos(modelFrom(countsOf(ds)), 20000), cand2 = cand.filter(x => primeCount(x.c) === 2);
  const sc = fftScores(all), mx = Math.max(...sc.slice(1));
  const fixed = Array.from({length:N}, (_,i) => i+1).sort((a,b) => sc[b]-sc[a]).slice(0,6).sort((a,b) => a-b);
  popTop = popTop || topCombos(flatModel(n => -31-POP[n]), 20000);
  const sets = [];
  const add = (part, label, cands, f) => {
    const x = cands.find(y => sets.every(r => overlap(r.c, y.c) <= maxOv) && (!f || f(y.c)));
    if (x) sets.push({c: x.c, rank: rankIn(cands, x.s), part, label});
  };
  add('prob', '확률 최고', cand);
  if (model === 'prime') add('pool', '소수 개수 모델 최고', cand2);
  else if (model === 'fourier') add('pool', '푸리에 모델 다음 순위', topCombos(flatModel(n => sc[n]-mx), 4000), c => overlap(c, fixed) <= maxOv);   // 아래 푸리에 세트와도 겹침 제한
  else add('pool', '확률 모델 다음 순위', cand);
  { const x = cand2.find(y => sets.every(r => overlap(r.c, y.c) <= maxOv)); if (x) sets.push({c: x.c, rank: rankIn(cand, x.s), part: 'prime', label: '소수 2개 중 확률 최고'}); }
  sets.push({c: fixed, part: 'fourier', label: '푸리에 예측'});   // 고정 규칙이라 겹침 제한 제외
  add('unpopular', '덜 나눠 갖는 번호 최고', popTop, c => !plainShape(c));
  return sets;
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
    'GET  /api/lotto/recommend?method=prob|random|pool|prime|fourier|unpopular|combo&count=5&overlap=3&range=0&n=1000000&primes=auto&weight=even&percent=25&model=prob&seed=',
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
  const method = enumParam(q, 'method', 'prob', ['prob', 'random', 'pool', 'prime', 'fourier', 'unpopular', 'combo']);
  const count = intParam(q, 'count', 5, 1, 10), maxOv = intParam(q, 'overlap', 3, 0, 5);
  const ds = lottoRange(q), rnd = makeRng(q.get('seed')), nd = nextLotto();
  const base = {round: nd.round, method, disclaimer: DISCLAIMER, params: {count, overlap: maxOv, rounds: ds.length}};
  if (method === 'prob') return {...base, sets: pickDiverse(topCombos(modelFrom(countsOf(ds))), maxOv, count).map(setOut)};
  if (method === 'random') return {...base, sets: sampleSets(modelFrom(countsOf(ds)), maxOv, count, rnd).map(setOut)};
  if (method === 'prime'){
    const primes = enumParam(q, 'primes', 'auto', ['auto','0','1','2','3','4','5','6']), weight = enumParam(q, 'weight', 'even', ['even','freq']);
    return {...base, params: {...base.params, primes, weight}, sets: primeSets(ds, maxOv, count, primes, weight === 'freq', rnd).map(r => ({...setOut(r), primeCount: primeCount(r.c)}))};
  }
  if (method === 'fourier'){   // 항상 직전 256회로 계산
    const all = lottoDraws().v.map(d => d.n);
    return {...base, note: '실험용이에요. 효과가 검증되지 않았습니다.', params: {count, overlap: maxOv, rounds: FFT_W}, sets: fourierSets(all, maxOv, count, rnd).map(r => ({...setOut(r), rule: r.rule}))};
  }
  if (method === 'unpopular'){   // 인기도는 고정값이라 range 와 무관
    const percent = intParam(q, 'percent', 25, 5, 50);
    return {...base, note: '당첨 확률은 그대로이고, 당첨됐을 때 나눠 갖는 사람이 적은 편인 번호예요.', params: {count, overlap: maxOv, percent}, sets: unpopularSets(percent, maxOv, count, rnd).map(r => ({...setOut(r), popularityPercent: r.p}))};
  }
  if (method === 'combo'){   // 파트별 1세트씩 고정이라 count·seed 는 쓰지 않음
    const model = enumParam(q, 'model', 'prob', ['prob', 'prime', 'fourier']);
    return {...base, params: {count: 5, overlap: maxOv, rounds: ds.length, model}, sets: comboSets(ds, lottoDraws().v.map(d => d.n), maxOv, model).map(r => ({part: r.part, label: r.label, ...setOut(r)}))};
  }
  const topN = intParam(q, 'n', 1000000, 5, TOTAL), model = enumParam(q, 'model', 'prob', ['prob']);
  const all = lottoDraws().v.map(d => d.n);
  const r = poolSets(all, topN, maxOv, count, rnd);   // 풀 방식은 항상 전체 회차로 학습
  return {...base, params: {count, overlap: maxOv, rounds: all.length, topN, model}, poolSize: r.poolSize, sets: r.sets.map(setOut)};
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
