import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';

const execute = promisify(execFile);
const jobs = new Map();

// Only complete, approved pairs for built-in exercises are publicly addressable.
export function openExerciseMedia(dataDir, catalog) {
  const dir = path.join(dataDir, 'exercise-media');
  const files = new Map();
  const index = {};
  const ids = new Set(catalog.map(row => row.id));
  const names = new Set(fs.existsSync(dir)
    ? fs.readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isFile()).map(entry => entry.name)
    : []);
  for (const name of names) {
    const match = /^(ready-ex-\d+)\.([a-f0-9]{16})\.mp4$/.exec(name);
    if (!match || !ids.has(match[1])) continue;
    const stem = name.slice(0, -4);
    if (!names.has(stem + '.webp')) continue;
    const prefix = '/exercise-media/' + stem;
    if (index[match[1]]) throw Error('重复的已审核视频 ' + match[1]);
    index[match[1]] = prefix;
    for (const ext of ['.mp4', '.webp']) {
      files.set(prefix + ext, path.join(dir, stem + ext));
    }
  }
  return { index, files };
}

export async function serveExerciseMedia(media, pathname, req, res) {
  if (pathname === '/exercise-media/index.json') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'private, max-age=60' });
    res.end(JSON.stringify(media.index));
    return;
  }
  const file = media.files.get(pathname);
  if (!file) {
    res.writeHead(404);
    res.end();
    return;
  }
  const { size } = await fs.promises.stat(file);
  const range = req.headers.range;
  let start = 0;
  let end = size - 1;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (match) {
      start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
      if (match[1] && match[2]) end = Math.min(end, Number(match[2]));
    }
    if (!match || start > end) {
      res.writeHead(416, { 'Content-Range': 'bytes */' + size });
      res.end();
      return;
    }
    res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
  }
  res.writeHead(range ? 206 : 200, {
    'Content-Type': file.endsWith('.mp4') ? 'video/mp4' : 'image/webp',
    'Cache-Control': 'public, max-age=31536000, immutable',
    'Accept-Ranges': 'bytes',
    'Content-Length': end - start + 1,
  });
  if (req.method === 'HEAD') res.end();
  else await pipeline(fs.createReadStream(file, { start, end }), res);
}
const packaged = 'D:/software/jianying/JianyingPro/11.2.0.14339/ffmpeg.exe';

function resolveFfmpegPath() {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  if (fs.existsSync(packaged)) return packaged;
  return 'ffmpeg';
}

async function makeGif(row, base, file) {
  const url = new URL(row.video);
  if (url.origin !== 'https://app.readynex.cc' || !url.pathname.startsWith('/exercises/')) {
    throw Error('无视频源');
  }
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(60000) });
  if (!response.ok || !response.headers.get('content-type')?.startsWith('video/')) {
    throw Error('视频源暂时不可用');
  }
  const temp = await fs.promises.mkdtemp(path.join(base, 'tmp-'));
  try {
    const input = path.join(temp, 'input.mp4');
    const output = path.join(temp, 'preview.gif');
    let bytes = 0;
    const limit = new Transform({
      transform(chunk, _encoding, next) {
        bytes += chunk.length;
        next(bytes > 80 * 1024 * 1024 ? Error('素材过大') : null, chunk);
      },
    });
    await pipeline(response.body, limit, fs.createWriteStream(input));
    const tool = resolveFfmpegPath();
    await execute(
      tool,
      ['-nostdin', '-loglevel', 'error', '-threads', '2', '-i', input, '-t', '5', '-vf', 'fps=8,scale=320:-2', '-loop', '0', output],
      { timeout: 45000, windowsHide: true }
    );
    await fs.promises.rename(output, file);
  } finally {
    await fs.promises.rm(temp, { recursive: true, force: true });
  }
}

export async function serveGif(row, dir, res) {
  if (!row?.video) {
    res.writeHead(404);
    res.end();
    return;
  }
  const base = path.join(dir, 'exercise-previews');
  await fs.promises.mkdir(base, { recursive: true });
  const file = path.join(base, row.id + '.gif');
  if (!fs.existsSync(file)) {
    if (!jobs.has(row.id)) {
      if (jobs.size >= 3) {
        res.writeHead(503, { 'Retry-After': '5' });
        res.end();
        return;
      }
      jobs.set(
        row.id,
        makeGif(row, base, file).finally(() => jobs.delete(row.id))
      );
    }
    try {
      await jobs.get(row.id);
    } catch {
      res.writeHead(502);
      res.end();
      return;
    }
  }
  res.writeHead(200, { 'Content-Type': 'image/gif', 'Cache-Control': 'public, max-age=86400' });
  await pipeline(fs.createReadStream(file), res);
}
