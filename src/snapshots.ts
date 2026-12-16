import { supabase, supabaseKey, supabaseUrl } from './supabase';

export const BUCKET = 'webdroid-snapshots';
export const TABLE = 'webdroid_snapshots';
export const CHUNK_BYTES = 40 * 1024 * 1024;
export const QUOTA_BYTES = 900 * 1024 * 1024;
export const MAX_STATES = 20;

export interface SnapshotMeta {
  format: number;
  core: string;
  guest: string;
  memoryMb: number;
  vgaMb: number;
  iso: string;
  isoSize: number;
  encoding: string;
}

export interface SnapshotRow {
  id: string;
  user_id: string;
  name: string;
  size_bytes: number;
  chunk_count: number;
  is_latest: boolean;
  meta: Partial<SnapshotMeta>;
  created_at: string;
}

export function isCompatible(meta: Partial<SnapshotMeta> | undefined | null): boolean {
  return Boolean(
    meta &&
      meta.format === 1 &&
      meta.core === 'v86-0.5.494' &&
      meta.guest === 'android-x86-4.4-r1' &&
      meta.memoryMb === 512 &&
      meta.vgaMb === 64 &&
      meta.encoding === 'raw',
  );
}

function chunkPath(userId: string, snapshotId: string, index: number): string {
  return `${userId}/${snapshotId}/part-${String(index).padStart(4, '0')}.bin`;
}

export async function listCloudStates(): Promise<SnapshotRow[]> {
  const { data, error } = await supabase
    .from(TABLE)
    .select('id, user_id, name, size_bytes, chunk_count, is_latest, meta, created_at')
    .order('created_at', { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as SnapshotRow[];
}

export async function uploadSnapshot(
  userId: string,
  id: string,
  name: string,
  gzBlob: Blob,
  meta: SnapshotMeta,
  onProgress?: (message: string) => void,
): Promise<void> {
  const { data: existing, error: listError } = await supabase
    .from(TABLE)
    .select('size_bytes')
    .eq('user_id', userId);
  if (listError) throw new Error(`Could not check account storage: ${listError.message}`);
  const rows = (existing ?? []) as { size_bytes: number }[];
  const used = rows.reduce((sum, row) => sum + Number(row.size_bytes), 0);
  if (rows.length >= MAX_STATES) {
    throw new Error(`Your account already has ${MAX_STATES} save states. Delete one before saving another.`);
  }
  if (used + gzBlob.size > QUOTA_BYTES) {
    throw new Error(
      `This snapshot needs ${formatBytes(gzBlob.size)}, but only ${formatBytes(Math.max(0, QUOTA_BYTES - used))} of account space is free. Delete an older state first.`,
    );
  }

  const chunkCount = Math.max(1, Math.ceil(gzBlob.size / CHUNK_BYTES));
  const uploaded: string[] = [];
  try {
    for (let i = 0; i < chunkCount; i += 1) {
      onProgress?.(`Uploading part ${i + 1} of ${chunkCount}...`);
      const path = chunkPath(userId, id, i);
      const part = gzBlob.slice(i * CHUNK_BYTES, Math.min(gzBlob.size, (i + 1) * CHUNK_BYTES));
      const { error } = await supabase.storage.from(BUCKET).upload(path, part, {
        contentType: 'application/octet-stream',
        upsert: false,
      });
      if (error) throw new Error(`Part ${i + 1} failed to upload: ${error.message}`);
      uploaded.push(path);
    }

    onProgress?.('Finishing the save...');
    const { error: insertError } = await supabase.from(TABLE).insert({
      id,
      user_id: userId,
      name,
      size_bytes: gzBlob.size,
      chunk_count: chunkCount,
      is_latest: true,
      meta,
    });
    if (insertError) throw new Error(`Could not record the save state: ${insertError.message}`);

    const { error: latestError } = await supabase
      .from(TABLE)
      .update({ is_latest: false })
      .eq('user_id', userId)
      .neq('id', id);
    if (latestError) {
      // The new state is already complete and marked latest. A failed tidy-up is not fatal.
      console.warn('Could not clear older latest flags:', latestError.message);
    }
  } catch (error) {
    if (uploaded.length > 0) {
      await supabase.storage.from(BUCKET).remove(uploaded).catch(() => undefined);
    }
    throw error;
  }
}

export async function downloadSnapshotBlob(
  row: SnapshotRow,
  onProgress?: (message: string) => void,
): Promise<Blob> {
  if (!isCompatible(row.meta)) {
    throw new Error('This state was made with a different emulator or Android image version.');
  }
  const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
  const token = sessionData.session?.access_token;
  if (sessionError || !token) {
    throw new Error(`Your session is not available: ${sessionError?.message ?? 'sign in again'}`);
  }

  const parts: Blob[] = [];
  for (let i = 0; i < row.chunk_count; i += 1) {
    onProgress?.(`Downloading part ${i + 1} of ${row.chunk_count}...`);
    const path = chunkPath(row.user_id, row.id, i);
    // Use a direct Storage request. The SDK's BlobDownloadBuilder aborted the
    // 40 MiB response in Chrome with net::ERR_FAILED after a 200 response.
    const response = await fetch(
      `${supabaseUrl}/storage/v1/object/authenticated/${BUCKET}/${encodeURI(path)}`,
      {
        headers: {
          apikey: supabaseKey,
          Authorization: `Bearer ${token}`,
        },
      },
    );
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 200);
      throw new Error(`Part ${i + 1} failed to download (${response.status}): ${detail}`);
    }
    const buffer = await response.arrayBuffer();
    parts.push(new Blob([buffer], { type: 'application/octet-stream' }));
  }
  return new Blob(parts, { type: 'application/octet-stream' });
}

export async function deleteCloudState(row: SnapshotRow): Promise<void> {
  const paths: string[] = [];
  for (let i = 0; i < row.chunk_count; i += 1) {
    paths.push(chunkPath(row.user_id, row.id, i));
  }
  const { error: storageError } = await supabase.storage.from(BUCKET).remove(paths);
  if (storageError) throw new Error(`Could not remove snapshot files: ${storageError.message}`);
  const { error } = await supabase.from(TABLE).delete().eq('id', row.id);
  if (error) throw new Error(`Could not remove the save state: ${error.message}`);
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const power = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / 1024 ** power;
  return `${value >= 10 || power === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[power]}`;
}
