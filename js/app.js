// Ma Broderie : accueil, import, vérification de la grille, broderie.
import { db, askPersistence } from './db.js';
import * as imp from './importer.js';
import { Calibrator } from './calibrate.js';
import { PatternView } from './viewer.js';

const $ = (id) => document.getElementById(id);
const screens = ['home', 'pages', 'calib', 'work'];
function show(id) {
  for (const s of screens) $(s).hidden = s !== id;
}

// ---------- petites aides d'interface ----------
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)));
function busy(text) {
  $('busy').hidden = !text;
  if (text) $('busyText').textContent = text;
}
let toastTimer = 0;
function toast(text, ms = 3000) {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), ms);
}
function dialog(text, { input = null, ok = 'OK', danger = false } = {}) {
  return new Promise((resolve) => {
    $('dialogText').textContent = text;
    const inp = $('dialogInput');
    inp.hidden = input === null;
    if (input !== null) inp.value = input;
    $('dialogOk').textContent = ok;
    $('dialogOk').style.background = danger ? '' : '';
    $('dialog').hidden = false;
    if (input !== null) setTimeout(() => inp.focus(), 50);
    const done = (v) => {
      $('dialog').hidden = true;
      $('dialogOk').onclick = $('dialogCancel').onclick = null;
      resolve(v);
    };
    $('dialogOk').onclick = () => done(input !== null ? inp.value.trim() : true);
    $('dialogCancel').onclick = () => done(null);
  });
}
const fmt = (n) => n.toLocaleString('fr-FR');
const pct = (m) => (m.total ? Math.floor((m.done / m.total) * 1000) / 10 : 0);

// ---------- Accueil ----------
let thumbUrls = [];
async function renderHome() {
  show('home');
  thumbUrls.forEach(URL.revokeObjectURL);
  thumbUrls = [];
  const list = await db.listMeta();
  const box = $('projects');
  box.textContent = '';
  $('listTitle').hidden = !list.length;
  const last = list[0];
  $('btnContinue').disabled = !last;
  $('continueName').textContent = last ? `${last.name} · ${pct(last)} %` : "Aucun projet pour l'instant";
  for (const m of list) {
    const card = document.createElement('div');
    card.className = 'proj';
    card.innerHTML = `
      <button class="proj-open">
        <div class="proj-thumb"></div>
        <div class="proj-info">
          <div class="proj-name"></div>
          <div class="proj-meta"></div>
          <div class="proj-bar"><div></div></div>
        </div>
      </button>
      <button class="proj-menu" aria-label="Options">⋯</button>`;
    card.querySelector('.proj-name').textContent = m.name;
    card.querySelector('.proj-meta').textContent = `${fmt(m.done)} / ${fmt(m.total)} points · ${pct(m)} %`;
    card.querySelector('.proj-bar div').style.width = pct(m) + '%';
    card.querySelector('.proj-open').onclick = () => openProject(m.id);
    card.querySelector('.proj-menu').onclick = (e) => {
      e.stopPropagation();
      projectMenu(card, m);
    };
    box.appendChild(card);
    db.getBlob(m.id + ':thumb').then((rec) => {
      if (!rec) return;
      const url = URL.createObjectURL(new Blob([rec.data], { type: rec.type }));
      thumbUrls.push(url);
      const img = new Image();
      img.src = url;
      img.alt = '';
      card.querySelector('.proj-thumb').appendChild(img);
    });
  }
}

function closeMenus() {
  document.querySelectorAll('.menu').forEach((m) => m.remove());
}
document.addEventListener('pointerdown', (e) => {
  if (!e.target.closest('.menu') && !e.target.closest('.proj-menu')) closeMenus();
});

function projectMenu(card, m) {
  closeMenus();
  const menu = document.createElement('div');
  menu.className = 'menu';
  menu.innerHTML = '<button data-a="rename">Renommer</button><button data-a="reset">Tout décocher</button><button data-a="delete" class="danger">Supprimer</button>';
  card.appendChild(menu);
  menu.onclick = async (e) => {
    const a = e.target.dataset.a;
    closeMenus();
    if (a === 'rename') {
      const name = await dialog('Nouveau nom du projet :', { input: m.name });
      if (name) {
        m.name = name;
        await db.putMeta(m);
        renderHome();
      }
    } else if (a === 'reset') {
      if (await dialog(`Remettre « ${m.name} » à zéro ? Tous les points cochés seront décochés.`, { ok: 'Remettre à zéro' })) {
        m.done = 0;
        await db.saveProgress(m, m.id, new Uint8Array(m.cols * m.rows));
        const cells = await db.getCells(m.id);
        const t = imp.thumbnail(cells.colors, null, m.cols, m.rows);
        const blob = await new Promise((r) => t.toBlob(r, 'image/png'));
        await db.putBlob(m.id + ':thumb', { type: blob.type, data: await blob.arrayBuffer() });
        renderHome();
      }
    } else if (a === 'delete') {
      if (await dialog(`Supprimer « ${m.name} » ? Cette action est définitive.`, { ok: 'Supprimer' })) {
        await db.deleteProject(m.id);
        renderHome();
      }
    }
  };
}

// Le bouton d'import est un <label> relié au champ fichier : c'est le toucher lui-même
// qui ouvre le sélecteur (iOS refuse parfois un clic déclenché par le code).
$('fileInput').addEventListener('click', (e) => e.stopPropagation());
$('btnContinue').onclick = async () => {
  const [last] = await db.listMeta();
  if (last) openProject(last.id);
};

// ---------- Import ----------
let pdf = null; // PDF ouvert
let calib = null;
let importSrc = null; // canvas du modèle
let importToken = 0;

function cancelImport() {
  importToken++;
  if (pdf) pdf.close();
  pdf = null;
  if (calib) calib.destroy();
  calib = null;
  if (importSrc) importSrc.width = importSrc.height = 0;
  importSrc = null;
  busy(null);
  renderHome();
}
document.querySelectorAll('[data-action="cancel-import"]').forEach((b) => (b.onclick = cancelImport));

$('fileInput').onchange = async () => {
  const file = $('fileInput').files[0];
  $('fileInput').value = ''; // permet de réimporter le même fichier
  if (!file) return;
  const k = imp.kind(file);
  if (!k) {
    toast('Format non reconnu : choisis un fichier PDF, SVG ou une image.');
    return;
  }
  const token = ++importToken;
  const name = imp.baseName(file);
  try {
    busy('Ouverture du modèle…');
    await nextFrame();
    if (k === 'pdf') {
      pdf = await imp.openPdf(file);
      let page = 0;
      if (pdf.pages > 1) {
        busy(null);
        page = await pickPage(token);
        if (page === null || token !== importToken) return;
      }
      busy('Rendu du modèle en haute définition…');
      await nextFrame();
      importSrc = await pdf.render(page);
      pdf.close();
      pdf = null;
    } else if (k === 'svg') {
      importSrc = await imp.renderSvg(file);
    } else {
      importSrc = await imp.renderImage(file);
    }
    if (token !== importToken) return;
    busy('Recherche de la grille…');
    await nextFrame();
    const grid = imp.detect(importSrc);
    if (token !== importToken) return;
    busy(null);
    startCalibration(importSrc, grid, name);
  } catch (err) {
    console.error(err);
    busy(null);
    toast("Impossible d'ouvrir ce fichier : " + (err.message || err), 5000);
    cancelImport();
  }
};

function pickPage(token) {
  return new Promise((resolve) => {
    show('pages');
    const list = $('pageList');
    list.textContent = '';
    for (let i = 0; i < pdf.pages; i++) {
      const b = document.createElement('button');
      b.className = 'page-item';
      b.innerHTML = `<div class="ph" style="aspect-ratio:3/4"></div><span>Page ${i + 1}</span>`;
      b.onclick = () => resolve(i);
      list.appendChild(b);
    }
    // miniatures une par une
    (async () => {
      for (let i = 0; i < pdf.pages && token === importToken && pdf; i++) {
        try {
          const c = await pdf.thumb(i);
          if (token !== importToken) return;
          const ph = list.children[i].querySelector('.ph');
          ph.replaceWith(c);
        } catch (e) {
          /* page illisible */
        }
      }
    })();
    const prev = cancelImport;
    document.querySelectorAll('[data-action="cancel-import"]').forEach(
      (btn) =>
        (btn.onclick = () => {
          resolve(null);
          prev();
          document.querySelectorAll('[data-action="cancel-import"]').forEach((x) => (x.onclick = cancelImport));
        })
    );
  });
}

function updateCalibUi() {
  $('inCols').value = calib.cols;
  $('inRows').value = calib.rows;
}

function startCalibration(src, grid, name) {
  show('calib');
  document.querySelectorAll('[data-action="cancel-import"]').forEach((x) => (x.onclick = cancelImport));
  $('projName').value = name;
  const found = !!grid;
  calib = new Calibrator($('calibCanvas'), src, grid || imp.guessGrid(src), updateCalibUi);
  updateCalibUi();
  $('calibMsg').textContent = found
    ? `Grille trouvée : ${calib.cols} × ${calib.rows} cases. Zoome pour vérifier que les lignes roses suivent la grille du modèle, puis touche Valider.`
    : "Grille non trouvée automatiquement. Déplace les coins roses sur les coins de la grille et indique le nombre de colonnes et de lignes.";
  $('btnAdjust').classList.toggle('on', !found);
  calib.setAdjust(!found);
}

document.querySelectorAll('[data-step]').forEach((b) => {
  b.onclick = () => {
    if (!calib) return;
    const d = +b.dataset.d;
    if (b.dataset.step === 'cols') calib.setCount(calib.cols + d, calib.rows);
    else calib.setCount(calib.cols, calib.rows + d);
  };
});
$('inCols').onchange = () => calib && +$('inCols').value > 0 && calib.setCount(Math.round(+$('inCols').value), calib.rows);
$('inRows').onchange = () => calib && +$('inRows').value > 0 && calib.setCount(calib.cols, Math.round(+$('inRows').value));
$('btnAdjust').onclick = () => {
  if (!calib) return;
  const on = !calib.adjust;
  calib.setAdjust(on);
  $('btnAdjust').classList.toggle('on', on);
};

$('btnCalibOk').onclick = async () => {
  if (!calib || !importSrc) return;
  const name = $('projName').value.trim() || 'Ma broderie';
  const grid = calib.grid;
  const cols = grid.xs.length - 1, rows = grid.ys.length - 1;
  busy(`Préparation de ${fmt(cols * rows)} cases…`);
  await nextFrame();
  try {
    const p = await imp.buildProject(importSrc, grid, name);
    await db.createProject(p.meta, p.cells, p.blobs);
    askPersistence();
    calib.destroy();
    calib = null;
    importSrc.width = importSrc.height = 0;
    importSrc = null;
    busy(null);
    openProject(p.meta.id);
  } catch (err) {
    console.error(err);
    busy(null);
    toast("Échec de l'enregistrement : " + (err.message || err), 6000);
  }
};

// ---------- Broderie ----------
let view = null;
let originalUrl = null;

function updateWorkHeader() {
  const m = view.meta;
  $('workName').textContent = m.name;
  $('workProgress').textContent = `${fmt(m.done)} / ${fmt(m.total)} points · ${pct(m)} %`;
  $('progressFill').style.width = pct(m) + '%';
  $('btnUndo').disabled = !view.canUndo();
}

async function openProject(id) {
  busy('Ouverture…');
  try {
    const meta = await db.getMeta(id);
    const cells = await db.getCells(id);
    if (!meta || !cells) throw new Error('Projet introuvable');
    meta.openedAt = Date.now();
    db.putMeta(meta);
    show('work');
    await nextFrame();
    if (view) view.destroy();
    const top = document.querySelector('#work .bar').offsetHeight;
    view = new PatternView($('workCanvas'), meta, cells, null, { onChange: updateWorkHeader, margins: { top, bottom: 6 } });
    $('btnView').classList.remove('on');
    updateWorkHeader();
  } catch (err) {
    console.error(err);
    toast("Impossible d'ouvrir le projet : " + (err.message || err), 5000);
    renderHome();
  } finally {
    busy(null);
  }
}

async function closeProject() {
  if (!view) return renderHome();
  const v = view;
  view = null;
  try {
    await v.save();
    await v.saveThumb();
  } catch (e) {
    console.error(e);
  }
  v.destroy();
  if (originalUrl) URL.revokeObjectURL(originalUrl);
  originalUrl = null;
  renderHome();
}

$('btnBack').onclick = closeProject;
$('btnUndo').onclick = () => view && (view.undo(), updateWorkHeader());
$('btnFit').onclick = () => view && view.vp.fit();
$('btnView').onclick = async () => {
  if (!view) return;
  if (!view.image) {
    const rec = await db.getBlob(view.meta.id + ':image');
    if (!rec) return toast("Modèle d'origine indisponible");
    originalUrl = URL.createObjectURL(new Blob([rec.data], { type: rec.type }));
    const img = new Image();
    img.src = originalUrl;
    await img.decode().catch(() => {});
    if (!view) return;
    view.image = img;
  }
  const on = !view.showOriginal;
  view.setOriginal(on);
  $('btnView').classList.toggle('on', on);
  toast(on ? "Modèle d'origine" : 'Couleurs du modèle', 1200);
};

// sauvegarde si l'appli passe en arrière-plan
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && view) view.save();
});
window.addEventListener('pagehide', () => view && view.save());
// pas de zoom de page Safari (le zoom est géré par l'appli)
document.addEventListener('gesturestart', (e) => e.preventDefault());

// ---------- hors ligne ----------
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

// accès pour les tests automatiques
window.__broderie = { get view() { return view; } };

renderHome();
