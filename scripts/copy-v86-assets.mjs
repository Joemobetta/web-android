// Copies the v86 runtime from node_modules into public/v86 before dev/build.
// The BIOS files are committed as .gz and unpacked here.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const from = path.join(root, 'node_modules', 'v86', 'build');
const to = path.join(root, 'public', 'v86');
fs.mkdirSync(to, { recursive: true });

for (const file of ['libv86.js', 'v86.wasm', 'v86-fallback.wasm']) {
  const src = path.join(from, file);
  if (!fs.existsSync(src)) {
    console.error(`Missing ${src}. Run npm install first.`);
    process.exit(1);
  }
  fs.copyFileSync(src, path.join(to, file));
}
for (const file of ['seabios.bin', 'vgabios.bin']) {
  const target = path.join(to, file);
  const packed = `${target}.gz`;
  if (!fs.existsSync(target) && fs.existsSync(packed)) {
    fs.writeFileSync(target, zlib.gunzipSync(fs.readFileSync(packed)));
  }
  if (!fs.existsSync(target)) {
    console.error(`Missing public/v86/${file} or ${file}.gz.`);
    process.exit(1);
  }
}
console.log('v86 runtime assets are ready in public/v86.');
