import type { SnapshotMeta } from './snapshots';

export interface LocalState {
  id: string;
  name: string;
  createdAt: string;
  size: number;
  meta: SnapshotMeta;
  blob: Blob;
}

const DB_NAME = 'webdroid';
const STORE = 'states';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Could not open browser storage.'));
  });
}

async function withStore<T>(
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = operation(tx.objectStore(STORE));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('Browser storage failed.'));
      tx.onabort = () => reject(tx.error ?? new Error('Browser storage was aborted.'));
    });
  } finally {
    db.close();
  }
}

export async function putLocalState(state: LocalState): Promise<void> {
  await withStore('readwrite', (store) => store.put(state));
}

export async function getLocalState(id: string): Promise<LocalState | undefined> {
  return await withStore('readonly', (store) => store.get(id) as IDBRequest<LocalState | undefined>);
}

export async function getAllLocalStates(): Promise<LocalState[]> {
  const all = await withStore('readonly', (store) => store.getAll() as IDBRequest<LocalState[]>);
  return all.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function deleteLocalState(id: string): Promise<void> {
  await withStore('readwrite', (store) => store.delete(id));
}
