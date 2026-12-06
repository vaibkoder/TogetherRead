"""Convert the checksum-pinned WordNet archive to small, licensed lookup shards.

Usage: python scripts/prepare-dictionary.py /path/to/wordnet.zip
Source: https://raw.githubusercontent.com/nltk/nltk_data/gh-pages/packages/corpora/wordnet.zip
"""
import hashlib
import json
import re
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SOURCE_SHA256 = 'cbda5ea6eef7f36a97a43d4a75f85e07fccbb4f23657d27b4ccbc93e2646ab59'
VERSION = 'wordnet-3.0-v1'
raw = Path(sys.argv[1]).read_bytes()
assert hashlib.sha256(raw).hexdigest() == SOURCE_SHA256, 'Unexpected WordNet archive; verify the source before updating its checksum.'
archive = zipfile.ZipFile(sys.argv[1])
license_text = archive.read('wordnet/LICENSE').decode().strip()
senses = {}
entries = {}
labels = {'noun': 'noun', 'verb': 'verb', 'adj': 'adjective', 'adv': 'adverb'}

for kind, label in labels.items():
    for line in archive.read('wordnet/data.' + kind).decode().splitlines():
        if not line or not line[0].isdigit():
            continue
        fields, gloss = line.split('|', 1)
        tokens = fields.split()
        definition = gloss.split('; "', 1)[0].strip()
        examples = re.findall(r'"([^\"]+)"', gloss)
        senses[kind + ':' + tokens[0]] = [label, definition, examples[0] if examples else '']
    for line in archive.read('wordnet/index.' + kind).decode().splitlines():
        if not line or line.startswith(' '):
            continue
        tokens = line.split()
        word, count = tokens[0].replace('_', ' ').lower(), int(tokens[2])
        offsets = tokens[-count:]
        entries.setdefault(word, {'lemma': word, 'senses': []})['senses'].extend(kind + ':' + off for off in offsets)

# Include irregular forms such as "went", "children", and "better" directly.
for kind in labels:
    for line in archive.read('wordnet/' + kind + '.exc').decode().splitlines():
        forms = line.lower().replace('_', ' ').split()
        if not forms or forms[0] in entries:
            continue
        matches = [form for form in forms[1:] if form in entries]
        refs = list(dict.fromkeys(ref for form in matches for ref in entries[form]['senses'] if ref.startswith(kind + ':')))
        if refs:
            entries[forms[0]] = {'lemma': matches[0], 'senses': refs}

def shard_id(word):
    value = 2166136261
    for char in word:
        value = ((value ^ ord(char)) * 16777619) & 0xffffffff
    return f'{value % 64:02x}'

shards = {f'{i:02x}': {'license': license_text, 'entries': {}, 'senses': {}} for i in range(64)}
for word, entry in sorted(entries.items()):
    shard = shards[shard_id(word)]
    shard['entries'][word] = entry
    for ref in entry['senses']:
        shard['senses'][ref] = senses[ref]

out = ROOT / 'assets' / 'dictionary' / VERSION
out.mkdir(parents=True, exist_ok=True)
manifest = {'version': VERSION, 'source': 'WordNet 3.0', 'sourceUrl': 'https://wordnet.princeton.edu/', 'sourceSha256': SOURCE_SHA256, 'entries': len(entries), 'synsets': len(senses), 'shards': {}}
for key, shard in shards.items():
    data = json.dumps(shard, ensure_ascii=False, separators=(',', ':')).encode()
    (out / (key + '.json')).write_bytes(data)
    manifest['shards'][key] = {'sha256': hashlib.sha256(data).hexdigest(), 'bytes': len(data)}
(ROOT / 'src' / 'dictionary-manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
(ROOT / 'src' / 'wordnet-license.txt').write_text(license_text + '\n')
print(json.dumps({'entries': len(entries), 'synsets': len(senses), 'shards': len(shards), 'bytes': sum(s['bytes'] for s in manifest['shards'].values()), 'largestShard': max(s['bytes'] for s in manifest['shards'].values())}))
