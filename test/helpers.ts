import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import bencode from 'bencode';

export async function server(handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>) {
  const instance = createServer((req, res) => { Promise.resolve(handler(req, res)).catch(e => { res.statusCode = 500; res.end(String(e)); }); });
  instance.listen(0, '127.0.0.1');
  await once(instance, 'listening');
  return { url: `http://127.0.0.1:${(instance.address() as { port: number }).port}`, close: async () => { instance.closeAllConnections(); await new Promise<void>((resolve, reject) => instance.close(e => e ? reject(e) : resolve())); } };
}
export async function body(req: IncomingMessage): Promise<string> { const chunks = []; for await (const chunk of req) chunks.push(chunk); return Buffer.concat(chunks).toString(); }
export function torrentFixture(webseed?: string, payload = Buffer.from('freely distributed video fixture')) {
  const pieceLength = 16384;
  const combined = Buffer.concat([payload, Buffer.from('unwanted extra file')]);
  const pieces = [];
  for (let i = 0; i < combined.length; i += pieceLength) pieces.push(createHash('sha1').update(combined.subarray(i, i + pieceLength)).digest());
  const info = { name: 'Open video', 'piece length': pieceLength, pieces: Buffer.concat(pieces), files: [{ length: payload.length, path: ['trailer.ogv'] }, { length: 19, path: ['extra.txt'] }] };
  return { data: Buffer.from(bencode.encode({ info, ...(webseed ? { 'url-list': [webseed] } : {}) })), hash: createHash('sha1').update(bencode.encode(info)).digest('hex'), payload };
}
export const tick = (ms = 50) => new Promise(resolve => setTimeout(resolve, ms));
export async function until(check: () => boolean | Promise<boolean>, timeout = 4000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await check()) return; await tick(25); }
  throw new Error('Condition was not met before timeout.');
}
