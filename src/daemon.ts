import { createServer } from 'node:net';
import { mkdir, chmod, readFile, writeFile, unlink, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { stateDirectory, validateConfig } from './config.js';
import { RuntimeEngine } from './runtime.js';

const directory = stateDirectory();
const socketPath = join(directory, 'engine.sock');
const lock = join(directory, 'engine.lock');
await mkdir(directory, { recursive: true, mode: 0o700 });
await chmod(directory, 0o700);
let acquired = false;
for (let attempt = 0; attempt < 2 && !acquired; attempt++) {
  try { await mkdir(lock, { mode: 0o700 }); acquired = true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    let pid: number;
    try { pid = Number(await readFile(join(lock, 'pid'), 'utf8')); } catch { process.exit(0); }
    try { process.kill(pid, 0); process.exit(0); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') process.exit(0); }
    await unlink(join(lock, 'pid')).catch(() => {});
    await rmdir(lock).catch(() => {});
  }
}
if (!acquired) process.exit(0);
await writeFile(join(lock, 'pid'), String(process.pid), { mode: 0o600 });
await unlink(socketPath).catch(() => {});
const engine = new RuntimeEngine(directory);
let lastRequest = Date.now();
let closing = false;
let tickPending = false;
const server = createServer(socket => {
  let data = '';
  socket.setTimeout(60000, () => socket.destroy());
  socket.on('error', () => {});
  socket.on('data', chunk => {
    data += chunk.toString();
    if (data.length > 32 * 1024 * 1024) { socket.destroy(); return; }
    if (!data.includes('\n')) return;
    socket.pause();
    lastRequest = Date.now();
    void (async () => {
      const { method, args = {} } = JSON.parse(data.slice(0, data.indexOf('\n')));
      let value: unknown;
      switch (method) {
        case 'ping': value = { version: 'embedded/0.2', pid: process.pid, tasks: engine.records.size }; break;
        case 'torrents': value = engine.torrents(); break;
        case 'files': value = engine.files(args.hash); break;
        case 'error': value = engine.error(args.hash); break;
        case 'stage': value = await engine.stage(args.input, args.directory, validateConfig(args.config)); break;
        case 'select': await engine.select(args.hash, args.selected, validateConfig(args.config)); break;
        case 'pause': await engine.pause(args.hash); break;
        case 'resume': await engine.resume(args.hash); break;
        case 'remove': await engine.remove(args.hash); break;
        case 'limits': await engine.limits(args.hash, args.download, args.upload, args.ratio); break;
        case 'peer': await engine.addPeer(args.hash, args.peer); break;
        case 'stop': socket.end(JSON.stringify({ ok: true }) + '\n'); setImmediate(() => void shutdown()); return;
        default: throw new Error('Unknown engine command.');
      }
      socket.end(JSON.stringify({ ok: true, value }) + '\n');
    })().catch(error => socket.end(JSON.stringify({ ok: false, error: (error as Error).message }) + '\n'));
  });
});
async function shutdown() {
  if (closing) return;
  closing = true;
  clearInterval(timer);
  server.close();
  try { await engine.close(); }
  finally {
    await unlink(socketPath).catch(() => {});
    await unlink(join(lock, 'pid')).catch(() => {});
    await rmdir(lock).catch(() => {});
    process.exit(0);
  }
}
const timer = setInterval(() => {
  if (tickPending || closing) return;
  tickPending = true;
  engine.tick().catch(error => console.error(error)).finally(() => { tickPending = false; });
  if (!engine.active() && Date.now() - lastRequest > 60000) void shutdown();
}, 1000);
try {
  await engine.initialize();
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(socketPath, resolve); });
  await chmod(socketPath, 0o600);
} catch (error) {
  console.error(error);
  await unlink(join(lock, 'pid')).catch(() => {});
  await rmdir(lock).catch(() => {});
  process.exit(1);
}
process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());
