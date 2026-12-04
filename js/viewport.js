// Zone zoomable : un doigt = déplacer, deux doigts = zoomer, tap = action.
//
// Règles pour éviter les taps parasites :
//  - un tap n'est accepté que si UN SEUL doigt a touché l'écran du début à la fin
//    du geste et qu'il n'a presque pas bougé ;
//  - dès qu'un 2e doigt arrive, le geste devient un zoom et plus aucun tap n'est
//    possible tant que tous les doigts ne sont pas relevés.
// La case visée est calculée à partir du point où le doigt s'est posé, avec la même
// formule que l'affichage : pas de décalage possible.

const TAP_MOVE = 10; // px (écran) de tolérance pour un tap
const TAP_MAX_MS = 900;

export class Viewport {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {object} o
   *  contentW, contentH : taille du contenu (unités libres : cases, pixels…)
   *  draw(ctx, vp)      : dessin (ctx déjà à l'échelle des pixels physiques, sans transformation)
   *  onTap(x, y)        : tap en coordonnées contenu
   *  onPress(x, y|null) : doigt posé (pour surligner la case), null = annulé
   *  grab(sx, sy)       : retourne un objet {move(x,y), end()} pour attraper une poignée
   *  maxScale           : zoom max (px écran par unité)
   */
  constructor(canvas, o) {
    this.c = canvas;
    this.o = o;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.scale = 1;
    this.ox = 0;
    this.oy = 0;
    this.W = 0;
    this.H = 0;
    this.dpr = 1;
    this.pts = new Map();
    this.g = null; // geste en cours
    this.dirty = true;
    this.raf = 0;
    this.alive = true;
    this.margins = { top: 0, bottom: 0 };

    this._down = this._down.bind(this);
    this._move = this._move.bind(this);
    this._up = this._up.bind(this);
    this._wheel = this._wheel.bind(this);
    this._resize = this.resize.bind(this);
    canvas.addEventListener('pointerdown', this._down);
    canvas.addEventListener('pointermove', this._move);
    canvas.addEventListener('pointerup', this._up);
    canvas.addEventListener('pointercancel', this._up);
    canvas.addEventListener('wheel', this._wheel, { passive: false });
    this.ro = new ResizeObserver(this._resize);
    this.ro.observe(canvas);
    this.resize();
    this.fit();
  }

  destroy() {
    this.alive = false;
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    const c = this.c;
    c.removeEventListener('pointerdown', this._down);
    c.removeEventListener('pointermove', this._move);
    c.removeEventListener('pointerup', this._up);
    c.removeEventListener('pointercancel', this._up);
    c.removeEventListener('wheel', this._wheel);
  }

  resize() {
    const r = this.c.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const W = Math.max(1, r.width), H = Math.max(1, r.height);
    const first = !this.W;
    // garde le même point au centre lors d'une rotation de l'iPad
    if (!first && (W !== this.W || H !== this.H)) {
      const cx = (this.W / 2 - this.ox) / this.scale, cy = (this.H / 2 - this.oy) / this.scale;
      this.ox = W / 2 - cx * this.scale;
      this.oy = H / 2 - cy * this.scale;
    }
    this.W = W;
    this.H = H;
    this.dpr = dpr;
    this.c.width = Math.round(W * dpr);
    this.c.height = Math.round(H * dpr);
    if (!first) this.clamp();
    this.request();
  }

  get fitScale() {
    const m = 24;
    const h = this.H - this.margins.top - this.margins.bottom;
    return Math.min((this.W - 2 * m) / this.o.contentW, (h - 2 * m) / this.o.contentH);
  }

  fit() {
    this.scale = this.fitScale;
    this.ox = (this.W - this.o.contentW * this.scale) / 2;
    const h = this.H - this.margins.top - this.margins.bottom;
    this.oy = this.margins.top + (h - this.o.contentH * this.scale) / 2;
    this.request();
  }

  /** Empêche le modèle de sortir de l'écran. */
  clamp() {
    const min = this.fitScale * 0.6, max = this.o.maxScale || 100;
    this.scale = Math.min(max, Math.max(min, this.scale));
    const cw = this.o.contentW * this.scale, ch = this.o.contentH * this.scale;
    const keep = 80; // au moins 80 px du modèle restent visibles
    const top = this.margins.top, bot = this.H - this.margins.bottom;
    if (cw <= this.W) this.ox = Math.min(Math.max(this.ox, Math.min(0, this.W - cw)), Math.max(this.W - cw, 0));
    else this.ox = Math.min(this.W - keep, Math.max(keep - cw, this.ox));
    if (ch <= bot - top) this.oy = Math.min(Math.max(this.oy, top), bot - ch);
    else this.oy = Math.min(bot - keep, Math.max(top + keep - ch, this.oy));
  }

  toContent(sx, sy) {
    return [(sx - this.ox) / this.scale, (sy - this.oy) / this.scale];
  }

  request() {
    this.dirty = true;
    if (!this.raf && this.alive)
      this.raf = requestAnimationFrame(() => {
        this.raf = 0;
        if (!this.dirty || !this.alive) return;
        this.dirty = false;
        const ctx = this.ctx;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        this.o.draw(ctx, this);
      });
  }

  _xy(e) {
    const r = this.c.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  _down(e) {
    e.preventDefault();
    try {
      this.c.setPointerCapture(e.pointerId);
    } catch (err) {
      /* rien */
    }
    const [x, y] = this._xy(e);
    this.pts.set(e.pointerId, { x, y });
    if (this.pts.size === 1) {
      const handle = this.o.grab && this.o.grab(x, y);
      this.g = { type: handle ? 'handle' : 'one', handle, x0: x, y0: y, t0: performance.now(), lx: x, ly: y, tap: !handle };
      if (this.g.tap && this.o.onPress) this.o.onPress(...this.toContent(x, y));
    } else {
      // 2e doigt : zoom, plus aucun tap jusqu'à ce que tout soit relevé
      if (this.g && this.g.tap && this.o.onPress) this.o.onPress(null);
      if (this.g && this.g.handle) this.g.handle.end();
      this._startPinch();
    }
  }

  _startPinch() {
    const [a, b] = [...this.pts.values()];
    if (!b) return;
    const d = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    this.g = { type: 'pinch', d0: d, s0: this.scale, cx: (mx - this.ox) / this.scale, cy: (my - this.oy) / this.scale, tap: false };
  }

  _move(e) {
    const p = this.pts.get(e.pointerId);
    if (!p || !this.g) return;
    e.preventDefault();
    const [x, y] = this._xy(e);
    p.x = x;
    p.y = y;
    const g = this.g;
    if (g.type === 'pinch') {
      const [a, b] = [...this.pts.values()];
      if (!b) return;
      const d = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      this.scale = g.s0 * (d / g.d0);
      this.clampScale();
      this.ox = mx - g.cx * this.scale;
      this.oy = my - g.cy * this.scale;
      this.clamp();
      this.request();
    } else if (g.type === 'handle') {
      g.handle.move(...this.toContent(x, y));
      this.request();
    } else {
      if (g.tap && Math.hypot(x - g.x0, y - g.y0) > TAP_MOVE) {
        g.tap = false;
        if (this.o.onPress) this.o.onPress(null);
      }
      if (!g.tap) {
        this.ox += x - g.lx;
        this.oy += y - g.ly;
        this.clamp();
        this.request();
      }
      g.lx = x;
      g.ly = y;
    }
  }

  clampScale() {
    const min = this.fitScale * 0.6, max = this.o.maxScale || 100;
    this.scale = Math.min(max, Math.max(min, this.scale));
  }

  _up(e) {
    if (!this.pts.has(e.pointerId)) return;
    e.preventDefault();
    this.pts.delete(e.pointerId);
    const g = this.g;
    if (!g) return;
    if (this.pts.size === 0) {
      this.g = null;
      if (g.type === 'handle') g.handle.end();
      if (g.tap) {
        if (this.o.onPress) this.o.onPress(null);
        if (e.type === 'pointerup' && performance.now() - g.t0 < TAP_MAX_MS && this.o.onTap) this.o.onTap(...this.toContent(g.x0, g.y0));
      }
    } else if (g.type === 'pinch') {
      if (this.pts.size >= 2) this._startPinch();
      else {
        // il reste un doigt : il peut déplacer, mais jamais taper
        const [p] = [...this.pts.values()];
        this.g = { type: 'one', tap: false, lx: p.x, ly: p.y };
      }
    }
  }

  _wheel(e) {
    // souris / trackpad (ordinateur, clavier iPad)
    e.preventDefault();
    const [x, y] = this._xy(e);
    const f = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
    const cx = (x - this.ox) / this.scale, cy = (y - this.oy) / this.scale;
    this.scale *= f;
    this.clampScale();
    this.ox = x - cx * this.scale;
    this.oy = y - cy * this.scale;
    this.clamp();
    this.request();
  }
}
