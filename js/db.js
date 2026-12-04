// Stockage local (IndexedDB) : nombre de projets illimité, tout reste sur l'iPad.
//   meta  : infos légères pour la liste (nom, taille, avancement…)
//   cells : couleurs des cases + cases faites (gros tableaux)
//   blobs : images (modèle d'origine recadré, miniature)

const NAME = 'ma-broderie';
const VERSION = 1;
let dbp = null;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(NAME, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('cells')) db.createObjectStore('cells', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('blobs')) db.createObjectStore('blobs');
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

function tx(stores, mode, fn) {
  return open().then(
    (db) =>
      new Promise((resolve, reject) => {
        const t = db.transaction(stores, mode);
        let out;
        const s = Array.isArray(stores) ? stores.map((n) => t.objectStore(n)) : [t.objectStore(stores)];
        const r = fn(...s);
        if (r && 'onsuccess' in r) r.onsuccess = () => (out = r.result);
        t.oncomplete = () => resolve(out);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error || new Error('Enregistrement annulé (espace plein ?)'));
      })
  );
}

export const db = {
  listMeta: () => tx('meta', 'readonly', (m) => m.getAll()).then((a) => (a || []).sort((x, y) => y.openedAt - x.openedAt)),
  getMeta: (id) => tx('meta', 'readonly', (m) => m.get(id)),
  putMeta: (meta) => tx('meta', 'readwrite', (m) => m.put(meta)),
  getCells: (id) => tx('cells', 'readonly', (c) => c.get(id)),
  getBlob: (key) => tx('blobs', 'readonly', (b) => b.get(key)),
  putBlob: (key, rec) => tx('blobs', 'readwrite', (b) => b.put(rec, key)),

  /** Enregistre un projet complet (création). */
  createProject: (meta, cells, blobs) =>
    tx(['meta', 'cells', 'blobs'], 'readwrite', (m, c, b) => {
      m.put(meta);
      c.put(cells);
      for (const k in blobs) b.put(blobs[k], meta.id + ':' + k);
    }),

  /** Sauvegarde de l'avancement (rapide : seulement les cases faites + compteurs). */
  saveProgress: (meta, id, done) =>
    tx(['meta', 'cells'], 'readwrite', (m, c) => {
      m.put(meta);
      const r = c.get(id);
      r.onsuccess = () => {
        const rec = r.result;
        if (rec) {
          rec.done = done;
          c.put(rec);
        }
      };
    }),

  deleteProject: (id) =>
    tx(['meta', 'cells', 'blobs'], 'readwrite', (m, c, b) => {
      m.delete(id);
      c.delete(id);
      for (const k of ['image', 'thumb', 'base', 'source']) b.delete(id + ':' + k);
    }),
};

// Demande à Safari de ne pas effacer les données de l'appli.
export function askPersistence() {
  try {
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  } catch (e) {
    /* rien */
  }
}
