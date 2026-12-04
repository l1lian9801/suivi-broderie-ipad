// Écran de broderie : modèle en cases de couleur, cases faites en rouge,
// grille noire par-dessus tout. Une unité du Viewport = une case.

import { Viewport } from './viewport.js';
import { colorBitmap, makeCanvas, thumbnail } from './importer.js';
import { db } from './db.js';

const RED = [225, 29, 46];

export class PatternView {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {object} meta  @param {object} cells  @param {ImageBitmap|HTMLImageElement|null} image modèle d'origine recalé
   */
  constructor(canvas, meta, cells, image, opts = {}) {
    this.meta = meta;
    this.cols = meta.cols;
    this.rows = meta.rows;
    this.colors = cells.colors;
    this.empty = cells.empty;
    this.done = cells.done;
    this.image = image;
    this.showOriginal = false;
    this.onChange = opts.onChange || (() => {});
    this.undoStack = [];
    this.press = -1;
    this.saveTimer = 0;

    this.colorLayer = colorBitmap(this.colors, this.cols, this.rows);
    this.doneLayer = makeCanvas(this.cols, this.rows);
    this.dctx = this.doneLayer.getContext('2d');
    this.px = this.dctx.createImageData(1, 1);
    this.px.data.set([...RED, 255]);
    const all = this.dctx.createImageData(this.cols, this.rows);
    for (let k = 0; k < this.done.length; k++)
      if (this.done[k]) {
        all.data[k * 4] = RED[0];
        all.data[k * 4 + 1] = RED[1];
        all.data[k * 4 + 2] = RED[2];
        all.data[k * 4 + 3] = 255;
      }
    this.dctx.putImageData(all, 0, 0);

    this.vp = new Viewport(canvas, {
      contentW: this.cols,
      contentH: this.rows,
      maxScale: 160,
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

  cellAt(x, y) {
    const i = Math.floor(x), j = Math.floor(y);
    if (i < 0 || j < 0 || i >= this.cols || j >= this.rows) return -1;
    return j * this.cols + i;
  }

  tap(x, y) {
    const k = this.cellAt(x, y);
    if (k < 0) return;
    this.toggle(k);
    this.undoStack.push(k);
    if (this.undoStack.length > 500) this.undoStack.shift();
  }

  toggle(k) {
    const on = !this.done[k];
    this.done[k] = on ? 1 : 0;
    const i = k % this.cols, j = (k / this.cols) | 0;
    if (on) this.dctx.putImageData(this.px, i, j);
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

  /** Met à jour la miniature de la liste (à la fermeture). */
  async saveThumb() {
    const c = thumbnail(this.colors, this.done, this.cols, this.rows);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    if (!blob) return;
    const rec = { type: blob.type, data: await blob.arrayBuffer() };
    await db.putBlob(this.meta.id + ':thumb', rec);
  }

  setOriginal(on) {
    this.showOriginal = on && !!this.image;
    this.vp.request();
  }

  destroy() {
    this.vp.destroy();
  }

  draw(ctx, vp) {
    const d = vp.dpr;
    const cw = vp.c.width, ch = vp.c.height;
    ctx.fillStyle = '#26211f';
    ctx.fillRect(0, 0, cw, ch);

    const s = vp.scale * d; // taille d'une case en pixels physiques
    const ox = vp.ox * d, oy = vp.oy * d;
    // bord exact de la colonne i / ligne j : même arrondi pour tous les calques
    const X = (i) => Math.round(ox + i * s);
    const Y = (j) => Math.round(oy + j * s);

    // cases visibles
    const i0 = Math.max(0, Math.floor(-ox / s)), i1 = Math.min(this.cols, Math.ceil((cw - ox) / s));
    const j0 = Math.max(0, Math.floor(-oy / s)), j1 = Math.min(this.rows, Math.ceil((ch - oy) / s));
    if (i1 <= i0 || j1 <= j0) return;
    const dx = X(i0), dy = Y(j0), dw = X(i1) - dx, dh = Y(j1) - dy;

    // 1. modèle : couleurs (pixel = case, sans flou) ou modèle d'origine
    if (this.showOriginal) {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      const K = this.image.width / this.cols;
      ctx.drawImage(this.image, i0 * K, j0 * K, (i1 - i0) * K, (j1 - j0) * K, dx, dy, dw, dh);
    } else {
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(this.colorLayer, i0, j0, i1 - i0, j1 - j0, dx, dy, dw, dh);
    }

    // 2. cases faites : rouge plein
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.doneLayer, i0, j0, i1 - i0, j1 - j0, dx, dy, dw, dh);

    // 2b. petite croix blanche sur les cases faites (pour les distinguer d'une case
    // dont la couleur à broder est déjà rouge)
    if (s >= 14) {
      ctx.beginPath();
      for (let j = j0; j < j1; j++) {
        const row = j * this.cols;
        for (let i = i0; i < i1; i++) {
          if (!this.done[row + i]) continue;
          const a = X(i), b = Y(j), w = X(i + 1) - a, h = Y(j + 1) - b;
          const m = w * 0.3;
          ctx.moveTo(a + m, b + m);
          ctx.lineTo(a + w - m, b + h - m);
          ctx.moveTo(a + w - m, b + m);
          ctx.lineTo(a + m, b + h - m);
        }
      }
      ctx.strokeStyle = 'rgba(255,255,255,0.85)';
      ctx.lineWidth = Math.max(1.5, s * 0.07);
      ctx.lineCap = 'round';
      ctx.stroke();
    }

    // 3. grille noire, toujours au-dessus
    ctx.fillStyle = '#000';
    const thin = Math.max(1, Math.round(s * 0.05));
    const thick = Math.max(2, Math.round(s * 0.1), thin + 1);
    const step = s >= 4 ? 1 : s * 5 >= 4 ? 5 : s * 10 >= 4 ? 10 : 0;
    const top = Y(j0), bot = Y(j1), left = X(i0), right = X(i1);
    if (step) {
      for (let i = Math.ceil(i0 / step) * step; i <= i1; i += step) {
        const w = i % 10 === 0 || i === this.cols ? thick : thin;
        ctx.fillRect(X(i) - (w >> 1), top, w, bot - top);
      }
      for (let j = Math.ceil(j0 / step) * step; j <= j1; j += step) {
        const w = j % 10 === 0 || j === this.rows ? thick : thin;
        ctx.fillRect(left, Y(j) - (w >> 1), right - left, w);
      }
    }
    // cadre
    const b = thick;
    ctx.fillRect(X(0) - b, Y(0) - b, X(this.cols) - X(0) + 2 * b, b);
    ctx.fillRect(X(0) - b, Y(this.rows), X(this.cols) - X(0) + 2 * b, b);
    ctx.fillRect(X(0) - b, Y(0), b, Y(this.rows) - Y(0));
    ctx.fillRect(X(this.cols), Y(0), b, Y(this.rows) - Y(0));

    // 4. case sous le doigt
    if (this.press >= 0) {
      const i = this.press % this.cols, j = (this.press / this.cols) | 0;
      const lw = Math.max(2, Math.round(2 * d));
      ctx.strokeStyle = this.done[this.press] ? '#fff' : '#e11d2e';
      ctx.lineWidth = lw;
      ctx.strokeRect(X(i) - lw / 2, Y(j) - lw / 2, X(i + 1) - X(i) + lw, Y(j + 1) - Y(j) + lw);
    }
  }
}
