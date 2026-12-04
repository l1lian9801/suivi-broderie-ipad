// Le modèle d'origine (PDF, SVG ou image), gardé tel quel avec ses symboles.
//
// Une « source » a une image de base (canvas `base`, jusqu'à 4096 px) qui sert de
// repère : toutes les coordonnées (grille, cases) sont en pixels de cette image.
// Pour rester net au zoom, `region()` re-dessine une partie du modèle en vectoriel
// (PDF, SVG) à la résolution de l'écran.

const MAX_DIM = 4096;
const MAX_AREA = 14e6; // limite des canvas de Safari : 16,7 Mpx
const REGION_AREA = 8e6;

let pdfjs = null;
async function loadPdfJs() {
  if (pdfjs) return pdfjs;
  pdfjs = await import('../vendor/pdfjs/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
  return pdfjs;
}

export function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

function fitScale(w, h, maxDim = MAX_DIM, maxArea = MAX_AREA) {
  let s = maxDim / Math.max(w, h);
  if (w * h * s * s > maxArea) s = Math.sqrt(maxArea / (w * h));
  return s;
}

function white(c) {
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  return ctx;
}

function loadImg(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Impossible de lire l'image"));
    img.src = url;
  });
}

export function kindOf(file) {
  const n = file.name.toLowerCase();
  if (file.type === 'application/pdf' || n.endsWith('.pdf')) return 'pdf';
  if (file.type === 'image/svg+xml' || n.endsWith('.svg')) return 'svg';
  if (file.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|heic|bmp)$/.test(n)) return 'image';
  return null;
}

// ---------------------------------------------------------------- PDF

export async function openPdfDoc(bytes) {
  const lib = await loadPdfJs();
  const base = new URL('../vendor/pdfjs/', import.meta.url).href;
  return lib.getDocument({
    data: new Uint8Array(bytes.slice(0)), // copie : pdf.js s'approprie le tableau
    cMapUrl: base + 'cmaps/',
    cMapPacked: true,
    standardFontDataUrl: base + 'standard_fonts/',
    wasmUrl: base + 'wasm/',
  }).promise;
}

export async function pdfThumb(doc, i) {
  const page = await doc.getPage(i + 1);
  const vp1 = page.getViewport({ scale: 1 });
  const vp = page.getViewport({ scale: fitScale(vp1.width, vp1.height, 360, 2e5) });
  const c = makeCanvas(vp.width, vp.height);
  await page.render({ canvasContext: white(c), canvas: c, viewport: vp }).promise;
  return c;
}

async function pdfSource(doc, pageIndex, s0) {
  const page = await doc.getPage(pageIndex + 1);
  const vp1 = page.getViewport({ scale: 1 });
  if (!s0) s0 = fitScale(vp1.width, vp1.height);
  let task = null;
  const src = {
    kind: 'pdf',
    page: pageIndex,
    s0,
    w: Math.round(vp1.width * s0),
    h: Math.round(vp1.height * s0),
    base: null,
    async renderBase() {
      const vp = page.getViewport({ scale: s0 });
      const c = makeCanvas(src.w, src.h);
      await page.render({ canvasContext: white(c), canvas: c, viewport: vp }).promise;
      src.base = c;
      return c;
    },
    async region(x, y, w, h, ow, oh) {
      if (task) task.cancel();
      const k = ow / w;
      const vp = page.getViewport({ scale: s0 * k, offsetX: -x * k, offsetY: -y * k });
      const c = makeCanvas(ow, oh);
      task = page.render({ canvasContext: white(c), canvas: c, viewport: vp });
      const t = task;
      try {
        await t.promise;
      } catch (e) {
        return null; // annulé : une vue plus récente est demandée
      } finally {
        if (task === t) task = null;
      }
      return c;
    },
    close() {
      if (task) task.cancel();
      doc.destroy();
    },
    /**
     * Grille lue directement dans le PDF : beaucoup de modèles dessinent chaque case
     * avec une petite image (couleur + symbole). La position de ces images donne la
     * grille exacte, sans deviner à partir des pixels.
     */
    async cellGrid() {
      const O = pdfjs.OPS;
      const ops = await page.getOperatorList();
      const vp = page.getViewport({ scale: s0 });
      const mul = (a, b) => [
        a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
        a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
        a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5],
      ];
      const rects = [];
      const add = (m) => {
        const p = [[0, 0], [1, 1], [0, 1], [1, 0]].map(([u, v]) => vp.convertToViewportPoint(m[0] * u + m[2] * v + m[4], m[1] * u + m[3] * v + m[5]));
        const xs = p.map((q) => q[0]), ys = p.map((q) => q[1]);
        rects.push([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
      };
      let m = [1, 0, 0, 1, 0, 0];
      const stack = [];
      const { fnArray: F, argsArray: A } = ops;
      for (let i = 0; i < F.length; i++) {
        const f = F[i], a = A[i];
        if (f === O.save) stack.push(m);
        else if (f === O.restore) m = stack.pop() || [1, 0, 0, 1, 0, 0];
        else if (f === O.transform) m = mul(m, a);
        else if (f === O.paintFormXObjectBegin) {
          stack.push(m);
          if (a && a[0]) m = mul(m, a[0]);
        } else if (f === O.paintFormXObjectEnd) m = stack.pop() || [1, 0, 0, 1, 0, 0];
        else if (f === O.paintImageXObject || f === O.paintInlineImageXObject) add(m);
        else if (f === O.paintImageXObjectRepeat) {
          const [, sx, sy, pos] = a;
          for (let k = 0; k + 1 < pos.length; k += 2) add(mul(m, [sx, 0, 0, sy, pos[k], pos[k + 1]]));
        } else if (f === O.paintInlineImageXObjectGroup) {
          for (const e of a[1] || []) if (e.transform) add(mul(m, e.transform));
        }
      }
      return gridFromRects(rects);
    },
  };
  return src;
}

function median(a) {
  const b = [...a].sort((x, y) => x - y);
  return b[b.length >> 1];
}

/** Grille régulière à partir des rectangles des images de case (pixels de base). */
export function gridFromRects(rects) {
  if (rects.length < 50) return null;
  const ws = rects.map((r) => r[2] - r[0]), hs = rects.map((r) => r[3] - r[1]);
  const W = median(ws), H = median(hs);
  if (!(W > 1) || !(H > 1) || Math.abs(W / H - 1) > 0.25) return null;
  // seulement les images de la taille d'une case
  const cells = rects.filter((r) => Math.abs(r[2] - r[0] - W) < W * 0.15 && Math.abs(r[3] - r[1] - H) < H * 0.15);
  if (cells.length < 50 || cells.length < rects.length * 0.5) return null;
  const axis = (lo, hi, P) => {
    const a = Math.min(...lo), b = Math.max(...hi);
    // pas exact : écart moyen entre positions de cases, sur toute la largeur
    const n = Math.max(1, Math.round((b - a) / P));
    const lines = [];
    for (let i = 0; i <= n; i++) lines.push(a + ((b - a) * i) / n);
    // les cases doivent tomber sur la grille
    const step = (b - a) / n;
    let bad = 0;
    for (const v of lo) {
      const t = (v - a) / step;
      if (Math.abs(t - Math.round(t)) > 0.25) bad++;
    }
    return bad > lo.length * 0.1 ? null : lines;
  };
  const xs = axis(cells.map((r) => r[0]), cells.map((r) => r[2]), W);
  const ys = axis(cells.map((r) => r[1]), cells.map((r) => r[3]), H);
  if (!xs || !ys || xs.length < 6 || ys.length < 6) return null;
  return { xs, ys };
}

// ---------------------------------------------------------------- SVG

async function svgSource(text) {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const svg = doc.documentElement;
  if (!svg || svg.nodeName.toLowerCase() !== 'svg') throw new Error('Fichier SVG invalide');
  let w = parseFloat(svg.getAttribute('width')), h = parseFloat(svg.getAttribute('height'));
  let vb = (svg.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
  const pct = /%/.test(svg.getAttribute('width') || '') || /%/.test(svg.getAttribute('height') || '');
  if (vb.length === 4 && vb[2] > 0 && vb[3] > 0) {
    if (!(w > 0) || !(h > 0) || pct) {
      w = vb[2];
      h = vb[3];
    }
  } else {
    if (!(w > 0) || !(h > 0) || pct) {
      w = 1000;
      h = 1000;
    }
    vb = [0, 0, w, h];
  }
  const s0 = fitScale(w, h);
  const W = Math.round(w * s0), H = Math.round(h * s0);
  svg.setAttribute('preserveAspectRatio', 'none');

  // dessine la partie (x, y, w, h) de l'image de base dans un canvas ow × oh
  let token = 0;
  const draw = async (x, y, rw, rh, ow, oh) => {
    const kx = vb[2] / W, ky = vb[3] / H;
    svg.setAttribute('viewBox', `${vb[0] + x * kx} ${vb[1] + y * ky} ${rw * kx} ${rh * ky}`);
    svg.setAttribute('width', String(Math.round(ow)));
    svg.setAttribute('height', String(Math.round(oh)));
    const str = new XMLSerializer().serializeToString(svg);
    const url = URL.createObjectURL(new Blob([str], { type: 'image/svg+xml' }));
    try {
      const img = await loadImg(url);
      const c = makeCanvas(ow, oh);
      white(c).drawImage(img, 0, 0, c.width, c.height);
      return c;
    } finally {
      URL.revokeObjectURL(url);
    }
  };
  const src = {
    kind: 'svg',
    page: 0,
    s0,
    w: W,
    h: H,
    base: null,
    async renderBase() {
      src.base = await draw(0, 0, W, H, W, H);
      return src.base;
    },
    async region(x, y, rw, rh, ow, oh) {
      const t = ++token;
      const c = await draw(x, y, rw, rh, ow, oh);
      return t === token ? c : null;
    },
    close() {},
  };
  return src;
}

// ---------------------------------------------------------------- image

async function imageSource(blob) {
  const url = URL.createObjectURL(blob);
  let img;
  try {
    img = await loadImg(url);
    if (img.decode) await img.decode().catch(() => {});
  } finally {
    URL.revokeObjectURL(url);
  }
  const nw = img.naturalWidth, nh = img.naturalHeight;
  const s0 = Math.min(1, fitScale(nw, nh));
  const W = Math.round(nw * s0), H = Math.round(nh * s0);
  const src = {
    kind: 'image',
    page: 0,
    s0,
    w: W,
    h: H,
    base: null,
    async renderBase() {
      const c = makeCanvas(W, H);
      const ctx = white(c);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, W, H);
      src.base = c;
      return c;
    },
    async region(x, y, rw, rh, ow, oh) {
      if (s0 >= 1) return null; // l'image de base est déjà en pleine résolution
      const c = makeCanvas(ow, oh);
      const ctx = white(c);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, x / s0, y / s0, rw / s0, rh / s0, 0, 0, c.width, c.height);
      return c;
    },
    close() {},
  };
  return src;
}

/**
 * Ouvre une source à partir des octets du fichier d'origine.
 * @param {'pdf'|'svg'|'image'} kind
 * @param {ArrayBuffer} bytes
 * @param {object} [o] { page, s0, type, doc } (doc : PDF déjà ouvert)
 */
export async function openSource(kind, bytes, o = {}) {
  if (kind === 'pdf') return pdfSource(o.doc || (await openPdfDoc(bytes)), o.page || 0, o.s0);
  if (kind === 'svg') return svgSource(new TextDecoder().decode(bytes));
  return imageSource(new Blob([bytes], { type: o.type || 'image/png' }));
}

/**
 * Rendu net « à la demande » de la partie visible du modèle.
 * want() est appelé à chaque image ; le rendu part quand la vue ne bouge plus.
 */
export class Detail {
  /** post(canvas, région) : retouche optionnelle du rendu (ex. netteté des symboles) */
  constructor(source, onReady, post) {
    this.src = source;
    this.onReady = onReady;
    this.post = post;
    this.cur = null; // { c, x, y, w, h }
    this.key = '';
    this.timer = 0;
  }

  /** Région visible (pixels de la base) et grossissement (pixels écran par pixel de base). */
  want(x, y, w, h, mag) {
    const S = this.src;
    if (!S || mag <= 1.05) {
      clearTimeout(this.timer);
      this.key = '';
      return;
    }
    // marge autour de la zone visible : un petit déplacement reste net
    const px = w * 0.2, py = h * 0.2;
    let x0 = Math.max(0, x - px), y0 = Math.max(0, y - py);
    let x1 = Math.min(S.w, x + w + px), y1 = Math.min(S.h, y + h + py);
    if (x1 <= x0 || y1 <= y0) return;
    let m = mag;
    if ((x1 - x0) * (y1 - y0) * m * m > REGION_AREA) m = Math.sqrt(REGION_AREA / ((x1 - x0) * (y1 - y0)));
    if (m <= 1.05) return;
    const key = [x0, y0, x1, y1, m].map((v) => Math.round(v * 10)).join(',');
    if (key === this.key) return;
    // déjà couvert par le rendu actuel, à une résolution suffisante ?
    const c = this.cur;
    if (c && c.x <= x && c.y <= y && c.x + c.w >= x + w && c.y + c.h >= y + h && c.c.width / c.w >= mag * 0.9) return;
    this.key = key;
    clearTimeout(this.timer);
    this.timer = setTimeout(async () => {
      const ow = Math.round((x1 - x0) * m), oh = Math.round((y1 - y0) * m);
      let canvas = null;
      try {
        canvas = await S.region(x0, y0, x1 - x0, y1 - y0, ow, oh);
      } catch (e) {
        console.warn(e);
      }
      if (!canvas || this.key !== key) return;
      if (this.post) {
        try {
          this.post(canvas, { x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
        } catch (e) {
          console.warn(e);
        }
      }
      if (this.cur) this.cur.c.width = this.cur.c.height = 0;
      this.cur = { c: canvas, x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
      this.onReady();
    }, 160);
  }

  /** Dessine le rendu net ; map(x, y) → pixels de l'écran. */
  draw(ctx, map) {
    const c = this.cur;
    if (!c) return;
    const [a, b] = map(c.x, c.y), [d, e] = map(c.x + c.w, c.y + c.h);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(c.c, a, b, d - a, e - b);
  }

  destroy() {
    clearTimeout(this.timer);
    this.key = 'x';
    if (this.cur) this.cur.c.width = this.cur.c.height = 0;
    this.cur = null;
  }
}
