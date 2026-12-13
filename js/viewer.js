// Écran de broderie. Calques, de bas en haut :
//   1. le modèle d'origine (symboles compris), re-dessiné net selon le zoom
//   2. les cases faites, remplies de rouge
//   3. la grille noire, toujours au-dessus
// Tout est placé avec les positions exactes des lignes de la grille détectée :
// la case rouge et la case touchée sont exactement celles du modèle.

import { Viewport } from './viewport.js';
import { makeCanvas, thumbnail } from './importer.js';
import { Detail } from './source.js';
import { db } from './db.js';

const RED = '#e11d2e';

// premier indice k tel que a[k] > v (a croissant)
function upper(a, v) {
  let lo = 0, hi = a.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (a[m] <= v) lo = m + 1;
    else hi = m;
  }
  return lo;
}

/**
 * Netteté des symboles : beaucoup de modèles PDF contiennent, pour chaque case, une
 * petite image (souvent 32 × 32 px) : agrandie, elle devient floue. Une case contient
 * deux couleurs (le fond et le symbole) : on cherche ces deux couleurs, puis chaque
 * pixel prend la plus proche. Le contour du symbole redevient net à tout zoom.
 * @param c canvas du rendu, r région rendue (pixels de base), gx/gy lignes (pixels de base)
 */
function sharpenCells(c, r, gx, gy) {
  const k = c.width / r.w;
  if ((gx[gx.length - 1] - gx[0]) / (gx.length - 1) * k < 24) return; // cases petites : inutile
  const ctx = c.getContext('2d', { willReadFrequently: true });
  const img = ctx.getImageData(0, 0, c.width, c.height);
  const d = img.data, W = c.width, H = c.height;
  const col = (a) => {
    const out = [];
    for (let i = 0; i < a.length - 1; i++) {
      const p0 = Math.round((a[i] - (a === gx ? r.x : r.y)) * k), p1 = Math.round((a[i + 1] - (a === gx ? r.x : r.y)) * k);
      const lim = a === gx ? W : H;
      if (p1 <= 0 || p0 >= lim) continue;
      out.push([Math.max(0, p0), Math.min(lim, p1)]);
    }
    return out;
  };
  const cx = col(gx), cy = col(gy);
  const A = new Float64Array(4), B = new Float64Array(4);
  for (const [y0, y1] of cy) {
    for (const [x0, x1] of cx) {
      if (x1 - x0 < 4 || y1 - y0 < 4) continue;
      // marge : on évite les lignes de la grille du PDF au bord de la case
      const m = Math.max(1, Math.round((x1 - x0) * 0.08));
      const ax = x0 + m, bx = x1 - m, ay = y0 + m, by = y1 - m;
      const step = Math.max(1, Math.floor((bx - ax) / 24));
      // départ : pixel le plus sombre et le plus clair
      let lo = 1e9, hi = -1, pl = 0, ph = 0;
      for (let y = ay; y < by; y += step)
        for (let x = ax; x < bx; x += step) {
          const p = (y * W + x) * 4, l = d[p] * 3 + d[p + 1] * 6 + d[p + 2];
          if (l < lo) (lo = l), (pl = p);
          if (l > hi) (hi = l), (ph = p);
        }
      let c1 = [d[pl], d[pl + 1], d[pl + 2]], c2 = [d[ph], d[ph + 1], d[ph + 2]];
      for (let it = 0; it < 4; it++) {
        A.fill(0);
        B.fill(0);
        for (let y = ay; y < by; y += step)
          for (let x = ax; x < bx; x += step) {
            const p = (y * W + x) * 4, R = d[p], G = d[p + 1], Bl = d[p + 2];
            const e1 = (R - c1[0]) ** 2 + (G - c1[1]) ** 2 + (Bl - c1[2]) ** 2;
            const e2 = (R - c2[0]) ** 2 + (G - c2[1]) ** 2 + (Bl - c2[2]) ** 2;
            const T = e1 <= e2 ? A : B;
            T[0] += R;
            T[1] += G;
            T[2] += Bl;
            T[3]++;
          }
        if (A[3]) c1 = [A[0] / A[3], A[1] / A[3], A[2] / A[3]];
        if (B[3]) c2 = [B[0] / B[3], B[1] / B[3], B[2] / B[3]];
      }
      const dist = Math.abs(c1[0] - c2[0]) + Math.abs(c1[1] - c2[1]) + Math.abs(c1[2] - c2[2]);
      // case à deux couleurs : chaque pixel (bords compris) prend la plus proche
      if (dist >= 60) {
        for (let y = y0; y < y1; y++)
          for (let x = x0; x < x1; x++) {
            const p = (y * W + x) * 4, R = d[p], G = d[p + 1], Bl = d[p + 2];
            const e1 = (R - c1[0]) ** 2 + (G - c1[1]) ** 2 + (Bl - c1[2]) ** 2;
            const e2 = (R - c2[0]) ** 2 + (G - c2[1]) ** 2 + (Bl - c2[2]) ** 2;
            const t = e1 <= e2 ? c1 : c2;
            d[p] = t[0];
            d[p + 1] = t[1];
            d[p + 2] = t[2];
          }
      }
    }
  }
  ctx.putImageData(img, 0, 0);
}

export class PatternView {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {object} meta  @param {object} cells
   * @param {HTMLImageElement} baseImg image de la zone de grille (affichage immédiat)
   */
  constructor(canvas, meta, cells, baseImg, opts = {}) {
    this.meta = meta;
    this.cols = meta.cols;
    this.rows = meta.rows;
    // positions des lignes, relatives au coin haut-gauche de la grille
    this.xs = Float64Array.from(meta.grid.xs, (x) => x - meta.grid.xs[0]);
    this.ys = Float64Array.from(meta.grid.ys, (y) => y - meta.grid.ys[0]);
    this.gx = meta.grid.xs[0];
    this.gy = meta.grid.ys[0];
    this.empty = cells.empty;
    this.done = cells.done;
    this.baseImg = baseImg;
    this.source = null;
    this.detail = null;
    this.onChange = opts.onChange || (() => {});
    this.undoStack = [];
    this.press = -1;
    this.saveTimer = 0;
    this.opacity = meta.opacity || 1; // opacité du modèle

    // cases faites, 1 pixel par case (vue d'ensemble, quand les cases sont minuscules)
    this.doneLayer = makeCanvas(this.cols, this.rows);
    this.dctx = this.doneLayer.getContext('2d');
    this.dctx.fillStyle = RED;
    for (let k = 0; k < this.done.length; k++) if (this.done[k]) this.dctx.fillRect(k % this.cols, (k / this.cols) | 0, 1, 1);

    this.vp = new Viewport(canvas, {
      contentW: this.xs[this.cols],
      contentH: this.ys[this.rows],
      maxScale: 40,
      draw: (ctx, vp) => this.draw(ctx, vp),
      onTap: (x, y) => this.tap(x, y),
      onPress: (x, y) => {
        this.press = x === null ? -1 : this.cellAt(x, y);
        this.vp.request();
      },
    });
    this.vp.margins = opts.margins || { top: 0, bottom: 0 };
    this.vp.fit();
  }

  setOpacity(v) {
    this.opacity = v;
    this.meta.opacity = v;
    this.vp.request();
    this.scheduleSave();
  }

  /** Branche le modèle d'origine pour le rendu net au zoom. */
  setSource(source) {
    this.source = source;
    const gx = Array.from(this.xs, (x) => x + this.gx), gy = Array.from(this.ys, (y) => y + this.gy);
    this.detail = new Detail(source, () => this.vp.request(), (c, r) => sharpenCells(c, r, gx, gy));
    this.vp.request();
  }

  cellAt(x, y) {
    if (x < 0 || y < 0 || x >= this.xs[this.cols] || y >= this.ys[this.rows]) return -1;
    const i = Math.min(this.cols - 1, upper(this.xs, x) - 1), j = Math.min(this.rows - 1, upper(this.ys, y) - 1);
    if (i < 0 || j < 0) return -1;
    return j * this.cols + i;
  }

  tap(x, y) {
    const k = this.cellAt(x, y);
    if (k < 0) return;
    // Un carré rouge est verrouillé : on ne peut l'enlever qu'en mode « Déverrouiller ».
    // En mode « Déverrouiller », un toucher enlève un carré rouge et ne colorie rien.
    if (!!this.done[k] !== !!this.unlocked) {
      if (this.onRefused) this.onRefused(this.unlocked ? 'empty' : 'locked');
      return;
    }
    this.undoStack.push(k); // avant toggle : le bouton ↶ s'active tout de suite
    if (this.undoStack.length > 500) this.undoStack.shift();
    this.toggle(k);
  }

  toggle(k) {
    const on = !this.done[k];
    this.done[k] = on ? 1 : 0;
    const i = k % this.cols, j = (k / this.cols) | 0;
    if (on) this.dctx.fillRect(i, j, 1, 1);
    else this.dctx.clearRect(i, j, 1, 1);
    if (!this.empty[k]) this.meta.done += on ? 1 : -1;
    this.vp.request();
    this.onChange();
    this.scheduleSave();
  }

  undo() {
    const k = this.undoStack.pop();
    if (k !== undefined) this.toggle(k);
  }

  canUndo() {
    return this.undoStack.length > 0;
  }

  scheduleSave() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.save(), 600);
  }

  async save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = 0;
    this.meta.updatedAt = Date.now();
    await db.saveProgress(this.meta, this.meta.id, this.done);
  }

  /** Met à jour la miniature de la liste. */
  async saveThumb() {
    if (!this.baseImg) return;
    const g = { xs: this.xs, ys: this.ys };
    const c = thumbnail(this.baseImg, this.baseImg.naturalWidth || this.baseImg.width, this.baseImg.naturalHeight || this.baseImg.height, g, this.done);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.85));
    if (!blob) return;
    await db.putBlob(this.meta.id + ':thumb', { type: blob.type, data: await blob.arrayBuffer() });
  }

  destroy() {
    this.vp.destroy();
    if (this.detail) this.detail.destroy();
    if (this.source) this.source.close();
  }

  draw(ctx, vp) {
    const d = vp.dpr;
    const cw = vp.c.width, ch = vp.c.height;
    ctx.fillStyle = '#efe7d8';
    ctx.fillRect(0, 0, cw, ch);
    const xs = this.xs, ys = this.ys, cols = this.cols, rows = this.rows;
    const k = vp.scale * d; // pixels écran (physiques) par pixel du modèle
    const ox = vp.ox * d, oy = vp.oy * d;
    // même arrondi pour tous les calques : rouge et grille tombent pile ensemble
    const X = (i) => Math.round(ox + xs[i] * k);
    const Y = (j) => Math.round(oy + ys[j] * k);
    const W = xs[cols], H = ys[rows];

    // cases visibles
    const i0 = Math.max(0, upper(xs, -ox / k) - 1), i1 = Math.min(cols, upper(xs, (cw - ox) / k));
    const j0 = Math.max(0, upper(ys, -oy / k) - 1), j1 = Math.min(rows, upper(ys, (ch - oy) / k));
    if (i1 <= i0 || j1 <= j0) return;

    // 1. modèle d'origine
    ctx.fillStyle = '#fff';
    ctx.fillRect(X(0), Y(0), X(cols) - X(0), Y(rows) - Y(0));
    if (this.baseImg) {
      const bw = this.baseImg.naturalWidth || this.baseImg.width, bh = this.baseImg.naturalHeight || this.baseImg.height;
      const sx = bw / W, sy = bh / H;
      // seulement la partie visible
      const ax = Math.max(0, -ox / k), ay = Math.max(0, -oy / k);
      const bx = Math.min(W, (cw - ox) / k), by = Math.min(H, (ch - oy) / k);
      ctx.globalAlpha = this.opacity;
      if (bx > ax && by > ay) {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(this.baseImg, ax * sx, ay * sy, (bx - ax) * sx, (by - ay) * sy, ox + ax * k, oy + ay * k, (bx - ax) * k, (by - ay) * k);
      }
      if (this.detail) {
        // rendu net de la zone visible (en pixels de l'image de base complète)
        this.detail.want(this.gx + ax, this.gy + ay, bx - ax, by - ay, k);
        ctx.save();
        ctx.beginPath();
        ctx.rect(X(0), Y(0), X(cols) - X(0), Y(rows) - Y(0));
        ctx.clip();
        this.detail.draw(ctx, (x, y) => [ox + (x - this.gx) * k, oy + (y - this.gy) * k]);
        ctx.restore();
      }
      ctx.globalAlpha = 1;
    }

    // 2. cases faites : rouge plein
    const cell = (W / cols) * k;
    if (cell < 3) {
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(this.doneLayer, 0, 0, cols, rows, X(0), Y(0), X(cols) - X(0), Y(rows) - Y(0));
    } else {
      ctx.fillStyle = RED;
      for (let j = j0; j < j1; j++) {
        const row = j * cols, y = Y(j), h = Y(j + 1) - y;
        for (let i = i0; i < i1; i++) if (this.done[row + i]) ctx.fillRect(X(i), y, X(i + 1) - X(i), h);
      }
    }

    // 3. grille noire par-dessus tout
    ctx.fillStyle = '#000';
    const thin = Math.max(1, Math.round(cell * 0.05));
    const thick = Math.max(2, Math.round(cell * 0.1), thin + 1);
    const step = cell >= 4 ? 1 : cell * 5 >= 4 ? 5 : cell * 10 >= 4 ? 10 : 0;
    const top = Y(j0), bot = Y(j1), left = X(i0), right = X(i1);
    if (step) {
      for (let i = Math.ceil(i0 / step) * step; i <= i1; i += step) {
        const w = i % 10 === 0 || i === cols ? thick : thin;
        ctx.fillRect(X(i) - (w >> 1), top, w, bot - top);
      }
      for (let j = Math.ceil(j0 / step) * step; j <= j1; j += step) {
        const w = j % 10 === 0 || j === rows ? thick : thin;
        ctx.fillRect(left, Y(j) - (w >> 1), right - left, w);
      }
    }
    const b = thick;
    ctx.fillRect(X(0) - b, Y(0) - b, X(cols) - X(0) + 2 * b, b);
    ctx.fillRect(X(0) - b, Y(rows), X(cols) - X(0) + 2 * b, b);
    ctx.fillRect(X(0) - b, Y(0), b, Y(rows) - Y(0));
    ctx.fillRect(X(cols), Y(0), b, Y(rows) - Y(0));

    // 4. case sous le doigt
    if (this.press >= 0) {
      const i = this.press % cols, j = (this.press / cols) | 0;
      const lw = Math.max(2, Math.round(2.5 * d));
      ctx.strokeStyle = this.done[this.press] ? '#fff' : RED;
      ctx.lineWidth = lw;
      ctx.strokeRect(X(i) - lw / 2, Y(j) - lw / 2, X(i + 1) - X(i) + lw, Y(j + 1) - Y(j) + lw);
    }
  }
}
