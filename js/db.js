// Stockage local (IndexedDB) : projets, PDF d'origine, pages rendues, progression.
const DB_NAME = 'broderie';
const DB_VERSION = 1;

let dbPromise = null;

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      // projects : { id, name, createdAt, updatedAt, color, pdfOpacity, currentPage, pages: [{ w, h, grid, total, done }] }
      if (!db.objectStoreNames.contains('projects')) db.createObjectStore('projects', { keyPath: 'id' });
      // files : clé = id du projet, valeur = { data: ArrayBuffer } (le PDF d'origine)
      if (!db.objectStoreNames.contains('files')) db.createObjectStore('files');
      // images : clé = "id:page" (page rendue en JPEG) ou "id:thumb"
      if (!db.objectStoreNames.contains('images')) db.createObjectStore('images');
      // progress : clé = "id:page", valeur = Uint8Array (1 octet par carré, 1 = fait)
      if (!db.objectStoreNames.contains('progress')) db.createObjectStore('progress');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx(stores, mode, fn) {
  return open().then(
    (db) =>
      new Promise((resolve, reject) => {
        const t = db.transaction(stores, mode);
        let result;
        t.oncomplete = () => resolve(result);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error || new Error('Transaction annulée'));
        const r = fn(t);
        if (r && typeof r.then !== 'function') result = r;
        if (r instanceof IDBRequest) r.onsuccess = () => (result = r.result);
      })
  );
}

function get(store, key) {
  return tx([store], 'readonly', (t) => t.objectStore(store).get(key));
}
function put(store, value, key) {
  return tx([store], 'readwrite', (t) => {
    t.objectStore(store).put(value, key);
  });
}

export const db = {
  async listProjects() {
    const all = await tx(['projects'], 'readonly', (t) => t.objectStore('projects').getAll());
    return (all || []).sort((a, b) => b.updatedAt - a.updatedAt);
  },
  getProject: (id) => get('projects', id),
  saveProject: (p) => put('projects', p),
  getFile: (id) => get('files', id),
  saveFile: (id, data) => put('files', { data }, id),
  getImage: (key) => get('images', key),
  saveImage: (key, buf, type) => put('images', { data: buf, type }, key),
  getProgress: (key) => get('progress', key),
  saveProgress: (key, arr) => put('progress', arr, key),
  async deleteProject(id) {
    const p = await get('projects', id);
    const n = p ? p.pages.length : 0;
    await tx(['projects', 'files', 'images', 'progress'], 'readwrite', (t) => {
      t.objectStore('projects').delete(id);
      t.objectStore('files').delete(id);
      t.objectStore('images').delete(id + ':thumb');
      for (let i = 0; i < n; i++) {
        t.objectStore('images').delete(id + ':' + i);
        t.objectStore('progress').delete(id + ':' + i);
      }
    });
  },
};
