export function createWriteQueue(send, onState = () => {}) {
  const entries = new Map();

  function publish(id, entry, status, error = null) {
    entry.status = status;
    entry.error = error;
    onState(id, { status, error });
  }

  function run(id, entry) {
    if (entry.running) return entry.running;
    entry.running = (async () => {
      while (entry.sentVersion < entry.version) {
        const version = entry.version;
        const value = entry.value;
        try {
          await send(id, value);
        } catch (error) {
          if (version !== entry.version) continue;
          publish(id, entry, 'error', error);
          return;
        }
        entry.sentVersion = version;
        if (version === entry.version) publish(id, entry, 'saved');
      }
    })().finally(() => {
      entry.running = null;
      if (entry.sentVersion < entry.version && entry.status !== 'error') run(id, entry);
    });
    return entry.running;
  }

  return {
    enqueue(id, value) {
      let entry = entries.get(id);
      if (!entry) {
        entry = { version: 0, sentVersion: 0, value: null, status: 'saved', error: null, running: null };
        entries.set(id, entry);
      }
      entry.version++;
      entry.value = value;
      publish(id, entry, 'saving');
      return run(id, entry);
    },
    retry(id) {
      const entry = entries.get(id);
      if (!entry || entry.status !== 'error') return Promise.resolve();
      publish(id, entry, 'saving');
      return run(id, entry);
    },
    retryAll() {
      return Promise.all([...entries].filter(([, entry]) => entry.status === 'error').map(([id]) => this.retry(id)));
    },
    states() {
      return [...entries].map(([id, entry]) => ({ id, status: entry.status, error: entry.error }));
    },
  };
}
