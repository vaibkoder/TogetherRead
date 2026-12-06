import { build } from 'esbuild';
import { mkdir, readFile, writeFile, cp, rm } from 'node:fs/promises';
await mkdir('work-assets', { recursive: true });
await mkdir('dist/server', { recursive: true });
await build({ entryPoints: ['src/App.jsx'], outfile: 'work-assets/app.js', bundle: true, minify: true, format: 'esm', target: ['es2022'], define: { 'process.env.NODE_ENV': '"production"' } });
await cp('src/styles.css', 'work-assets/app.css');
await cp('src/index.html', 'work-assets/index.html');
await build({ entryPoints: ['src/server.js'], outfile: 'dist/server/index.js', bundle: true, format: 'esm', target: 'es2022', platform: 'browser', loader: { '.html': 'text', '.css': 'text', '.txt': 'text' }, plugins: [{ name: 'inline-client', setup(b) { b.onLoad({ filter: /work-assets\/app\.js$/ }, async a => ({ contents: await readFile(a.path, 'utf8'), loader: 'text' })); } }] });
console.log('Built browser app and Cloudflare Worker.');
