// Import d'un modèle (PDF, SVG ou image) :
//  1. rendu en haute résolution sur un canvas
//  2. détection de la grille de cases (grid.js)
//  3. « normalisation » : le modèle est recalé case par case sur la grille interne
//     de l'appli (colonnes × lignes), chaque case reçoit UNE couleur.
// Ensuite l'appli ne travaille plus qu'avec cette grille : affichage net à tout zoom
// et case touchée = case affichée.

import { detectGrid, refineGrid } from './grid.js';

const MAX_DIM = 4096; // côté max du rendu
const MAX_AREA = 14e6; // limite des canvas de Safari (16,7 Mpx)
const DETECT_DIM = 2000;

let pdfjs = null;
async function loadPdfJs() {
  if (pdfjs) return pdfjs;
  pdfjs = await import('../vendor/pdfjs/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
  return pdfjs;
}

function fitScale(w, h, maxDim = MAX_DIM, maxArea = MAX_AREA) {
  let s = maxDim / Math.max(w, h);
  if (w * h * s * s > maxArea) s = Math.sqrt(maxArea / (w * h));
  return s;
}

export function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

export function kind(file) {
  const n = file.name.toLowerCase();
  if (file.type === 'application/pdf' || n.endsWith('.pdf')) return 'pdf';
  if (file.type === 'image/svg+xml' || n.endsWith('.svg')) return 'svg';
  if (file.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|heic)$/.test(n)) return 'image';
  return null;
}

export function baseName(file) {
  return file.name.replace(/\.[a-z0-9]+$/i, '').replace(/[_]+/g, ' ').trim() || 'Ma broderie';
}

/** Ouvre un PDF ; renvoie { pages, thumb(i), render(i) }. */
export async function openPdf(file) {
  const lib = await loadPdfJs();
  const base = new URL('../vendor/pdfjs/', import.meta.url).href;
  const doc = await lib.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    cMapUrl: base + 'cmaps/',
    cMapPacked: true,
    standardFontDataUrl: base + 'standard_fonts/',
    wasmUrl: base + 'wasm/',
  }).promise;
  const renderAt = async (i, maxDim, maxArea) => {
    const page = await doc.getPage(i + 1);
    const vp1 = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: fitScale(vp1.width, vp1.height, maxDim, maxArea) });
    const c = makeCanvas(vp.width, vp.height);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: ctx, canvas: c, viewport: vp }).promise;
    page.cleanup();
    return c;
  };
  return {
    pages: doc.numPages,
    thumb: (i) => renderAt(i, 360, 2e5),
    render: (i) => renderAt(i, MAX_DIM, MAX_AREA),
    close: () => doc.destroy(),
  };
}

function loadImg(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Impossible de lire l'image"));
    img.src = url;
  });
}

/** SVG → canvas haute résolution (le SVG est vectoriel : on choisit la taille). */
export async function renderSvg(file) {
  let text = await file.text();
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const svg = doc.documentElement;
  if (!svg || svg.nodeName.toLowerCase() !== 'svg') throw new Error('Fichier SVG invalide');
  let w = parseFloat(svg.getAttribute('width')), h = parseFloat(svg.getAttribute('height'));
  const vb = (svg.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
  if (vb.length === 4 && vb[2] > 0 && vb[3] > 0) {
    if (!(w > 0) || !(h > 0) || /%/.test(svg.getAttribute('width') || '')) {
      w = vb[2];
      h = vb[3];
    }
  }
  if (!(w > 0) || !(h > 0)) {
    w = 1000;
    h = 1000;
  }
  const s = fitScale(w, h);
  svg.setAttribute('width', String(w * s));
  svg.setAttribute('height', String(h * s));
  if (!svg.getAttribute('viewBox')) svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  text = new XMLSerializer().serializeToString(svg);
  const url = URL.createObjectURL(new Blob([text], { type: 'image/svg+xml' }));
  try {
    const img = await loadImg(url);
    const c = makeCanvas(w * s, h * s);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return c;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function renderImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImg(url);
    const w = img.naturalWidth, h = img.naturalHeight;
    const s = Math.min(1, fitScale(w, h));
    const c = makeCanvas(w * s, h * s);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return c;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function downscale(canvas, maxDim) {
  const s = Math.min(1, maxDim / Math.max(canvas.width, canvas.height));
  const c = makeCanvas(canvas.width * s, canvas.height * s);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(canvas, 0, 0, c.width, c.height);
  return c;
}

/**
 * Détecte la grille. Renvoie { xs, ys } en pixels du canvas, ou null.
 */
export function detect(canvas) {
  const small = downscale(canvas, DETECT_DIM);
  const sctx = small.getContext('2d', { willReadFrequently: true });
  let g = detectGrid(sctx.getImageData(0, 0, small.width, small.height));
  if (!g) return null;
  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    g = refineGrid(ctx.getImageData(0, 0, canvas.width, canvas.height), g);
  } catch (e) {
    /* garde la détection basse résolution */
  }
  return { xs: g.xs.map((x) => x * canvas.width), ys: g.ys.map((y) => y * canvas.height) };
}

/** Grille régulière entre deux coins (réglage manuel). */
export function uniform(x0, y0, x1, y1, cols, rows) {
  const xs = [], ys = [];
  for (let i = 0; i <= cols; i++) xs.push(x0 + ((x1 - x0) * i) / cols);
  for (let j = 0; j <= rows; j++) ys.push(y0 + ((y1 - y0) * j) / rows);
  return { xs, ys };
}

/** Proposition de départ quand rien n'est détecté. */
export function guessGrid(canvas) {
  const w = canvas.width, h = canvas.height;
  const cell = Math.max(8, Math.round(Math.min(w, h) / 60));
  const cols = Math.max(5, Math.floor((w * 0.8) / cell)), rows = Math.max(5, Math.floor((h * 0.8) / cell));
  const x0 = (w - cols * cell) / 2, y0 = (h - rows * cell) / 2;
  return uniform(x0, y0, x0 + cols * cell, y0 + rows * cell, cols, rows);
}

function median(a) {
  const b = [...a].sort((x, y) => x - y);
  return b[b.length >> 1] || 1;
}

/**
 * Recale le modèle sur la grille interne : chaque case du modèle (même un peu
 * irrégulière) devient un carré de K×K pixels. Renvoie le canvas normalisé.
 */
function warp(src, grid) {
  const { xs, ys } = grid;
  const cols = xs.length - 1, rows = ys.length - 1;
  const cell = Math.min(median(xs.slice(1).map((x, i) => x - xs[i])), median(ys.slice(1).map((y, i) => y - ys[i])));
  let K = Math.max(6, Math.min(32, Math.floor(cell)));
  while (K > 2 && cols * K * rows * K > MAX_AREA) K--;
  // passe 1 : colonnes
  const y0 = Math.max(0, Math.floor(ys[0])), y1 = Math.min(src.height, Math.ceil(ys[rows]));
  const a = makeCanvas(cols * K, y1 - y0);
  const actx = a.getContext('2d');
  actx.imageSmoothingQuality = 'high';
  for (let i = 0; i < cols; i++) actx.drawImage(src, xs[i], y0, xs[i + 1] - xs[i], y1 - y0, i * K, 0, K, y1 - y0);
  // passe 2 : lignes
  const b = makeCanvas(cols * K, rows * K);
  const bctx = b.getContext('2d', { willReadFrequently: true });
  bctx.imageSmoothingQuality = 'high';
  for (let j = 0; j < rows; j++) bctx.drawImage(a, 0, ys[j] - y0, cols * K, ys[j + 1] - ys[j], 0, j * K, cols * K, K);
  a.width = a.height = 0;
  return { canvas: b, K };
}

/**
 * Couleur de chaque case : couleur dominante de l'intérieur de la case (sans les
 * lignes de grille, et sans les symboles imprimés par-dessus).
 */
function cellColors(canvas, K, cols, rows) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const colors = new Uint8Array(cols * rows * 3);
  const inset = Math.max(1, Math.round(K * 0.18));
  const bandRows = Math.max(1, Math.floor(2e6 / (cols * K * K)));
  const hist = new Map();
  for (let j0 = 0; j0 < rows; j0 += bandRows) {
    const nb = Math.min(bandRows, rows - j0);
    const data = ctx.getImageData(0, j0 * K, cols * K, nb * K).data;
    const W = cols * K;
    for (let jj = 0; jj < nb; jj++) {
      for (let i = 0; i < cols; i++) {
        hist.clear();
        for (let y = jj * K + inset; y < (jj + 1) * K - inset; y++) {
          for (let x = i * K + inset; x < (i + 1) * K - inset; x++) {
            const p = (y * W + x) * 4;
            const r = data[p], g = data[p + 1], b = data[p + 2];
            const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
            let e = hist.get(key);
            if (!e) hist.set(key, (e = [0, 0, 0, 0]));
            e[0]++;
            e[1] += r;
            e[2] += g;
            e[3] += b;
          }
        }
        let best = null;
        for (const e of hist.values()) if (!best || e[0] > best[0]) best = e;
        const o = ((j0 + jj) * cols + i) * 3;
        if (best) {
          colors[o] = Math.round(best[1] / best[0]);
          colors[o + 1] = Math.round(best[2] / best[0]);
          colors[o + 2] = Math.round(best[3] / best[0]);
        } else colors[o] = colors[o + 1] = colors[o + 2] = 255;
      }
    }
  }
  return colors;
}

/**
 * Cases « vides » (fond, rien à broder) : blanc / très clair, ou couleur de fond
 * majoritaire si elle est claire et grise. Elles ne comptent pas dans l'avancement.
 */
function findEmpty(colors, n) {
  const empty = new Uint8Array(n);
  const count = new Map();
  for (let k = 0; k < n; k++) {
    const key = ((colors[k * 3] >> 3) << 10) | ((colors[k * 3 + 1] >> 3) << 5) | (colors[k * 3 + 2] >> 3);
    count.set(key, (count.get(key) || 0) + 1);
  }
  let bgKey = -1, bgN = 0;
  for (const [k, v] of count) if (v > bgN) (bgKey = k), (bgN = v);
  let bg = null;
  if (bgN > n * 0.15) {
    const r = ((bgKey >> 10) & 31) * 8 + 4, g = ((bgKey >> 5) & 31) * 8 + 4, b = (bgKey & 31) * 8 + 4;
    const lum = 0.3 * r + 0.59 * g + 0.11 * b, sat = Math.max(r, g, b) - Math.min(r, g, b);
    if (lum > 170 && sat < 30) bg = [r, g, b];
  }
  for (let k = 0; k < n; k++) {
    const r = colors[k * 3], g = colors[k * 3 + 1], b = colors[k * 3 + 2];
    const lum = 0.3 * r + 0.59 * g + 0.11 * b, sat = Math.max(r, g, b) - Math.min(r, g, b);
    if (lum > 238 && sat < 18) empty[k] = 1;
    else if (bg && Math.abs(r - bg[0]) + Math.abs(g - bg[1]) + Math.abs(b - bg[2]) < 30) empty[k] = 1;
  }
  return empty;
}

function toBlob(canvas, type = 'image/jpeg', q = 0.9) {
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Image impossible à créer'))), type, q)
  );
}

async function blobRecord(canvas, type, q) {
  const blob = await toBlob(canvas, type, q);
  return { type: blob.type, data: await blob.arrayBuffer() };
}

/** Image des couleurs, 1 pixel par case. */
export function colorBitmap(colors, cols, rows) {
  const c = makeCanvas(cols, rows);
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(cols, rows);
  for (let k = 0, n = cols * rows; k < n; k++) {
    img.data[k * 4] = colors[k * 3];
    img.data[k * 4 + 1] = colors[k * 3 + 1];
    img.data[k * 4 + 2] = colors[k * 3 + 2];
    img.data[k * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

/** Miniature nette (cases pleines + grille légère). */
export function thumbnail(colors, done, cols, rows) {
  const s = Math.max(1, Math.floor(320 / Math.max(cols, rows)));
  const bmp = colorBitmap(colors, cols, rows);
  if (done) {
    const ctx = bmp.getContext('2d');
    ctx.fillStyle = '#e11d2e';
    for (let k = 0; k < done.length; k++) if (done[k]) ctx.fillRect(k % cols, (k / cols) | 0, 1, 1);
  }
  const c = makeCanvas(cols * s, rows * s);
  const ctx = c.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  return c;
}

/** Crée le projet à partir du canvas du modèle et de la grille validée. */
export async function buildProject(src, grid, name) {
  const cols = grid.xs.length - 1, rows = grid.ys.length - 1;
  const { canvas: warped, K } = warp(src, grid);
  const colors = cellColors(warped, K, cols, rows);
  const empty = findEmpty(colors, cols * rows);
  let total = 0;
  for (let k = 0; k < empty.length; k++) if (!empty[k]) total++;
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const now = Date.now();
  const image = await blobRecord(warped, 'image/jpeg', 0.88);
  const thumb = await blobRecord(thumbnail(colors, null, cols, rows), 'image/png');
  warped.width = warped.height = 0;
  const meta = { id, name, cols, rows, total, done: 0, createdAt: now, updatedAt: now, openedAt: now, v: 1 };
  const cells = { id, colors, empty, done: new Uint8Array(cols * rows) };
  return { meta, cells, blobs: { image, thumb } };
}
