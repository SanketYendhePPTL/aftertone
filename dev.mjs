import { createServer } from 'node:http';
import { mkdir } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { localDatabase } from './auth/local-db.mjs';
import site from './dist/server/index.js';

const port = Number(process.env.AFTERTONE_PORT ?? 4390);
const origin = `http://localhost:${port}`;
const storage = new URL('./.sites-runtime/', import.meta.url);
await mkdir(storage, { recursive: true });
const DB = await localDatabase(fileURLToPath(new URL('aftertone.sqlite', storage)));
const env = { ...process.env, AFTERTONE_ORIGIN: origin, DB };

createServer(async (incoming, outgoing) => {
  try {
    const options = { method: incoming.method, headers: incoming.headers };
    if (incoming.method !== 'GET' && incoming.method !== 'HEAD') {
      options.body = Readable.toWeb(incoming);
      options.duplex = 'half';
    }
    const url = new URL(incoming.url, origin);
    const response = await site.fetch(new Request(url, options), env);
    const headers = Object.fromEntries(response.headers);
    const cookies = response.headers.getSetCookie();
    if (cookies.length) headers['set-cookie'] = cookies;
    outgoing.writeHead(response.status, headers);
    if (response.body) Readable.fromWeb(response.body).pipe(outgoing);
    else outgoing.end();
  } catch (error) {
    console.error(error?.name ?? 'Error');
    outgoing.writeHead(500).end();
  }
}).listen(port, '127.0.0.1', () => console.log(`Local: ${origin}`));
