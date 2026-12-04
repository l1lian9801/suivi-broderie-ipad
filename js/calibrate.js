// Écran de vérification de la grille après import.
// Le modèle est affiché avec la grille détectée en surimpression ; on peut zoomer
// pour vérifier, corriger le nombre de colonnes / lignes et déplacer les coins.

import { Viewport } from './viewport.js';
import { uniform } from './importer.js';
import { Detail } from './source.js';

export class Calibrator {
  /** @param source modèle (source.js) dont l'image de base est déjà rendue */
  constructor(canvas, source, grid, onChange) {
    const src = source.base;
    this.src = src;
    this.detail = new Detail(source, () => this.vp.request());
    this.grid = grid;
    this.onChange = onChange || (() => {});
    this.adjust = false;
    this.vp = new Viewport(canvas, {
      contentW: src.width,
      contentH: src.height,
      maxScale: 12,
      draw: (ctx, vp) => this.draw(ctx, vp),
      grab: (sx, sy) => this.grab(sx, sy),
    });
  }

  get cols() {
    return this.grid.xs.length - 1;
  }
  get rows() {
    return this.grid.ys.length - 1;
  }
  get box() {
    const { xs, ys } = this.grid;
    return [xs[0], ys[0], xs[xs.length - 1], ys[ys.length - 1]];
  }

  setCount(cols, rows) {
    cols = Math.max(1, Math.min(2000, cols));
    rows = Math.max(1, Math.min(2000, rows));
    const [x0, y0, x1, y1] = this.box;
    this.grid = uniform(x0, y0, x1, y1, cols, rows);
    this.vp.request();
    this.onChange();
  }

  setAdjust(on) {
    this.adjust = on;
    this.vp.request();
  }

  grab(sx, sy) {
    if (!this.adjust) return null;
    const [x0, y0, x1, y1] = this.box;
    const vp = this.vp;
    const corners = [
      [x0, y0, 0, 0],
      [x1, y0, 1, 0],
      [x0, y1, 0, 1],
      [x1, y1, 1, 1],
    ];
    let best = null, bd = 44;
    for (const c of corners) {
      const d = Math.hypot(vp.ox + c[0] * vp.scale - sx, vp.oy + c[1] * vp.scale - sy);
      if (d < bd) (bd = d), (best = c);
    }
    if (!best) return null;
    const [, , cx, cy] = best;
    const start = this.toContent(sx, sy);
    const box0 = this.box;
    return {
      move: (x, y) => {
        const b = [...box0];
        const dx = x - start[0], dy = y - start[1];
        if (cx) b[2] = Math.max(b[0] + 5, box0[2] + dx);
        else b[0] = Math.min(b[2] - 5, box0[0] + dx);
        if (cy) b[3] = Math.max(b[1] + 5, box0[3] + dy);
        else b[1] = Math.min(b[3] - 5, box0[1] + dy);
        this.grid = uniform(b[0], b[1], b[2], b[3], this.cols, this.rows);
        this.onChange();
      },
      end: () => {},
    };
  }

  toContent(sx, sy) {
    return this.vp.toContent(sx, sy);
  }

  destroy() {
    this.vp.destroy();
    this.detail.destroy();
  }

  draw(ctx, vp) {
    const d = vp.dpr;
    ctx.fillStyle = '#26211f';
    ctx.fillRect(0, 0, vp.c.width, vp.c.height);
    ctx.setTransform(vp.scale * d, 0, 0, vp.scale * d, vp.ox * d, vp.oy * d);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.src, 0, 0);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    // rendu net de la partie visible quand on zoome
    const ax = Math.max(0, -vp.ox / vp.scale), ay = Math.max(0, -vp.oy / vp.scale);
    const bx = Math.min(this.src.width, (vp.W - vp.ox) / vp.scale), by = Math.min(this.src.height, (vp.H - vp.oy) / vp.scale);
    if (bx > ax && by > ay) this.detail.want(ax, ay, bx - ax, by - ay, vp.scale * d);
    this.detail.draw(ctx, (x, y) => [(vp.ox + x * vp.scale) * d, (vp.oy + y * vp.scale) * d]);

    const { xs, ys } = this.grid;
    const sx = (x) => (vp.ox + x * vp.scale) * d, sy = (y) => (vp.oy + y * vp.scale) * d;
    const [x0, y0, x1, y1] = this.box;
    // assombrit ce qui est hors grille
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    const W = vp.c.width, H = vp.c.height;
    ctx.fillRect(0, 0, W, sy(y0));
    ctx.fillRect(0, sy(y1), W, H - sy(y1));
    ctx.fillRect(0, sy(y0), sx(x0), sy(y1) - sy(y0));
    ctx.fillRect(sx(x1), sy(y0), W - sx(x1), sy(y1) - sy(y0));

    // lignes détectées
    const cell = (xs[xs.length - 1] - xs[0]) / (xs.length - 1) * vp.scale;
    const every = cell * d >= 3 ? 1 : 10;
    ctx.fillStyle = 'rgba(236, 0, 140, 0.85)';
    const lw = Math.max(1, Math.round(d));
    for (let i = 0; i < xs.length; i += i === xs.length - 1 ? 1 : 1) {
      if (i % every && i !== xs.length - 1) continue;
      ctx.fillRect(Math.round(sx(xs[i])) - (lw >> 1), sy(y0), lw, sy(y1) - sy(y0));
    }
    for (let j = 0; j < ys.length; j++) {
      if (j % every && j !== ys.length - 1) continue;
      ctx.fillRect(sx(x0), Math.round(sy(ys[j])) - (lw >> 1), sx(x1) - sx(x0), lw);
    }
    // cadre
    ctx.strokeStyle = '#ec008c';
    ctx.lineWidth = 3 * d;
    ctx.strokeRect(sx(x0), sy(y0), sx(x1) - sx(x0), sy(y1) - sy(y0));
    if (this.adjust) {
      for (const [x, y] of [
        [x0, y0],
        [x1, y0],
        [x0, y1],
        [x1, y1],
      ]) {
        ctx.beginPath();
        ctx.arc(sx(x), sy(y), 14 * d, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255,255,255,0.9)';
        ctx.fill();
        ctx.lineWidth = 4 * d;
        ctx.strokeStyle = '#ec008c';
        ctx.stroke();
      }
    }
  }
}
