/* Money Tracker — saving on the phone.
   Everything lives in IndexedDB in this browser/app, one store per kind of record.
   Writes that belong together (an income and its split, a tick and its transfer)
   go in one IndexedDB transaction, so either all of it is saved or none of it is. */
(function (root) {
  'use strict';
  const NAME = 'money-tracker';
  const VERSION = 1;
  const STORES = ['accounts', 'wallets', 'categories', 'txns', 'splits', 'meta'];
  let db = null;

  function open() {
    return new Promise((resolve, reject) => {
      if (!('indexedDB' in root)) return reject(new Error('This browser cannot save data (no IndexedDB).'));
      const req = indexedDB.open(NAME, VERSION);
      req.onupgradeneeded = () => {
        const d = req.result;
        for (const s of STORES) if (!d.objectStoreNames.contains(s)) d.createObjectStore(s, { keyPath: 'id' });
      };
      req.onsuccess = () => { db = req.result; resolve(db); };
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error('Close the other open copy of Money Tracker and try again.'));
    });
  }

  function all(store) {
    return new Promise((resolve, reject) => {
      const r = db.transaction(store).objectStore(store).getAll();
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }

  /** ops: [{ store, put: obj } | { store, del: id } | { store, clear: true }] in one transaction. */
  function batch(ops) {
    const names = [...new Set(ops.map((o) => o.store))];
    return new Promise((resolve, reject) => {
      const tx = db.transaction(names, 'readwrite');
      for (const o of ops) {
        const st = tx.objectStore(o.store);
        if (o.clear) st.clear();
        else if (o.del != null) st.delete(o.del);
        else st.put(o.put);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Save was cancelled.'));
    });
  }

  /** Load the whole app state. Returns null on a brand new install. */
  async function load() {
    await open();
    const meta = await all('meta');
    const settings = meta.find((m) => m.id === 'settings');
    if (!settings) return null;
    const st = { settings };
    for (const s of STORES) if (s !== 'meta') st[s] = await all(s);
    return st;
  }

  /** Wipe and write a whole state (first run, restore from backup). */
  function replaceAll(state) {
    const ops = STORES.map((s) => ({ store: s, clear: true }));
    for (const s of STORES) {
      if (s === 'meta') ops.push({ store: 'meta', put: state.settings });
      else for (const rec of state[s]) ops.push({ store: s, put: rec });
    }
    return batch(ops);
  }

  /** Ask the browser not to clear our data when the phone is low on space. */
  async function persist() {
    try {
      if (navigator.storage && navigator.storage.persist) {
        if (await navigator.storage.persisted()) return true;
        return await navigator.storage.persist();
      }
    } catch (e) { /* not supported */ }
    return false;
  }

  root.DB = { load, batch, replaceAll, persist };
})(window);
