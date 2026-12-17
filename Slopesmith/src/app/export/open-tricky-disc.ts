/** The browser reads the disc lazily. Only store a read-only picker's handle
 * after the runtime verifies the game. Never copy a multi-GB ISO into IDB. */
export type DiscHandle = FileSystemFileHandle & {
  requestPermission?: (descriptor: { mode: 'read' }) => Promise<PermissionState>;
};

interface DiscWindow {
  showOpenFilePicker?: (options: {
    id: string;
    types: { description: string; accept: Record<string, string[]> }[];
  }) => Promise<DiscHandle[]>;
}

export function pickXboxDisc() {
  return (window as DiscWindow).showOpenFilePicker?.({
    id: 'opentricky-xbox',
    types: [{ description: 'SSX Tricky (USA) Xbox disc', accept: { 'application/octet-stream': ['.iso', '.xiso'] } }],
  });
}

export async function accessDisc(handle: Pick<DiscHandle, 'getFile' | 'requestPermission'>): Promise<File> {
  // Called directly from Start race. Browsers may require a fresh user gesture.
  try {
    const access = await handle.requestPermission?.({ mode: 'read' });
    if (access && access !== 'granted') throw new Error();
  } catch {
    throw new Error('Allow read access to the saved Xbox disc or choose another ISO.');
  }
  try {
    return await handle.getFile();
  } catch {
    throw new Error('The saved Xbox disc is unavailable. Choose its ISO again to update the file location.');
  }
}

type Operation = 'load' | 'forget' | DiscHandle;
const store = 'handles';
const key = 'tricky-usa';

async function run(operation: Operation): Promise<DiscHandle | undefined> {
  if (typeof indexedDB === 'undefined') return;
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('slopesmith-opentricky-disc', 1);
    req.onupgradeneeded = () => req.result.createObjectStore(store);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  try {
    return await new Promise<DiscHandle | undefined>((resolve, reject) => {
      const tx = db.transaction(store, operation === 'load' ? 'readonly' : 'readwrite');
      const handles = tx.objectStore(store);
      const get = operation === 'load' ? handles.get(key) : undefined;
      if (operation === 'forget') handles.delete(key);
      else if (operation !== 'load') handles.put(operation, key);
      tx.oncomplete = () => {
        const handle = get?.result;
        resolve(handle?.kind === 'file' && typeof handle.getFile === 'function' ? handle : undefined);
      };
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

// Keep a late store from racing Forget or an immediate subsequent open.
let last: Promise<unknown> = Promise.resolve();
export function savedXboxDisc(operation: Operation) {
  const next = last.then(() => run(operation));
  last = next.catch(() => undefined);
  return next;
}
