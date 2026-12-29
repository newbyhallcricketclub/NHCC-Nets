// Clips and sessions kept on the device (IndexedDB) until they're uploaded.
const DB_NAME = 'nhcc-nets';
let dbp = null;

function db() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        d.createObjectStore('sessions', { keyPath: 'id' });
        const c = d.createObjectStore('clips', { keyPath: 'id' });
        c.createIndex('session', 'sessionId');
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  return dbp;
}

function tx(store, mode, fn) {
  return db().then(d => new Promise((resolve, reject) => {
    const t = d.transaction(store, mode);
    const s = t.objectStore(store);
    const out = fn(s);
    t.oncomplete = () => resolve(out && out.result !== undefined ? out.result : out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

export const store = {
  putSession: s => tx('sessions', 'readwrite', st => st.put(s)),
  getSession: id => tx('sessions', 'readonly', st => st.get(id)),
  sessions: () => tx('sessions', 'readonly', st => st.getAll()),
  deleteSession: async id => {
    const clips = await store.clips(id);
    await tx('clips', 'readwrite', st => clips.forEach(c => st.delete(c.id)));
    await tx('sessions', 'readwrite', st => st.delete(id));
  },
  putClip: c => tx('clips', 'readwrite', st => st.put(c)),
  clips: sessionId => tx('clips', 'readonly', st => st.index('session').getAll(sessionId)),
  deleteClip: id => tx('clips', 'readwrite', st => st.delete(id)),
  async usage() {
    if (navigator.storage && navigator.storage.estimate) return navigator.storage.estimate();
    return null;
  },
  async persist() {
    if (navigator.storage && navigator.storage.persist) {
      try { return await navigator.storage.persist(); } catch { return false; }
    }
    return false;
  },
};
