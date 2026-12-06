// Upload the bundled WordNet dictionary sections into your R2 bucket.
//   node scripts/install-dictionary.mjs --local    (for `wrangler dev`)
//   node scripts/install-dictionary.mjs --remote   (for your deployed Worker)
// The bucket name is read from wrangler.jsonc. Requires `wrangler login` for --remote.
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const mode = process.argv[2];
if (!['--local', '--remote'].includes(mode)) throw new Error('Usage: node scripts/install-dictionary.mjs --local | --remote');
const config = JSON.parse((await readFile(new URL('../wrangler.jsonc', import.meta.url), 'utf8')).replace(/^\s*\/\/.*$/gm, ''));
const bucket = config.r2_buckets?.find(b => b.binding === 'BUCKET')?.bucket_name;
if (!bucket) throw new Error('wrangler.jsonc needs an R2 bucket bound as BUCKET.');
const manifest = JSON.parse(await readFile(new URL('../src/dictionary-manifest.json', import.meta.url), 'utf8'));
const keys = Object.keys(manifest.shards);
let done = 0;
for (const key of keys) {
  const file = new URL(`../assets/dictionary/${manifest.version}/${key}.json`, import.meta.url);
  const sha = createHash('sha256').update(await readFile(file)).digest('hex');
  if (sha !== manifest.shards[key].sha256) throw new Error(`Dictionary section ${key} does not match its checksum.`);
  const result = spawnSync('npx', ['wrangler@4', 'r2', 'object', 'put', `${bucket}/dictionary/${manifest.version}/${key}.json`,
    '--file', fileURLToPath(file), '--content-type', 'application/json', mode], { stdio: ['ignore', 'ignore', 'inherit'] });
  if (result.status !== 0) throw new Error(`Uploading dictionary section ${key} failed.`);
  if (++done % 16 === 0) console.log(`${done}/${keys.length} dictionary sections uploaded.`);
}
console.log(`Installed ${manifest.entries.toLocaleString('en-US')} dictionary entries into ${bucket} (${mode.slice(2)}).`);
