// A small FAT16 writer/reader for the virtual hard disk that carries APKs
// from the browser into the Android guest. The guest mounts it read-write,
// runs `pm install`, and writes the result back to RESULT.TXT.

export const APK_DISK_BYTES = 64 * 1024 * 1024;
export const MAX_APK_BYTES = 60 * 1024 * 1024;

const SECTOR_SIZE = 512;
const SECTORS_PER_CLUSTER = 32; // 16 KiB clusters
const RESERVED_SECTORS = 32;
const FAT_COUNT = 2;
const FAT_SECTORS = 32;
const ROOT_ENTRIES = 512;
const ROOT_SECTORS = 32;
const DATA_START_SECTOR = RESERVED_SECTORS + FAT_COUNT * FAT_SECTORS + ROOT_SECTORS;
const TOTAL_SECTORS = APK_DISK_BYTES / SECTOR_SIZE;
const CLUSTER_BYTES = SECTORS_PER_CLUSTER * SECTOR_SIZE;
const CLUSTER_COUNT = Math.floor((TOTAL_SECTORS - DATA_START_SECTOR) / SECTORS_PER_CLUSTER);
const FAT1_OFFSET = RESERVED_SECTORS * SECTOR_SIZE;
const FAT2_OFFSET = (RESERVED_SECTORS + FAT_SECTORS) * SECTOR_SIZE;
const ROOT_OFFSET = (RESERVED_SECTORS + FAT_COUNT * FAT_SECTORS) * SECTOR_SIZE;
const DATA_OFFSET = DATA_START_SECTOR * SECTOR_SIZE;
const FAT_ENTRIES = FAT_SECTORS * SECTOR_SIZE / 2;

const APK_ENTRY = 'APP     APK';
const RESULT_ENTRY = 'RESULT  TXT';
const DOS_DATE_2026 = ((2026 - 1980) << 9) | (1 << 5) | 1;

function ascii(text: string, length: number): string {
  return text.padEnd(length, ' ').slice(0, length);
}

function setAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i += 1) {
    view.setUint8(offset + i, text.charCodeAt(i) & 0x7f);
  }
}

function writeDirEntry(
  view: DataView,
  offset: number,
  name11: string,
  cluster: number,
  size: number,
): void {
  setAscii(view, offset, name11);
  view.setUint8(offset + 11, 0x20); // archive
  view.setUint8(offset + 12, 0); // reserved
  view.setUint8(offset + 13, 0); // creation time, tenths
  view.setUint16(offset + 14, 0, true); // creation time
  view.setUint16(offset + 16, DOS_DATE_2026, true); // creation date
  view.setUint16(offset + 18, DOS_DATE_2026, true); // last access date
  view.setUint16(offset + 20, cluster >>> 16, true); // high cluster
  view.setUint16(offset + 22, 0, true); // write time
  view.setUint16(offset + 24, DOS_DATE_2026, true); // write date
  view.setUint16(offset + 26, cluster & 0xffff, true); // low cluster
  view.setUint32(offset + 28, size, true); // size
}

/**
 * Format `image` as a 64 MiB FAT16 disk with APP.APK and an empty RESULT.TXT.
 * The image buffer must be exactly APK_DISK_BYTES long and is overwritten.
 */
export function formatApkDisk(image: Uint8Array, apk: Uint8Array): void {
  if (image.byteLength !== APK_DISK_BYTES) {
    throw new Error('The APK disk has the wrong size.');
  }
  if (apk.byteLength === 0) throw new Error('The APK file is empty.');
  if (apk.byteLength > MAX_APK_BYTES) {
    throw new Error(`APK files must be 60 MB or smaller. This file is ${(apk.byteLength / (1024 * 1024)).toFixed(1)} MB.`);
  }
  if (CLUSTER_COUNT < 4085) throw new Error('The APK disk is too small for FAT16.');

  image.fill(0);
  const view = new DataView(image.buffer, image.byteOffset, image.byteLength);

  // Boot sector.
  view.setUint8(0, 0xeb);
  view.setUint8(1, 0x3c);
  view.setUint8(2, 0x90);
  setAscii(view, 3, 'MSDOS5.0');
  view.setUint16(11, SECTOR_SIZE, true);
  view.setUint8(13, SECTORS_PER_CLUSTER);
  view.setUint16(14, RESERVED_SECTORS, true);
  view.setUint8(16, FAT_COUNT);
  view.setUint16(17, ROOT_ENTRIES, true);
  view.setUint16(19, 0, true); // 16-bit total sectors is zero; use the 32-bit field
  view.setUint8(21, 0xf8);
  view.setUint16(22, FAT_SECTORS, true);
  view.setUint16(24, 63, true);
  view.setUint16(26, 255, true);
  view.setUint32(28, 0, true); // hidden sectors
  view.setUint32(32, TOTAL_SECTORS, true);
  view.setUint8(36, 0x80);
  view.setUint8(38, 0x29);
  view.setUint32(39, 0x44524f49, true); // volume serial
  setAscii(view, 43, 'DROIDDECK  ');
  setAscii(view, 54, 'FAT16   ');
  view.setUint8(510, 0x55);
  view.setUint8(511, 0xaa);
  // A backup boot sector is expected by some fsck tools.
  image.copyWithin(6 * SECTOR_SIZE, 0, SECTOR_SIZE);

  const clustersForApk = Math.ceil(apk.byteLength / CLUSTER_BYTES);
  if (clustersForApk > CLUSTER_COUNT - 1) {
    throw new Error('The APK does not fit on the virtual APK disk.');
  }

  // FAT copies.
  for (const fatOffset of [FAT1_OFFSET, FAT2_OFFSET]) {
    view.setUint16(fatOffset, 0xfff8, true);
    view.setUint16(fatOffset + 2, 0xffff, true);
    for (let i = 0; i < clustersForApk; i += 1) {
      const next = i === clustersForApk - 1 ? 0xffff : 2 + i + 1;
      view.setUint16(fatOffset + (2 + i) * 2, next, true);
    }
  }

  // Root directory: APP.APK plus an empty RESULT.TXT for the guest's output.
  writeDirEntry(view, ROOT_OFFSET, APK_ENTRY, 2, apk.byteLength);
  writeDirEntry(view, ROOT_OFFSET + 32, RESULT_ENTRY, 0, 0);

  // APK clusters.
  image.set(apk, DATA_OFFSET);
}

/**
 * Read RESULT.TXT from the FAT16 APK disk. Returns null when the file entry is
 * missing, and an empty string when it exists but has not been written yet.
 */
export function readResultFile(image: Uint8Array): string | null {
  if (image.byteLength !== APK_DISK_BYTES) return null;
  const view = new DataView(image.buffer, image.byteOffset, image.byteLength);

  for (let i = 0; i < ROOT_ENTRIES; i += 1) {
    const offset = ROOT_OFFSET + i * 32;
    if (view.getUint8(offset) === 0x00) break;
    if (view.getUint8(offset) === 0xe5) continue;
    let name = '';
    for (let j = 0; j < 11; j += 1) name += String.fromCharCode(view.getUint8(offset + j));
    if (name !== RESULT_ENTRY) continue;

    const size = Math.min(view.getUint32(offset + 28, true), 64 * 1024);
    if (size === 0) return '';
    let cluster = view.getUint16(offset + 26, true) | (view.getUint16(offset + 20, true) << 16);
    const chunks: Uint8Array[] = [];
    let remaining = size;
    let guard = 0;
    while (remaining > 0 && cluster >= 2 && cluster < CLUSTER_COUNT + 2 && guard < CLUSTER_COUNT) {
      const start = DATA_OFFSET + (cluster - 2) * CLUSTER_BYTES;
      const length = Math.min(remaining, CLUSTER_BYTES);
      chunks.push(image.subarray(start, start + length));
      remaining -= length;
      const next = view.getUint16(FAT1_OFFSET + cluster * 2, true);
      if (next >= 0xfff8 || next < 2) break;
      cluster = next;
      guard += 1;
    }
    const total = size - remaining;
    const out = new Uint8Array(total);
    let written = 0;
    for (const chunk of chunks) {
      const length = Math.min(chunk.byteLength, total - written);
      out.set(chunk.subarray(0, length), written);
      written += length;
    }
    return new TextDecoder().decode(out);
  }
  return null;
}
