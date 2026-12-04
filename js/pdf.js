// Import d'un PDF : rendu des pages, détection de grille, miniature.
import * as pdfjsLib from '../vendor/pdfjs/pdf.min.mjs';
import { detectGrid, refineGrid } from './grid.js';
import { db } from './db.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
const base = new URL('../vendor/pdfjs/', import.meta.url).href;

const DISPLAY_MAX_DIM = 3200; // taille de l'image affichée (côté le plus long)
const DISPLAY_MAX_AREA = 12e6; // limite de taille des canvas sur iPhone
const DETECT_MAX_DIM = 2000;

export function loadPdf(buffer) {
  return pdfjsLib.getDocument({
    data: new Uint8Array(buffer.slice(0)),
    cMapUrl: base + 'cmaps/',
    cMapPacked: true,
    standardFontDataUrl: base + 'standard_fonts/',
    wasmUrl: base + 'wasm/',
  }).promise;
}

function scaleFor(vp, maxDim, maxArea) {
  let s = maxDim / Math.max(vp.width, vp.height);
  if (maxArea && vp.width * vp.height * s * s > maxArea) s = Math.sqrt(maxArea / (vp.width * vp.height));
  return s;
}

export async function renderPage(page, maxDim = DISPLAY_MAX_DIM, maxArea = DISPLAY_MAX_AREA) {
  const vp1 = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: scaleFor(vp1, maxDim, maxArea) });
  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: false });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, canvas, viewport }).promise;
  return canvas;
}

function downscale(canvas, maxDim) {
  const s = Math.min(1, maxDim / Math.max(canvas.width, canvas.height));
  const c = document.createElement('canvas');
  c.width = Math.round(canvas.width * s);
  c.height = Math.round(canvas.height * s);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(canvas, 0, 0, c.width, c.height);
  return c;
}

function canvasToBuffer(canvas, type = 'image/jpeg', quality = 0.92) {
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (b) => (b ? b.arrayBuffer().then(resolve, reject) : reject(new Error('Image impossible à créer'))),
      type,
      quality
    )
  );
}

export function detectOnCanvas(canvas) {
  const small = downscale(canvas, DETECT_MAX_DIM);
  const ctx = small.getContext('2d', { willReadFrequently: true });
  const grid = detectGrid(ctx.getImageData(0, 0, small.width, small.height));
  if (!grid) return null;
  return refineOnCanvas(canvas, grid);
}

/** Affine une grille sur l'image en pleine résolution. */
export function refineOnCanvas(canvas, grid) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  return refineGrid(ctx.getImageData(0, 0, canvas.width, canvas.height), grid);
}

function countCells(grid) {
  return grid ? (grid.xs.length - 1) * (grid.ys.length - 1) : 0;
}

/** Crée un projet à partir d'un fichier PDF. onProgress(texte) */
export async function importPdf(file, onProgress = () => {}) {
  const buffer = await file.arrayBuffer();
  onProgress('Ouverture du PDF…');
  const doc = await loadPdf(buffer);
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const name = file.name.replace(/\.pdf$/i, '').replace(/[_]+/g, ' ').trim() || 'Ma broderie';
  const pages = [];
  try {
    for (let i = 1; i <= doc.numPages; i++) {
      onProgress(`Analyse de la page ${i} / ${doc.numPages}…`);
      const page = await doc.getPage(i);
      const canvas = await renderPage(page);
      const grid = detectOnCanvas(canvas);
      await db.saveImage(id + ':' + (i - 1), await canvasToBuffer(canvas), 'image/jpeg');
      if (i === 1) {
        await db.saveImage(id + ':thumb', await canvasToBuffer(downscale(canvas, 360), 'image/jpeg', 0.8), 'image/jpeg');
      }
      pages.push({ w: canvas.width, h: canvas.height, grid, gridV: 2, total: countCells(grid), done: 0 });
      canvas.width = canvas.height = 0; // libère la mémoire
      page.cleanup();
    }
  } finally {
    doc.destroy();
  }
  await db.saveFile(id, buffer);
  // première page avec une grille = page de départ
  const first = Math.max(0, pages.findIndex((p) => p.grid));
  const now = Date.now();
  const project = {
    id,
    name,
    createdAt: now,
    updatedAt: now,
    color: '#e02424',
    pdfOpacity: 1,
    showGrid: false,
    currentPage: first,
    pages,
  };
  await db.saveProject(project);
  return project;
}

/** Re-rend une page depuis le PDF d'origine (si l'image en cache manque). */
export async function rerenderPage(projectId, pageIndex) {
  const f = await db.getFile(projectId);
  if (!f) throw new Error('PDF introuvable');
  const doc = await loadPdf(f.data);
  try {
    const page = await doc.getPage(pageIndex + 1);
    const canvas = await renderPage(page);
    await db.saveImage(projectId + ':' + pageIndex, await canvasToBuffer(canvas), 'image/jpeg');
    return canvas;
  } finally {
    doc.destroy();
  }
}

export { countCells };
