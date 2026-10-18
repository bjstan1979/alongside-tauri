// store: minimal observable proxy used by state.js.
// Direct field writes remain supported (legacy modules), but every mutation now
// produces one coalesced notification, so new code can subscribe instead of
// polling the whole application state.
export function createStore(initial = {}) {
  const listeners = new Set();
  const pending = new Set();
  let scheduled = false;
  const flush = () => {
    scheduled = false;
    if (!pending.size) return;
    const changed = [...pending];
    pending.clear();
    for (const listener of [...listeners]) {
      try { listener(store.state, changed); }
      catch (error) { queueMicrotask(() => { throw error; }); }
    }
  };
  const enqueue = key => {
    pending.add(key);
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(flush);
  };
  const state = new Proxy(initial, {
    set(target, key, value) {
      if (Object.hasOwn(target, key) && Object.is(target[key], value)) return true;
      target[key] = value;
      enqueue(key);
      return true;
    },
    deleteProperty(target, key) {
      if (!Object.hasOwn(target, key)) return true;
      delete target[key];
      enqueue(key);
      return true;
    },
  });
  const store = {
    state,
    subscribe(listener, { keys = null, immediate = false } = {}) {
      if (typeof listener !== 'function') throw new TypeError('subscribe 需要函数');
      const wanted = keys ? new Set(Array.isArray(keys) ? keys : [keys]) : null;
      const wrapped = (next, changed) => {
        const hits = wanted ? changed.filter(key => wanted.has(key)) : changed;
        if (wanted && !hits.length) return;
        listener(next, hits);
      };
      listeners.add(wrapped);
      if (immediate) listener(state, []);
      return () => listeners.delete(wrapped);
    },
    update(patch) {
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new TypeError('update 需要对象');
      for (const [key, value] of Object.entries(patch)) state[key] = value;
      return state;
    },
    snapshot() { return { ...state }; },
    listenerCount() { return listeners.size; },
  };
  return store;
}
