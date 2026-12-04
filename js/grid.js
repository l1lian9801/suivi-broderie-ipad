// Détection automatique de la grille de carrés d'un modèle de broderie.
//
// Principe : une ligne de grille verticale est plus sombre que ses voisins de
// gauche et de droite, et cela sur presque toute la hauteur de la grille.
// Pour chaque colonne de pixels on compte donc le nombre de lignes de pixels
// où elle forme un « creux » de luminosité. Les lignes de grille ressortent
// comme des pics réguliers ; on estime leur espacement puis on garde la plus
// longue suite de pics régulièrement espacés. Idem pour les lignes horizontales.

const VALLEY_MIN = 10; // contraste minimal (0-255) pour compter un creux
const MIN_CELLS = 3;

function toGray(img) {
  const { data, width, height } = img;
  const g = new Uint8Array(width * height);
  for (let i = 0, j = 0; i < g.length; i++, j += 4) {
    // fond transparent = blanc
    const a = data[j + 3] / 255;
    const l = (data[j] * 299 + data[j + 1] * 587 + data[j + 2] * 114) / 1000;
    g[i] = l * a + 255 * (1 - a);
  }
  return g;
}

// Nombre de « creux » par colonne (axis = 'x') ou par ligne (axis = 'y'),
// limité au rectangle [a0,a1) x [b0,b1) (a = axe mesuré, b = axe parcouru).
function profile(g, w, h, axis, a0, a1, b0, b1) {
  const dark = new Float32Array(axis === 'x' ? w : h);
  const light = new Float32Array(axis === 'x' ? w : h);
  const R = 6; // demi-largeur max d'une ligne épaisse
  if (axis === 'x') {
    for (let y = b0; y < b1; y++) {
      const row = y * w;
      for (let x = Math.max(a0, R); x < Math.min(a1, w - R); x++) {
        const v = g[row + x];
        let L = 0, Rr = 0, l2 = 255, r2 = 255;
        for (let d = 2; d <= R; d++) {
          const l = g[row + x - d], r = g[row + x + d];
          if (l > L) L = l;
          if (r > Rr) Rr = r;
          if (l < l2) l2 = l;
          if (r < r2) r2 = r;
        }
        // ligne plus sombre que les deux côtés (cas courant)…
        if (Math.min(L, Rr) - v > VALLEY_MIN) dark[x]++;
        // …ou plus claire (ligne claire sur des carrés colorés)
        else if (v - Math.max(l2, r2) > VALLEY_MIN) light[x]++;
      }
    }
  } else {
    for (let y = Math.max(a0, R); y < Math.min(a1, h - R); y++) {
      const row = y * w;
      let c = 0, cl = 0;
      for (let x = b0; x < b1; x++) {
        const v = g[row + x];
        let U = 0, D = 0, u2 = 255, d2 = 255;
        for (let d = 2; d <= R; d++) {
          const u = g[row - d * w + x], dn = g[row + d * w + x];
          if (u > U) U = u;
          if (dn > D) D = dn;
          if (u < u2) u2 = u;
          if (dn < d2) d2 = dn;
        }
        if (Math.min(U, D) - v > VALLEY_MIN) c++;
        else if (v - Math.max(u2, d2) > VALLEY_MIN) cl++;
      }
      dark[y] = c;
      light[y] = cl;
    }
  }
  const both = new Float32Array(dark.length);
  for (let i = 0; i < both.length; i++) both[i] = dark[i] + light[i];
  return { dark, light, both };
}

function findPeaks(s, thr) {
  const peaks = [];
  for (let i = 1; i < s.length - 1; i++) {
    const v = s[i];
    if (v < thr) continue;
    if (v >= s[i - 1] && v > s[i + 1]) {
      // position sub-pixel (parabole) + centre des plateaux
      let j = i;
      while (j > 0 && s[j - 1] === v) j--;
      let pos = (i + j) / 2;
      if (j === i) {
        const a = s[i - 1], b = v, c = s[i + 1];
        const den = a - 2 * b + c;
        if (den !== 0) pos = i + Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / den));
      }
      peaks.push({ pos, v });
    }
  }
  // fusionne les pics trop proches (bords d'une ligne épaisse)
  const merged = [];
  for (const p of peaks) {
    const last = merged[merged.length - 1];
    if (last && p.pos - last.pos < 3) {
      if (p.v > last.v) merged[merged.length - 1] = p;
    } else merged.push(p);
  }
  return merged;
}

function estimatePeriod(pos) {
  const diffs = [];
  for (let i = 1; i < pos.length; i++) diffs.push(pos[i] - pos[i - 1]);
  if (diffs.length < 2) return 0;
  let best = 0, bestCount = 0;
  for (const d of diffs) {
    if (d < 4) continue;
    let c = 0;
    for (const e of diffs) if (Math.abs(e - d) <= Math.max(1, d * 0.12)) c++;
    if (c > bestCount || (c === bestCount && d < best)) {
      best = d;
      bestCount = c;
    }
  }
  if (bestCount < 2) return 0;
  const close = diffs.filter((e) => Math.abs(e - best) <= Math.max(1, best * 0.12));
  close.sort((a, b) => a - b);
  return close[close.length >> 1];
}

// Plus longue suite de pics espacés de ~k*P (k = 1..3, trous comblés).
function chain(peaks, P) {
  const n = peaks.length;
  const best = new Array(n);
  let top = -1, vmax = 0;
  for (const p of peaks) if (p.v > vmax) vmax = p.v;
  // score = nombre de lignes, départagé par la force des pics et la régularité
  const bonus = (i, err) => 0.5 * (peaks[i].v / vmax) - 0.5 * err;
  for (let i = 0; i < n; i++) {
    best[i] = { n: 1, sc: 1 + bonus(i, 0), prev: -1 };
    for (let j = i - 1; j >= 0; j--) {
      const d = peaks[i].pos - peaks[j].pos;
      if (d > 3.3 * P) break;
      const k = Math.round(d / P);
      if (k < 1 || k > 3) continue;
      const err = Math.abs(d - k * P);
      if (err > Math.max(1.5, 0.18 * P)) continue;
      const sc = best[j].sc + 1 + bonus(i, err / P);
      if (sc > best[i].sc) best[i] = { n: best[j].n + 1, sc, prev: j };
    }
    if (top < 0 || best[i].sc > best[top].sc) top = i;
  }
  if (top < 0) return null;
  const idx = [];
  for (let i = top; i >= 0; i = best[i].prev) idx.push(i);
  idx.reverse();
  const lines = [];
  for (let t = 0; t < idx.length; t++) {
    const p = peaks[idx[t]].pos;
    if (t > 0) {
      const q = lines[lines.length - 1];
      const k = Math.round((p - q) / P);
      for (let m = 1; m < k; m++) lines.push(q + ((p - q) * m) / k);
    }
    lines.push(p);
  }
  return lines;
}

function localMax(score, pos) {
  const i = Math.round(pos);
  let m = 0;
  for (let k = i - 1; k <= i + 1; k++) if (k >= 0 && k < score.length && score[k] > m) m = score[k];
  return m;
}

// Si une ligne sur 2 (ou 3) est nettement plus faible, ce ne sont pas des lignes de
// grille mais des symboles au milieu des carrés : on garde la série forte.
function dropSubPeriod(score, lines, P) {
  for (let iter = 0; iter < 3; iter++) {
    let changed = false;
    for (const m of [2, 3]) {
      if (lines.length < m * 4) continue;
      const sum = new Array(m).fill(0), cnt = new Array(m).fill(0);
      lines.forEach((l, i) => {
        sum[i % m] += localMax(score, l);
        cnt[i % m]++;
      });
      const means = sum.map((v, i) => v / cnt[i]);
      const best = means.indexOf(Math.max(...means));
      if (means.every((v, i) => i === best || v < 0.7 * means[best])) {
        lines = lines.filter((_, i) => i % m === best);
        P *= m;
        changed = true;
        break;
      }
    }
    if (!changed) break;
  }
  return { lines, P };
}

// Une grille candidate remplace la précédente seulement si elle couvre nettement plus
// de place (les essais sont faits du plus fiable au moins fiable).
const span = (r) => r.lines[r.lines.length - 1] - r.lines[0];
function better(r, best) {
  return !best || span(r) > span(best) * 1.15;
}

function findCandidates(score) {
  let max = 0;
  for (const v of score) if (v > max) max = v;
  if (max < 10) return [];
  // Les lignes de grille traversent toute la grille : ce sont les pics les plus hauts.
  // Plusieurs seuils sont essayés, on garde la plus longue série régulière.
  const all = findPeaks(score, max * 0.2).map((p) => p.v).sort((a, b) => b - a);
  const ref = all[Math.min(all.length - 1, 8)] || max;
  const out = [];
  for (const thr of [ref * 0.5, max * 0.35, max * 0.2]) {
    const peaks = findPeaks(score, thr);
    if (peaks.length < MIN_CELLS + 1) continue;
    const P0 = estimatePeriod(peaks.map((p) => p.pos));
    if (!P0) continue;
    const chained = chain(peaks, P0);
    if (!chained) continue;
    const { lines, P } = dropSubPeriod(score, chained, P0);
    if (lines.length >= MIN_CELLS + 2) out.push({ lines, P });
  }
  return out;
}

// Grilles très fines : les symboles au centre des carrés peuvent ressembler à des lignes.
// Les grosses lignes (tous les 10 carrés, parfois 5) sont, elles, fiables : on les
// découpe en 10 (ou 5) et on prolonge aux bords jusqu'au cadre.
function subdivide(coarse, N, s) {
  const L = coarse.lines;
  const lines = [];
  for (let i = 0; i < L.length - 1; i++) for (let k = 0; k < N; k++) lines.push(L[i] + ((L[i + 1] - L[i]) * k) / N);
  lines.push(L[L.length - 1]);
  const Pf = coarse.P / N;
  const ref = median(L.map((x) => localMax(s, x)));
  // position prévue (phase donnée par les grosses lignes), gardée seulement si le
  // profil y montre quelque chose (sinon on est sorti de la grille)
  const near = (pos) => {
    if (pos < 0 || pos >= s.length) return null;
    return localMax(s, pos) >= ref * 0.25 ? pos : null;
  };
  for (let k = 0; k < N; k++) {
    const p = near(lines[lines.length - 1] + Pf);
    if (p === null) break;
    lines.push(p);
  }
  for (let k = 0; k < N; k++) {
    const p = near(lines[0] - Pf);
    if (p === null) break;
    lines.unshift(p);
  }
  return { lines, P: Pf };
}

function pickLines(pr) {
  const cands = [];
  for (const k of ['dark', 'light', 'both']) for (const c of findCandidates(pr[k])) cands.push(c);
  if (!cands.length) return null;
  let best = null;
  for (const c of cands) if (better(c, best)) best = c;
  // grosses lignes = la série la plus espacée qui couvre toute la grille
  const maxSpan = Math.max(...cands.map(span));
  const coarse = cands.filter((c) => span(c) >= maxSpan * 0.85).sort((a, b) => b.P - a.P)[0];
  let N = 0;
  for (const n of [10, 5]) {
    for (const f of cands) {
      const q = coarse.P / f.P;
      for (const k of [1, 2, 3]) if (Math.abs(q - n * k) < q * 0.06) N = n;
    }
    if (N) break;
  }
  if (N && coarse.lines.length >= 2) {
    const sub = subdivide(coarse, N, pr.both);
    if (sub.lines.length > best.lines.length) best = sub;
  }
  return best;
}

function median(a) {
  const b = [...a].sort((x, y) => x - y);
  return b[b.length >> 1];
}

function edgeFraction(g, w, h, axis, q, b0, b1) {
  let best = 0;
  const lo = Math.floor(b0), hi = Math.ceil(b1);
  for (let o = -1; o <= 1; o++) {
    const p = Math.round(q) + o;
    const lim = axis === 'x' ? w : h;
    if (p < 3 || p >= lim - 3) continue;
    let c = 0, n = 0;
    for (let t = lo; t < hi; t++) {
      let a, v, b;
      if (axis === 'x') {
        const i = t * w + p;
        a = g[i - 3]; v = g[i]; b = g[i + 3];
      } else {
        const i = p * w + t;
        a = g[i - 3 * w]; v = g[i]; b = g[i + 3 * w];
      }
      n++;
      if (Math.abs(a - b) > 20 || Math.min(a, b) - v > VALLEY_MIN || v - Math.max(a, b) > VALLEY_MIN) c++;
    }
    if (n && c / n > best) best = c / n;
  }
  return best;
}

function extendEdges(g, w, h, axis, lines, other) {
  const out = [...lines];
  const diffs = [];
  for (let i = 1; i < out.length; i++) diffs.push(out[i] - out[i - 1]);
  const P = median(diffs);
  const b0 = other[0], b1 = other[other.length - 1];
  for (let k = 0; k < 2; k++) {
    if (edgeFraction(g, w, h, axis, out[0] - P, b0, b1) > 0.5) out.unshift(out[0] - P);
    else break;
  }
  for (let k = 0; k < 2; k++) {
    if (edgeFraction(g, w, h, axis, out[out.length - 1] + P, b0, b1) > 0.5) out.push(out[out.length - 1] + P);
    else break;
  }
  return out;
}

/**
 * @param {ImageData} img page rendue (fond blanc)
 * @returns {{xs:number[], ys:number[]} | null} positions des lignes, normalisées 0..1
 */
export function detectGrid(img) {
  const w = img.width, h = img.height;
  const g = toGray(img);
  let xr = [0, w], yr = [0, h];
  let res = null;
  for (let pass = 0; pass < 3; pass++) {
    const px = profile(g, w, h, 'x', xr[0], xr[1], yr[0], yr[1]);
    const py = profile(g, w, h, 'y', yr[0], yr[1], xr[0], xr[1]);
    // lignes sombres, claires, ou les deux : on garde la grille la plus étendue / la plus juste
    const X = pickLines(px), Y = pickLines(py);
    if (!X || !Y) break;
    res = { xs: X.lines, ys: Y.lines };
    const mx = Math.max(X.P, 8), my = Math.max(Y.P, 8);
    const nxr = [Math.max(0, Math.floor(X.lines[0] - mx)), Math.min(w, Math.ceil(X.lines[X.lines.length - 1] + mx))];
    const nyr = [Math.max(0, Math.floor(Y.lines[0] - my)), Math.min(h, Math.ceil(Y.lines[Y.lines.length - 1] + my))];
    if (nxr[0] === xr[0] && nxr[1] === xr[1] && nyr[0] === yr[0] && nyr[1] === yr[1]) break;
    xr = nxr;
    yr = nyr;
  }
  if (!res) return null;
  // bords : une ligne claire entre la marge blanche et des carrés colorés n'est ni
  // plus sombre ni plus claire que ses deux voisins, on la cherche comme une « marche ».
  res.xs = extendEdges(g, w, h, 'x', res.xs, res.ys);
  res.ys = extendEdges(g, w, h, 'y', res.ys, res.xs);
  // écarte les fausses grilles (texte, tableaux de légende) : trop petites
  const spanX = (res.xs[res.xs.length - 1] - res.xs[0]) / w, spanY = (res.ys[res.ys.length - 1] - res.ys[0]) / h;
  if (spanX < 0.12 || spanY < 0.08 || res.xs.length < 5 || res.ys.length < 5) return null;
  // +0.5 : le pixel n° i couvre [i, i+1], son centre est en i + 0.5
  return { xs: res.xs.map((x) => (x + 0.5) / w), ys: res.ys.map((y) => (y + 0.5) / h) };
}

/**
 * Affine la position de chaque ligne sur l'image en pleine résolution (même nombre de
 * lignes : la progression est conservée). Centre de gravité du profil autour de la
 * position prévue.
 * @param {ImageData} img
 * @param {{xs:number[], ys:number[]}} grid normalisée 0..1
 */
export function refineGrid(img, grid) {
  const w = img.width, h = img.height;
  const g = toGray(img);
  const xs = grid.xs.map((x) => x * w - 0.5), ys = grid.ys.map((y) => y * h - 0.5);
  const x0 = Math.max(0, Math.floor(xs[0] - 8)), x1 = Math.min(w, Math.ceil(xs[xs.length - 1] + 8));
  const y0 = Math.max(0, Math.floor(ys[0] - 8)), y1 = Math.min(h, Math.ceil(ys[ys.length - 1] + 8));
  const px = profile(g, w, h, 'x', x0, x1, Math.max(0, Math.floor(ys[0])), Math.min(h, Math.ceil(ys[ys.length - 1])));
  const py = profile(g, w, h, 'y', y0, y1, Math.max(0, Math.floor(xs[0])), Math.min(w, Math.ceil(xs[xs.length - 1])));
  const fix = (lines, prof) => {
    const s = prof.both;
    const out = lines.map((p, i) => {
      const P = i > 0 ? p - lines[i - 1] : lines[1] - lines[0];
      // fenêtre étroite : la détection est déjà juste à ±1 pixel près, on évite ainsi
      // d'être attiré par les symboles voisins
      const rad = Math.max(1.5, Math.min(3, P * 0.15));
      const a = Math.max(0, Math.floor(p - rad)), b = Math.min(s.length - 1, Math.ceil(p + rad));
      let m = 0;
      for (let k = a; k <= b; k++) if (s[k] > m) m = s[k];
      if (m <= 0) return p;
      let sw = 0, sx = 0;
      for (let k = a; k <= b; k++) {
        const v = s[k] - m * 0.7;
        if (v > 0) {
          sw += v;
          sx += v * k;
        }
      }
      return sw > 0 ? sx / sw : p;
    });
    return out;
  };
  const rx = fix(xs, px), ry = fix(ys, py);
  // garde-fou : si l'affinage casse l'ordre des lignes, on garde l'original
  const ok = (a) => a.every((v, i) => i === 0 || v > a[i - 1]);
  return {
    xs: (ok(rx) ? rx : xs).map((x) => (x + 0.5) / w),
    ys: (ok(ry) ? ry : ys).map((y) => (y + 0.5) / h),
  };
}

/** Grille régulière (correction manuelle) entre deux coins, en coordonnées normalisées. */
export function uniformGrid(x0, y0, x1, y1, cols, rows) {
  const xs = [], ys = [];
  for (let i = 0; i <= cols; i++) xs.push(x0 + ((x1 - x0) * i) / cols);
  for (let j = 0; j <= rows; j++) ys.push(y0 + ((y1 - y0) * j) / rows);
  return { xs, ys };
}
