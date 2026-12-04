import { db } from './db.js';
import { uniformGrid } from './grid.js';

const $ = (id) => document.getElementById(id);
const COLORS = ['#e02424', '#16a34a', '#2563eb', '#9333ea', '#f97316', '#eab308', '#111827'];

let pdfModule = null; // chargé à la demande (gros fichier)
const loadPdfModule = async () => (pdfModule ??= await import('./pdf.js'));

/* =========================================================
   Utilitaires d'interface
   ========================================================= */
function showLoading(text) {
  $('loadingText').textContent = text || 'Chargement…';
  $('loading').hidden = false;
}
function hideLoading() {
  $('loading').hidden = true;
}
let toastTimer;
function toast(text, ms = 2500) {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), ms);
}
const fmt = (n) => n.toLocaleString('fr-FR');
const pct = (d, t) => (t ? Math.floor((d / t) * 100) : 0);

function projectTotals(p) {
  let done = 0, total = 0;
  for (const pg of p.pages) {
    done += pg.done || 0;
    total += pg.total || 0;
  }
  return { done, total };
}

/* =========================================================
   Navigation (#/ = accueil, #/p/ID = projet)
   ========================================================= */
async function route() {
  const m = location.hash.match(/^#\/p\/([\w-]+)/);
  if (m) {
    await openProject(m[1]);
  } else {
    await closeViewer();
    await renderHome();
  }
}
window.addEventListener('hashchange', route);

/* =========================================================
   Accueil
   ========================================================= */
const thumbUrls = [];
async function renderHome() {
  $('viewer').hidden = true;
  $('home').hidden = false;
  thumbUrls.splice(0).forEach((u) => URL.revokeObjectURL(u));
  const list = $('projectList');
  const projects = await db.listProjects();
  list.innerHTML = '';
  $('emptyState').hidden = projects.length > 0;
  $('btnContinue').disabled = projects.length === 0;
  $('continueName').textContent = projects[0] ? projects[0].name : 'Aucune broderie';

  for (const p of projects) {
    const { done, total } = projectTotals(p);
    const card = document.createElement('div');
    card.className = 'card';
    card.setAttribute('role', 'button');
    card.tabIndex = 0;
    const img = document.createElement('img');
    img.alt = '';
    db.getImage(p.id + ':thumb').then((t) => {
      if (!t) return;
      const u = URL.createObjectURL(new Blob([t.data], { type: t.type }));
      thumbUrls.push(u);
      img.src = u;
    });
    const info = document.createElement('div');
    info.className = 'info';
    const pages = p.pages.length > 1 ? ` · ${p.pages.length} pages` : '';
    info.innerHTML = `<div class="name"></div>
      <div class="meta">${total ? `${fmt(done)} / ${fmt(total)} carrés · ${pct(done, total)} %` : 'Grille à placer'}${pages}</div>
      <div class="bar"><div style="width:${pct(done, total)}%"></div></div>
      <div class="meta">Modifiée le ${new Date(p.updatedAt).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</div>`;
    info.querySelector('.name').textContent = p.name;
    const more = document.createElement('button');
    more.className = 'more';
    more.textContent = '⋯';
    more.setAttribute('aria-label', 'Options');
    more.addEventListener('click', (e) => {
      e.stopPropagation();
      projectMenu(p);
    });
    card.append(img, info, more);
    card.addEventListener('click', () => (location.hash = '#/p/' + p.id));
    list.append(card);
  }
  updateStorageNote();
}

async function projectMenu(p) {
  const choice = prompt(`« ${p.name} »\n\nTapez 1 pour renommer, 2 pour supprimer :`, '');
  if (choice === '1') {
    const name = prompt('Nouveau nom :', p.name);
    if (name && name.trim()) {
      p.name = name.trim();
      await db.saveProject(p);
      renderHome();
    }
  } else if (choice === '2') {
    if (confirm(`Supprimer définitivement « ${p.name} » et sa progression ?`)) {
      await db.deleteProject(p.id);
      toast('Broderie supprimée');
      renderHome();
    }
  }
}

async function updateStorageNote() {
  const el = $('storageNote');
  try {
    if (navigator.storage?.estimate) {
      const { usage } = await navigator.storage.estimate();
      const persisted = (await navigator.storage.persisted?.()) ? ' · stockage protégé' : '';
      el.textContent = `Tout est enregistré sur ce téléphone (${(usage / 1048576).toFixed(0)} Mo utilisés${persisted}).`;
    }
  } catch {
    /* rien */
  }
}

$('btnNew').addEventListener('click', () => $('fileInput').click());
$('btnContinue').addEventListener('click', async () => {
  const [p] = await db.listProjects();
  if (p) location.hash = '#/p/' + p.id;
});
$('fileInput').addEventListener('change', async (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  if (!files.length) return;
  try {
    navigator.storage?.persist?.();
  } catch {
    /* rien */
  }
  let last = null;
  try {
    const { importPdf } = await loadPdfModule();
    for (const [i, f] of files.entries()) {
      const prefix = files.length > 1 ? `Fichier ${i + 1} / ${files.length}\n` : '';
      showLoading(prefix + 'Import de « ' + f.name + ' »…');
      last = await importPdf(f, (msg) => showLoading(prefix + msg));
    }
  } catch (err) {
    console.error(err);
    alert("Impossible d'importer ce fichier : " + (err.message || err));
  } finally {
    hideLoading();
  }
  if (last) {
    const found = last.pages.filter((p) => p.grid).length;
    if (files.length === 1) location.hash = '#/p/' + last.id;
    else renderHome();
    const g = last.pages.find((p) => p.grid)?.grid;
    const msg = !found
      ? 'Aucune grille détectée : placez-la à la main (⚙ > Corriger la grille)'
      : last.pages.length === 1
        ? `Grille détectée : ${g.xs.length - 1} × ${g.ys.length - 1} carrés`
        : `Grille détectée sur ${found} des ${last.pages.length} pages`;
    toast(msg, 3500);
  }
});

/* =========================================================
   Visionneuse
   ========================================================= */
const V = {
  project: null,
  page: 0,
  W: 0, H: 0, // taille de l'image de la page (px)
  gx: null, gy: null, // lignes de grille (px)
  cols: 0, rows: 0,
  done: null, // Uint8Array
  s: 1, tx: 0, ty: 0, // vue
  fit: 1,
  imgUrl: null,
  undo: [],
  paint: false,
  manual: null, // correction de grille : { step, p1 }
  target: -1, // case visée pendant l'appui
  saveTimer: null,
};
const stage = $('stage'), pageImg = $('pageImg'), overlay = $('overlay'), pdfCanvas = $('pdfCanvas');
const octx = overlay.getContext('2d');
const pctx = pdfCanvas.getContext('2d');

/* ---------- Rendu net au zoom ----------
   L'image de base de la page est limitée en taille (mémoire du téléphone). Quand on zoome,
   on redessine avec pdf.js la zone visible à la résolution exacte de l'écran, par-dessus. */
const sharp = { doc: null, docFor: null, page: null, pageFor: -1, task: null, timer: null, canvas: null, gen: 0 };

async function getPdfPage() {
  const id = V.project.id;
  if (sharp.docFor !== id) {
    if (sharp.doc) sharp.doc.destroy();
    sharp.doc = sharp.page = null;
    sharp.pageFor = -1;
    sharp.docFor = id;
    const f = await db.getFile(id);
    if (!f) throw new Error('PDF introuvable');
    const { loadPdf } = await loadPdfModule();
    const doc = await loadPdf(f.data);
    if (sharp.docFor !== id) {
      doc.destroy();
      throw new Error('projet changé');
    }
    sharp.doc = doc;
  }
  if (sharp.pageFor !== V.page) {
    sharp.page = await sharp.doc.getPage(V.page + 1);
    sharp.pageFor = V.page;
  }
  return sharp.page;
}
function releasePdf() {
  hideSharp();
  if (sharp.doc) sharp.doc.destroy();
  sharp.doc = sharp.page = sharp.docFor = null;
  sharp.pageFor = -1;
}
function hideSharp() {
  sharp.gen++;
  clearTimeout(sharp.timer);
  if (sharp.task) sharp.task.cancel();
  sharp.task = null;
  if (sharp.canvas) {
    sharp.canvas.width = sharp.canvas.height = 0;
    sharp.canvas = null;
    queueRedraw();
  }
}
function scheduleSharp() {
  clearTimeout(sharp.timer);
  sharp.timer = setTimeout(renderSharp, 150);
}
async function renderSharp() {
  if (!V.project || !V.W) return;
  const gen = ++sharp.gen;
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  let k = V.s * dpr; // pixels écran par pixel de l'image de base
  if (k <= 1.05) {
    hideSharp();
    return;
  }
  const r = stage.getBoundingClientRect();
  let x0 = -V.tx / V.s, y0 = -V.ty / V.s;
  let x1 = (r.width - V.tx) / V.s, y1 = (r.height - V.ty) / V.s;
  // Rendu déjà prêt (ou en cours) qui couvre la vue à une résolution proche : on le garde.
  // Évite de recommencer un long rendu à chaque petit déplacement ou toucher.
  const fits = (s) =>
    s && s.rect.x0 <= Math.max(0, x0) + 0.5 && s.rect.y0 <= Math.max(0, y0) + 0.5 &&
    s.rect.x1 >= Math.min(V.W, x1) - 0.5 && s.rect.y1 >= Math.min(V.H, y1) - 0.5 &&
    s.k >= k * 0.85 - 0.01 && s.k <= k * 1.8;
  if (sharp.canvas && fits({ rect: sharp.rect, k: sharp.k })) return;
  if (sharp.task && fits(sharp.pending)) return;
  const mx = (x1 - x0) * 0.35, my = (y1 - y0) * 0.35; // marge pour les déplacements
  x0 = Math.max(0, x0 - mx);
  y0 = Math.max(0, y0 - my);
  x1 = Math.min(V.W, x1 + mx);
  y1 = Math.min(V.H, y1 + my);
  if (x1 - x0 < 1 || y1 - y0 < 1) return;
  const maxPx = 10e6;
  if ((x1 - x0) * (y1 - y0) * k * k > maxPx) k = Math.sqrt(maxPx / ((x1 - x0) * (y1 - y0)));
  let page;
  try {
    page = await getPdfPage();
  } catch (e) {
    console.warn('rendu net', e);
    return;
  }
  if (gen !== sharp.gen) return;
  const base = V.W / page.getViewport({ scale: 1 }).width;
  const viewport = page.getViewport({ scale: base * k, offsetX: -x0 * k, offsetY: -y0 * k });
  const c = document.createElement('canvas');
  c.width = Math.ceil((x1 - x0) * k);
  c.height = Math.ceil((y1 - y0) * k);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  if (sharp.task) sharp.task.cancel();
  const task = page.render({ canvasContext: ctx, canvas: c, viewport });
  sharp.task = task;
  sharp.pending = { rect: { x0, y0, x1, y1 }, k };
  try {
    await task.promise;
  } catch (e) {
    if (e?.name !== 'RenderingCancelledException') console.warn('rendu net', e);
    if (sharp.task === task) sharp.task = sharp.pending = null;
    c.width = c.height = 0;
    return; // annulé (nouveau zoom entre-temps)
  }
  if (gen !== sharp.gen) {
    c.width = c.height = 0;
    return;
  }
  sharp.task = null;
  const old = sharp.canvas;
  sharp.canvas = c;
  sharp.rect = { x0, y0, x1, y1 };
  sharp.k = k;
  sharp.pending = null;
  if (old) old.width = old.height = 0;
  queueRedraw();
}

async function openProject(id) {
  if (V.project && V.project.id === id) return;
  await closeViewer();
  const p = await db.getProject(id);
  if (!p) {
    location.hash = '#/';
    return;
  }
  V.project = p;
  V.undo = [];
  $('home').hidden = true;
  $('viewer').hidden = false;
  $('projTitle').textContent = p.name;
  $('opacityQuick').value = Math.round(p.pdfOpacity * 100);
  await showPage(p.currentPage || 0);
}

async function closeViewer() {
  if (!V.project) return;
  await flushSave();
  V.project = null;
  releasePdf();
  if (V.imgUrl) URL.revokeObjectURL(V.imgUrl);
  V.imgUrl = null;
  freeMips();
  pageImg.removeAttribute('src');
  overlay.width = overlay.height = 0;
  closeSheet();
  endManual();
}

async function showPage(i) {
  const p = V.project;
  await flushSave();
  i = Math.max(0, Math.min(p.pages.length - 1, i));
  V.page = i;
  p.currentPage = i;
  const pg = p.pages[i];

  hideSharp();
  showLoading('Ouverture de la page…');
  try {
    let im = await db.getImage(p.id + ':' + i);
    let blob;
    if (im) blob = new Blob([im.data], { type: im.type });
    else {
      const { rerenderPage } = await loadPdfModule();
      const c = await rerenderPage(p.id, i);
      blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.92));
    }
    if (V.imgUrl) URL.revokeObjectURL(V.imgUrl);
    V.imgUrl = URL.createObjectURL(blob);
    pageImg.src = V.imgUrl;
    await pageImg.decode().catch(() => new Promise((r) => (pageImg.onload = r)));
  } finally {
    hideLoading();
  }
  V.W = pageImg.naturalWidth || pg.w;
  V.H = pageImg.naturalHeight || pg.h;
  freeMips();
  buildMips();

  await upgradeGrid(pg);
  await loadGrid();
  applyOpacity();
  updatePageNav();
  fitView();
  redraw();
  updateProgress();
}

// Grilles importées avec une ancienne version : positions affinées sur l'image en pleine
// résolution (même nombre de carrés, la progression est gardée).
async function upgradeGrid(pg) {
  if (!pg.grid || pg.gridV === 2) return;
  showLoading('Amélioration de la précision de la grille…');
  try {
    const { refineOnCanvas } = await loadPdfModule();
    const c = document.createElement('canvas');
    c.width = V.W;
    c.height = V.H;
    c.getContext('2d', { willReadFrequently: true }).drawImage(pageImg, 0, 0);
    // anciennes versions : décalage d'un demi-pixel de détection
    const fixHalf = (arr, n) => arr.map((v) => v + 0.5 / n);
    const det = 2000 / Math.max(V.W, V.H);
    const old = { xs: fixHalf(pg.grid.xs, V.W * det), ys: fixHalf(pg.grid.ys, V.H * det) };
    pg.grid = refineOnCanvas(c, old);
    pg.gridV = 2;
    c.width = c.height = 0;
    V.dirty = true;
    await flushSave();
  } catch (e) {
    console.warn('affinage grille', e);
  } finally {
    hideLoading();
  }
}

async function loadGrid() {
  const p = V.project, pg = p.pages[V.page];
  if (pg.grid) {
    V.gx = pg.grid.xs.map((x) => x * V.W);
    V.gy = pg.grid.ys.map((y) => y * V.H);
    V.cols = V.gx.length - 1;
    V.rows = V.gy.length - 1;
    const saved = await db.getProgress(p.id + ':' + V.page);
    V.done = saved && saved.length === V.cols * V.rows ? new Uint8Array(saved) : new Uint8Array(V.cols * V.rows);
  } else {
    V.gx = V.gy = null;
    V.cols = V.rows = 0;
    V.done = null;
  }
  $('noGrid').hidden = !!pg.grid;
}

function updatePageNav() {
  const n = V.project.pages.length;
  $('pageNav').hidden = n < 2;
  $('pageLabel').textContent = `Page ${V.page + 1} / ${n}`;
  $('btnPrev').disabled = V.page === 0;
  $('btnNext').disabled = V.page === n - 1;
}

function updateProgress() {
  const pg = V.project.pages[V.page];
  const { done, total } = projectTotals(V.project);
  let t = total ? `${fmt(done)} / ${fmt(total)} carrés · ${pct(done, total)} %` : 'Aucune grille';
  if (V.project.pages.length > 1 && pg.total) t += ` (page : ${pct(pg.done, pg.total)} %)`;
  $('progressText').textContent = t;
  $('btnUndo').disabled = V.undo.length === 0;
}

function applyOpacity() {
  pdfCanvas.style.opacity = V.project.pdfOpacity;
}

/* ---------- Dessin de la couche des carrés ----------
   La couche fait la taille de l'écran (en pixels physiques) et ne contient que la zone
   visible : les carrés validés sont donc toujours nets, avec des bords francs, quel que
   soit le zoom. Couleur pleine qui recouvre toute la case (jusqu'au milieu des lignes). */
let redrawQueued = false;
function queueRedraw() {
  if (redrawQueued) return;
  redrawQueued = true;
  requestAnimationFrame(() => {
    redrawQueued = false;
    redraw();
  });
}
function resizeOverlay() {
  const dpr = window.devicePixelRatio || 1;
  const r = stage.getBoundingClientRect();
  const w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
  for (const c of [overlay, pdfCanvas]) {
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
  }
}

/* Le modèle est dessiné dans une toile à la taille de l'écran (et non plus en
   agrandissant une très grande image) : pas de zones noires non dessinées sur Android.
   Des versions réduites de l'image servent quand on dézoome (rapide et sans crénelage). */
function buildMips() {
  V.mips = [{ src: pageImg, k: 1 }];
  let src = pageImg, w = V.W, h = V.H;
  for (let k = 0.5; k >= 0.125; k /= 2) {
    w = Math.max(1, Math.round(w / 2));
    h = Math.max(1, Math.round(h / 2));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const x = c.getContext('2d');
    x.imageSmoothingQuality = 'high';
    x.drawImage(src, 0, 0, w, h);
    V.mips.push({ src: c, k });
    src = c;
  }
}
function freeMips() {
  for (const m of V.mips || []) if (m.src !== pageImg) m.src.width = m.src.height = 0;
  V.mips = null;
}
function drawPdf(ks, ox, oy) {
  pctx.setTransform(1, 0, 0, 1, 0, 0);
  pctx.clearRect(0, 0, pdfCanvas.width, pdfCanvas.height);
  if (!V.W || !V.mips) return;
  // niveau le plus petit qui reste au moins aussi détaillé que l'écran
  let m = V.mips[0];
  for (const l of V.mips) if (l.k >= ks) m = l;
  pctx.setTransform(ks, 0, 0, ks, ox, oy);
  pctx.imageSmoothingEnabled = true;
  pctx.imageSmoothingQuality = ks < 1 ? 'medium' : 'low';
  pctx.fillStyle = '#fff';
  pctx.fillRect(0, 0, V.W, V.H);
  pctx.drawImage(m.src, 0, 0, V.W, V.H);
  if (sharp.canvas && sharp.rect) {
    const r = sharp.rect;
    pctx.drawImage(sharp.canvas, r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0);
  }
}

function redraw() {
  if (!V.project) return;
  resizeOverlay();
  const dpr = overlay.width / stage.getBoundingClientRect().width || 1;
  const ks = V.s * dpr, ox = V.tx * dpr, oy = V.ty * dpr;
  drawPdf(ks, ox, oy);
  octx.setTransform(1, 0, 0, 1, 0, 0);
  octx.clearRect(0, 0, overlay.width, overlay.height);
  if (!V.gx) return drawManualMarks();
  const X = (wx) => Math.round(wx * ks + ox); // monde -> pixel écran (arrondi = bord franc)
  const Y = (wy) => Math.round(wy * ks + oy);
  const { gx, gy, cols, rows, done } = V;
  // seulement les carrés visibles
  const c0 = Math.max(0, bisectFloor(gx, -ox / ks)), c1 = Math.min(cols, bisectFloor(gx, (overlay.width - ox) / ks) + 1);
  const r0 = Math.max(0, bisectFloor(gy, -oy / ks)), r1 = Math.min(rows, bisectFloor(gy, (overlay.height - oy) / ks) + 1);
  octx.fillStyle = V.project.color;
  for (let r = r0; r < r1; r++) {
    const y0 = Y(gy[r]), y1 = Y(gy[r + 1]);
    if (y1 <= y0) continue;
    let c = c0;
    while (c < c1) {
      if (!done[r * cols + c]) {
        c++;
        continue;
      }
      let e = c;
      while (e < c1 && done[r * cols + e]) e++;
      const x0 = X(gx[c]), x1 = X(gx[e]);
      octx.fillRect(x0, y0, Math.max(1, x1 - x0), y1 - y0);
      c = e;
    }
  }
  // grille noire par-dessus tout (modèle < carrés validés < grille)
  if (V.project.gridOverlay !== false) {
    const cellPx = ((gx[cols] - gx[0]) / cols) * ks;
    if (cellPx >= 3) {
      octx.fillStyle = '#000';
      const thin = Math.max(1, Math.min(Math.round(3 * dpr), Math.round(cellPx * 0.06)));
      const thick = thin * 2 + 1;
      const top = Y(gy[r0]), bottom = Y(gy[r1]), left = X(gx[c0]), right = X(gx[c1]);
      const showMinor = cellPx >= 6;
      for (let c = c0; c <= c1; c++) {
        const major = c % 10 === 0 || c === cols;
        if (!major && !showMinor) continue;
        const t = major ? thick : thin;
        octx.fillRect(X(gx[c]) - (t >> 1), top, t, bottom - top);
      }
      for (let r = r0; r <= r1; r++) {
        const major = r % 10 === 0 || r === rows;
        if (!major && !showMinor) continue;
        const t = major ? thick : thin;
        octx.fillRect(left, Y(gy[r]) - (t >> 1), right - left, t);
      }
    }
  }
  // case visée pendant l'appui
  if (V.target >= 0 && V.target < cols * rows) {
    const c = V.target % cols, r = (V.target / cols) | 0;
    const x0 = X(gx[c]), x1 = X(gx[c + 1]), y0 = Y(gy[r]), y1 = Y(gy[r + 1]);
    const lw = Math.max(2, Math.round(3 * dpr));
    octx.lineWidth = lw;
    octx.strokeStyle = '#fff';
    octx.strokeRect(x0 - lw, y0 - lw, x1 - x0 + 2 * lw, y1 - y0 + 2 * lw);
    octx.strokeStyle = '#0ea5e9';
    octx.strokeRect(x0 - lw * 2, y0 - lw * 2, x1 - x0 + 4 * lw, y1 - y0 + 4 * lw);
  }
  drawManualMarks();
}
function bisectFloor(arr, v) {
  if (v < arr[0]) return 0;
  let lo = 0, hi = arr.length - 1;
  if (v >= arr[hi]) return hi;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] <= v) lo = mid;
    else hi = mid;
  }
  return lo;
}

function drawManualMarks() {
  if (!V.manual || !V.manual.p1) return;
  const dpr = overlay.width / stage.getBoundingClientRect().width || 1;
  const x = (V.manual.p1.x * V.s + V.tx) * dpr, y = (V.manual.p1.y * V.s + V.ty) * dpr;
  const r = 24 * dpr;
  octx.setTransform(1, 0, 0, 1, 0, 0);
  octx.strokeStyle = '#0ea5e9';
  octx.lineWidth = 3 * dpr;
  octx.beginPath();
  octx.moveTo(x - r, y);
  octx.lineTo(x + r, y);
  octx.moveTo(x, y - r);
  octx.lineTo(x, y + r);
  octx.stroke();
}

/* ---------- Vue : zoom / déplacement ---------- */
// La page ne peut pas sortir de l'écran : plus petite que l'écran = centrée,
// plus grande = ses bords ne dépassent pas une petite marge.
function clampPan() {
  const r = stage.getBoundingClientRect();
  const m = 48;
  // contenu = la grille si elle existe, sinon la page
  const bx0 = V.gx ? V.gx[0] : 0, bx1 = V.gx ? V.gx[V.cols] : V.W;
  const by0 = V.gy ? V.gy[0] : 0, by1 = V.gy ? V.gy[V.rows] : V.H;
  const pw = (bx1 - bx0) * V.s, ph = (by1 - by0) * V.s;
  if (pw <= r.width) V.tx = (r.width - pw) / 2 - bx0 * V.s;
  else V.tx = Math.min(m - bx0 * V.s, Math.max(r.width - m - bx1 * V.s, V.tx));
  if (ph <= r.height) V.ty = (r.height - ph) / 2 - by0 * V.s;
  else V.ty = Math.min(m - by0 * V.s, Math.max(r.height - m - by1 * V.s, V.ty));
}
function applyView() {
  if (!(V.s > 0) || !Number.isFinite(V.tx) || !Number.isFinite(V.ty)) return;
  clampPan();
  queueRedraw();
  scheduleSharp();
}
function clampScale(s) {
  const cell = V.gx ? (V.gx[V.cols] - V.gx[0]) / V.cols : 20;
  const max = Math.max(V.fit * 4, 160 / cell);
  return Math.min(max, Math.max(V.fit * 0.5, s));
}
// Vue d'ensemble : la grille du modèle centrée à l'écran (sinon la page entière)
function fitView() {
  const r = stage.getBoundingClientRect();
  let bx0 = 0, by0 = 0, bx1 = V.W, by1 = V.H;
  if (V.gx) {
    const mx = (V.gx[V.cols] - V.gx[0]) * 0.02, my = (V.gy[V.rows] - V.gy[0]) * 0.02;
    bx0 = Math.max(0, V.gx[0] - mx);
    bx1 = Math.min(V.W, V.gx[V.cols] + mx);
    by0 = Math.max(0, V.gy[0] - my);
    by1 = Math.min(V.H, V.gy[V.rows] + my);
  }
  V.fit = Math.min(r.width / (bx1 - bx0), r.height / (by1 - by0));
  V.s = V.fit;
  V.tx = (r.width - (bx1 + bx0) * V.s) / 2;
  V.ty = (r.height - (by1 + by0) * V.s) / 2;
  applyView();
}
function zoomAt(factor, cx, cy) {
  const s = clampScale(V.s * factor);
  const wx = (cx - V.tx) / V.s, wy = (cy - V.ty) / V.s;
  V.s = s;
  V.tx = cx - wx * s;
  V.ty = cy - wy * s;
  applyView();
  if (V.manual) redraw();
}
function zoomCenter(f) {
  const r = stage.getBoundingClientRect();
  zoomAt(f, r.width / 2, r.height / 2);
}

/* ---------- Carrés ---------- */
function bisect(arr, v) {
  let lo = 0, hi = arr.length - 1;
  if (v < arr[0] || v >= arr[hi]) return -1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] <= v) lo = mid;
    else hi = mid;
  }
  return lo;
}
function cellAt(sx, sy) {
  if (!V.gx) return -1;
  const wx = (sx - V.tx) / V.s, wy = (sy - V.ty) / V.s;
  const c = bisect(V.gx, wx), r = bisect(V.gy, wy);
  return c < 0 || r < 0 ? -1 : r * V.cols + c;
}
function setCells(cells, val) {
  const pg = V.project.pages[V.page];
  const changed = [];
  for (const i of cells) {
    if (V.done[i] !== val) {
      V.done[i] = val;
      pg.done += val ? 1 : -1;
      changed.push(i);
    }
  }
  return changed;
}
function toggleCell(i) {
  const val = V.done[i] ? 0 : 1;
  const changed = setCells([i], val);
  if (!changed.length) return;
  V.undo.push({ page: V.page, cells: changed, val });
  if (V.undo.length > 500) V.undo.shift();
  navigator.vibrate?.(8);
  afterChange();
}
function afterChange() {
  redraw();
  updateProgress();
  scheduleSave();
}
function undo() {
  const last = V.undo.pop();
  if (!last) return;
  if (last.page !== V.page) {
    V.undo.push(last);
    showPage(last.page).then(undo);
    return;
  }
  setCells(last.cells, last.val ? 0 : 1);
  afterChange();
}

/* ---------- Sauvegarde ---------- */
function scheduleSave() {
  clearTimeout(V.saveTimer);
  V.saveTimer = setTimeout(flushSave, 400);
  V.dirty = true;
}
async function flushSave() {
  clearTimeout(V.saveTimer);
  if (!V.project || !V.dirty) return;
  V.dirty = false;
  V.project.updatedAt = Date.now();
  const writes = [db.saveProject(V.project)];
  if (V.done) writes.push(db.saveProgress(V.project.id + ':' + V.page, V.done.slice()));
  try {
    await Promise.all(writes);
  } catch (e) {
    console.error(e);
    toast("Erreur d'enregistrement : " + e.message);
  }
}
function saveSettings() {
  V.dirty = true;
  flushSave();
}
document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && flushSave());
window.addEventListener('pagehide', flushSave);

/* ---------- Gestes ---------- */
const pointers = new Map();
let gesture = null;

function local(e) {
  const r = stage.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}

stage.addEventListener('pointerdown', (e) => {
  if (e.target.closest('button')) return;
  // premier doigt d'un nouveau geste : oublie d'éventuels doigts « fantômes »
  if (e.isPrimary && e.pointerType === 'touch') {
    pointers.clear();
    gesture = null;
  }
  try {
    stage.setPointerCapture(e.pointerId);
  } catch {
    /* rien */
  }
  pointers.set(e.pointerId, local(e));
  if (pointers.size === 1) {
    const pt = local(e);
    gesture = { type: 'single', start: pt, t: performance.now(), tx: V.tx, ty: V.ty, moved: false, multi: false, painted: null };
    // montre tout de suite la case visée (cadre bleu) : on voit où le doigt tombe
    if (!V.manual && !V.paint && tapAllowed()) setTarget(cellAt(pt.x, pt.y));
    if (V.paint && !V.manual) {
      const i = cellAt(pt.x, pt.y);
      if (i >= 0) {
        gesture.paintVal = V.done[i] ? 0 : 1;
        gesture.painted = new Set();
        gesture.type = 'paint';
        paintAt(pt);
      }
    }
  } else if (pointers.size === 2) {
    setTarget(-1);
    const [a, b] = [...pointers.values()];
    gesture = {
      type: 'pinch',
      d0: Math.hypot(a.x - b.x, a.y - b.y) || 1,
      m0: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      s0: V.s, tx0: V.tx, ty0: V.ty,
      multi: true,
      prevPaint: gesture && gesture.type === 'paint' ? gesture : null,
    };
    if (gesture.prevPaint) commitPaint(gesture.prevPaint);
  }
});

stage.addEventListener('pointermove', (e) => {
  if (!pointers.has(e.pointerId)) return;
  pointers.set(e.pointerId, local(e));
  if (!gesture) return;
  if (gesture.type === 'pinch' && pointers.size >= 2) {
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
    const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const s = clampScale((gesture.s0 * d) / gesture.d0);
    const wx = (gesture.m0.x - gesture.tx0) / gesture.s0, wy = (gesture.m0.y - gesture.ty0) / gesture.s0;
    V.s = s;
    V.tx = m.x - wx * s;
    V.ty = m.y - wy * s;
    applyView();
  } else if (gesture.type === 'single') {
    const p = pointers.get(e.pointerId);
    const dx = p.x - gesture.start.x, dy = p.y - gesture.start.y;
    if (!gesture.moved && Math.hypot(dx, dy) > 8) {
      gesture.moved = true;
      setTarget(-1);
    }
    if (gesture.moved) {
      V.tx = gesture.tx + dx;
      V.ty = gesture.ty + dy;
      applyView();
    }
  } else if (gesture.type === 'paint') {
    paintAt(pointers.get(e.pointerId));
  }
});

function endPointer(e) {
  if (!pointers.has(e.pointerId)) return;
  scheduleSharp(); // relance le rendu net éventuellement interrompu par le geste
  const pt = pointers.get(e.pointerId);
  pointers.delete(e.pointerId);
  if (!gesture) return;
  if (gesture.type === 'paint') {
    commitPaint(gesture);
    gesture = null;
  } else if (gesture.type === 'single') {
    const quick = performance.now() - gesture.t < 1200;
    if (!gesture.moved && !gesture.multi && quick && e.type === 'pointerup') onTap(pt);
    setTarget(-1);
    gesture = null;
  } else if (gesture.type === 'pinch') {
    if (pointers.size === 1) {
      // on continue en déplacement avec le doigt restant, sans valider de carré
      const [p] = [...pointers.values()];
      gesture = { type: 'single', start: p, t: 0, tx: V.tx, ty: V.ty, moved: true, multi: true };
    } else if (pointers.size === 0) gesture = null;
    if (V.manual) redraw();
  }
}
stage.addEventListener('pointerup', endPointer);
stage.addEventListener('pointercancel', endPointer);
stage.addEventListener('lostpointercapture', endPointer);

stage.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault();
    const p = local(e);
    zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0025)), p.x, p.y);
  },
  { passive: false }
);
// Safari : empêche le zoom de la page entière
document.addEventListener('gesturestart', (e) => e.preventDefault());

function paintAt(pt) {
  const i = cellAt(pt.x, pt.y);
  if (i < 0 || gesture.painted.has(i)) return;
  gesture.painted.add(i);
  const changed = setCells([i], gesture.paintVal);
  if (changed.length) {
    gesture.changed = (gesture.changed || []).concat(changed);
    redraw();
    updateProgress();
  }
}
function commitPaint(g) {
  if (g.changed && g.changed.length) {
    V.undo.push({ page: V.page, cells: g.changed, val: g.paintVal });
    g.changed = [];
    navigator.vibrate?.(8);
    afterChange();
  }
}

// carrés assez grands à l'écran pour viser au doigt (sinon : « Zoomez »)
function tapAllowed() {
  return !V.gx || ((V.gx[V.cols] - V.gx[0]) / V.cols) * V.s >= 14;
}
function setTarget(i) {
  if (V.target === i) return;
  V.target = i;
  queueRedraw();
}

function onTap(pt) {
  if (V.manual) return manualTap(pt);
  // trop dézoomé : un toucher serait forcément imprécis (ou accidentel)
  if (V.gx && !tapAllowed()) {
    toast('Zoomez pour valider un carré');
    return;
  }
  const i = cellAt(pt.x, pt.y);
  if (i >= 0) toggleCell(i);
}

/* ---------- Correction manuelle de la grille ---------- */
function startManual() {
  closeSheet();
  V.manual = { p1: null };
  V.paint = false;
  $('btnPaint').setAttribute('aria-pressed', 'false');
  showBanner('Zoomez puis touchez le coin HAUT-GAUCHE de la grille');
}
function endManual() {
  V.manual = null;
  $('banner').hidden = true;
}
function showBanner(t) {
  const b = $('banner');
  b.textContent = t;
  b.hidden = false;
}
async function manualTap(pt) {
  const w = { x: (pt.x - V.tx) / V.s, y: (pt.y - V.ty) / V.s };
  if (!V.manual.p1) {
    V.manual.p1 = w;
    redraw();
    showBanner('Touchez maintenant le coin BAS-DROIT de la grille');
    return;
  }
  const p1 = V.manual.p1, p2 = w;
  const x0 = Math.min(p1.x, p2.x), x1 = Math.max(p1.x, p2.x);
  const y0 = Math.min(p1.y, p2.y), y1 = Math.max(p1.y, p2.y);
  if (x1 - x0 < 10 || y1 - y0 < 10) {
    toast('Les deux coins sont trop proches, recommencez');
    V.manual.p1 = null;
    redraw();
    showBanner('Touchez le coin HAUT-GAUCHE de la grille');
    return;
  }
  $('banner').hidden = true;
  // propose un nombre de carrés à partir de la grille actuelle si elle existe
  let cols = V.cols, rows = V.rows;
  if (V.gx) {
    const cw = (V.gx[V.cols] - V.gx[0]) / V.cols, ch = (V.gy[V.rows] - V.gy[0]) / V.rows;
    cols = Math.max(1, Math.round((x1 - x0) / cw));
    rows = Math.max(1, Math.round((y1 - y0) / ch));
  }
  $('gridCols').value = cols || '';
  $('gridRows').value = rows || '';
  const dlg = $('gridDialog');
  dlg.returnValue = '';
  dlg.showModal();
  const res = await new Promise((r) => dlg.addEventListener('close', () => r(dlg.returnValue), { once: true }));
  const c = parseInt($('gridCols').value, 10), r = parseInt($('gridRows').value, 10);
  endManual();
  if (res !== 'ok' || !(c > 0 && r > 0)) {
    redraw();
    return;
  }
  await setGrid(uniformGrid(x0 / V.W, y0 / V.H, x1 / V.W, y1 / V.H, c, r));
  toast(`Grille de ${c} × ${r} carrés enregistrée`);
}

async function setGrid(grid) {
  const p = V.project, pg = p.pages[V.page];
  const sameSize = pg.grid && pg.grid.xs.length === grid.xs.length && pg.grid.ys.length === grid.ys.length;
  if (!sameSize && pg.done > 0 && !confirm('La taille de la grille change : la progression de cette page sera remise à zéro. Continuer ?')) {
    redraw();
    return false;
  }
  pg.grid = grid;
  pg.gridV = 2;
  pg.total = (grid.xs.length - 1) * (grid.ys.length - 1);
  if (!sameSize) {
    pg.done = 0;
    await db.saveProgress(p.id + ':' + V.page, new Uint8Array(pg.total));
    V.undo = V.undo.filter((u) => u.page !== V.page);
  }
  V.dirty = true;
  await flushSave();
  await loadGrid();
  redraw();
  updateProgress();
  return true;
}

async function redetect() {
  closeSheet();
  showLoading('Recherche de la grille…');
  try {
    const { detectOnCanvas } = await loadPdfModule();
    const c = document.createElement('canvas');
    c.width = V.W;
    c.height = V.H;
    c.getContext('2d').drawImage(pageImg, 0, 0);
    const g = detectOnCanvas(c);
    c.width = c.height = 0;
    hideLoading();
    if (!g) {
      toast('Aucune grille trouvée. Utilisez « Corriger la grille ».', 4000);
      return;
    }
    if (await setGrid(g)) toast(`Grille détectée : ${g.xs.length - 1} × ${g.ys.length - 1} carrés`);
  } finally {
    hideLoading();
  }
}

/* ---------- Réglages ---------- */
function openSheet() {
  const p = V.project;
  $('opacity').value = Math.round(p.pdfOpacity * 100);
  $('opacityOut').textContent = Math.round(p.pdfOpacity * 100) + ' %';
  $('showGrid').checked = p.gridOverlay !== false;
  renderSwatches();
  $('sheet').hidden = false;
  $('sheetBackdrop').hidden = false;
}
function closeSheet() {
  $('sheet').hidden = true;
  $('sheetBackdrop').hidden = true;
}
function renderSwatches() {
  const box = $('swatches');
  box.innerHTML = '';
  const cur = V.project.color.toLowerCase();
  for (const c of COLORS) {
    const b = document.createElement('button');
    b.className = 'swatch';
    b.style.background = c;
    b.setAttribute('aria-label', 'Couleur ' + c);
    b.setAttribute('aria-pressed', String(c === cur));
    b.addEventListener('click', () => setColor(c));
    box.append(b);
  }
  const input = document.createElement('input');
  input.type = 'color';
  input.value = cur;
  input.setAttribute('aria-label', 'Autre couleur');
  input.addEventListener('input', () => setColor(input.value, false));
  box.append(input);
}
function setColor(c, rerender = true) {
  V.project.color = c;
  redraw();
  saveSettings();
  if (rerender) renderSwatches();
}
function setOpacity(v) {
  V.project.pdfOpacity = v / 100;
  $('opacity').value = v;
  $('opacityQuick').value = v;
  $('opacityOut').textContent = v + ' %';
  applyOpacity();
  clearTimeout(V.opTimer);
  V.opTimer = setTimeout(saveSettings, 300);
}

$('btnBack').addEventListener('click', () => {
  if (V.manual) {
    endManual();
    redraw();
    return;
  }
  location.hash = '#/';
});
$('btnUndo').addEventListener('click', undo);
$('btnSettings').addEventListener('click', openSheet);
$('btnCloseSheet').addEventListener('click', closeSheet);
$('sheetBackdrop').addEventListener('click', closeSheet);
$('opacity').addEventListener('input', (e) => setOpacity(+e.target.value));
$('opacityQuick').addEventListener('input', (e) => setOpacity(+e.target.value));
$('showGrid').addEventListener('change', (e) => {
  V.project.gridOverlay = e.target.checked;
  redraw();
  saveSettings();
});
$('btnFixGrid').addEventListener('click', startManual);
$('btnNoGridFix').addEventListener('click', startManual);
$('btnRedetect').addEventListener('click', redetect);
$('btnRename').addEventListener('click', () => {
  const name = prompt('Nom de la broderie :', V.project.name);
  if (name && name.trim()) {
    V.project.name = name.trim();
    $('projTitle').textContent = V.project.name;
    saveSettings();
  }
});
$('btnClearPage').addEventListener('click', () => {
  if (!V.done || !confirm('Effacer tous les carrés validés de cette page ?')) return;
  const cells = [];
  V.done.forEach((v, i) => v && cells.push(i));
  setCells(cells, 0);
  V.undo.push({ page: V.page, cells, val: 1 });
  closeSheet();
  afterChange();
});
$('btnPaint').addEventListener('click', () => {
  V.paint = !V.paint;
  $('btnPaint').setAttribute('aria-pressed', String(V.paint));
  toast(V.paint ? 'Mode glisser : un doigt colorie, deux doigts déplacent' : 'Mode normal : touchez un carré pour le valider');
});
$('btnZoomIn').addEventListener('click', () => zoomCenter(1.5));
$('btnZoomOut').addEventListener('click', () => zoomCenter(1 / 1.5));
$('btnFit').addEventListener('click', fitView);
$('btnPrev').addEventListener('click', () => showPage(V.page - 1));
$('btnNext').addEventListener('click', () => showPage(V.page + 1));
window.addEventListener('resize', () => V.project && fitView());

/* =========================================================
   Démarrage
   ========================================================= */
// Dans l'appli Android (Capacitor) les fichiers sont déjà sur le téléphone : pas besoin de service worker.
if ('serviceWorker' in navigator && location.protocol !== 'file:' && !window.Capacitor) {
  navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW', e));
}
window.__V = V; // pour les tests automatiques
window.__sharp = sharp;
route();
