import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const types = {
  'index.html': 'text/html; charset=utf-8',
  'assets/mark.svg': 'image/svg+xml',
  'assets/auld-lang-syne-credits.txt': 'text/plain; charset=utf-8',
};
const archivalAssets = {
  'assets/auld-lang-syne.mp3': 'audio/mpeg',
  'assets/auld-lang-syne-score.jpg': 'image/jpeg',
};
function etag(body) {
  return `"${createHash('sha256').update(body).digest('hex')}"`;
}

const [application, stylesheets] = await Promise.all([
  build({
    entryPoints: [fileURLToPath(new URL('./dist/app.js', import.meta.url))],
    bundle: true,
    platform: 'browser',
    format: 'esm',
    target: 'es2022',
    minify: true,
    write: false,
  }),
  Promise.all(['style.css', 'views.css', 'player.css'].map(path =>
    readFile(new URL(`./dist/${path}`, import.meta.url), 'utf8')
  )),
]);
const files = await Promise.all(Object.entries({ ...types, ...archivalAssets }).map(async ([path, type]) => {
  const binary = Object.hasOwn(archivalAssets, path);
  const body = await readFile(new URL(`./dist/${path}`, import.meta.url), binary ? 'base64' : 'utf8');
  return [`/${path}`, [type, body, binary]];
}));
const script = application.outputFiles[0].text;
const stylesheet = stylesheets.join('\n');
const assets = Object.fromEntries(files);
assets['/app.js'] = ['text/javascript; charset=utf-8', script, false, etag(script)];
assets['/style.css'] = ['text/css; charset=utf-8', stylesheet, false, etag(stylesheet)];
assets['/'] = assets['/index.html'];
const authFiles = {
  '/account/signin': ['signin.html', 'text/html; charset=utf-8'],
  '/account/signin.css': ['signin.css', 'text/css; charset=utf-8'],
  '/account/signin.js': ['signin.js', 'text/javascript; charset=utf-8'],
  '/account/signout': ['signout.html', 'text/html; charset=utf-8'],
};
await Promise.all(Object.entries(authFiles).map(async ([path, [file, type]]) => {
  assets[path] = [type, await readFile(new URL(`./auth/${file}`, import.meta.url), 'utf8'), false];
}));
const destination = new URL('./dist/server/', import.meta.url);
await mkdir(destination, { recursive: true });
const bundled = await build({
  stdin: {
    sourcefile: 'aftertone-entry.mjs',
    resolveDir: fileURLToPath(new URL('./', import.meta.url)),
    contents: `import { makeSite } from './worker.mjs'; import { catalogApi } from './catalog-api.mjs';
      export default makeSite(${JSON.stringify(assets)}, catalogApi);`,
  },
  bundle: true,
  platform: 'browser',
  format: 'esm',
  target: 'es2022',
  minify: true,
  write: false,
});
await writeFile(new URL('index.js', destination), bundled.outputFiles[0].contents);
console.log('Built Aftertone with bundled app assets and verified sign-in routes.');
