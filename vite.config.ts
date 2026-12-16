import fs from 'node:fs';
import { defineConfig, type Plugin } from 'vite';

const ISO_SIZE = 359661568;
const ISO_LOCAL_PATH = process.env.ISO_LOCAL_PATH || '/tmp/android/android.iso';
const ISO_UPSTREAM =
  process.env.ISO_UPSTREAM ||
  'https://archive.org/download/android-x86-4.4-r1/android-x86-4.4-r1.iso';

/** Serves the Android-x86 ISO with byte ranges for v86 in local development. */
function androidIsoPlugin(): Plugin {
  return {
    name: 'web-android-iso',
    configureServer(server) {
      server.middlewares.use('/android-x86.iso', async (req, res) => {
        const local = ISO_LOCAL_PATH;
        if (fs.existsSync(local)) {
          const stat = fs.statSync(local);
          const headers: Record<string, string | number> = {
            'Content-Type': 'application/octet-stream',
            'Accept-Ranges': 'bytes',
            'Cache-Control': 'no-store',
          };
          const range = req.headers.range;
          const match = range ? /^bytes=(\d+)-(\d*)$/.exec(range) : null;
          res.setHeader('Accept-Ranges', 'bytes');
          res.setHeader('Content-Type', 'application/octet-stream');
          res.setHeader('Cache-Control', 'no-store');
          if (range && !match) {
            res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
            res.end();
            return;
          }
          if (match) {
            const start = Number(match[1]);
            const end = match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
            if (start > end || start >= stat.size) {
              res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
              res.end();
              return;
            }
            res.writeHead(206, {
              'Content-Range': `bytes ${start}-${end}/${stat.size}`,
              'Content-Length': end - start + 1,
            });
            if (req.method === 'HEAD') return void res.end();
            fs.createReadStream(local, { start, end }).pipe(res);
            return;
          }
          res.writeHead(200, { 'Content-Length': stat.size });
          if (req.method === 'HEAD') return void res.end();
          fs.createReadStream(local).pipe(res);
          return;
        }

        // No local ISO: stream from the upstream mirror and pass Range through.
        try {
          const headers: Record<string, string> = {};
          if (req.headers.range) headers.Range = req.headers.range;
          const upstream = await fetch(ISO_UPSTREAM, { headers, redirect: 'follow' });
          res.statusCode = upstream.status;
          for (const name of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
            const value = upstream.headers.get(name);
            if (value) res.setHeader(name, value);
          }
          res.setHeader('Cache-Control', 'no-store');
          if (req.method === 'HEAD' || !upstream.body) return void res.end();
          const reader = upstream.body.getReader();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            res.write(Buffer.from(value));
          }
          res.end();
        } catch (error) {
          res.statusCode = 502;
          res.end(`ISO proxy failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [androidIsoPlugin()],
  server: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts: process.env.ALLOWED_HOST ? [process.env.ALLOWED_HOST] : [],
  },
  build: {
    target: 'es2022',
  },
});
