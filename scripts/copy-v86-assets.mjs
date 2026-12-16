// Copies the v86 runtime from node_modules into public/v86 before dev/build.
// The BIOS files are downloaded from the v86 project's public CDN when missing.
import fs from 'node:fs';
import path from 'node:path';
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
const BIOS_BASE = 'https://cdn.jsdelivr.net/gh/copy/v86@master/bios';
for (const file of ['seabios.bin', 'vgabios.bin']) {
  const target = path.join(to, file);
  if (!fs.existsSync(target)) {
    const response = await fetch(`${BIOS_BASE}/${file}`);
    if (!response.ok) {
      console.error(`Could not download ${file}: HTTP ${response.status}`);
      process.exit(1);
    }
    fs.writeFileSync(target, Buffer.from(await response.arrayBuffer()));
  }
}
console.log('v86 runtime assets are ready in public/v86.');
