import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { aggregateFeeds, loadDefaultSources } from '../lib/rss.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const DOCS_DIR = path.join(ROOT, 'docs');
const DATA_DIR = path.join(DOCS_DIR, 'data');

async function main() {
  const sources = loadDefaultSources();
  const data = await aggregateFeeds(sources);

  fs.rmSync(DOCS_DIR, { recursive: true, force: true });
  fs.cpSync(PUBLIC_DIR, DOCS_DIR, { recursive: true });
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(path.join(DOCS_DIR, '.nojekyll'), '');
  fs.writeFileSync(
    path.join(DATA_DIR, 'news.json'),
    JSON.stringify(
      {
        ...data,
        serverless: true,
        refreshIntervalSec: 60,
      },
      null,
      2
    ),
    'utf8'
  );

  const okCount = data.sources.filter((s) => s.status.ok).length;
  console.log(`Built docs/ with ${data.totalAll} live items from ${okCount}/${data.sources.length} sources`);
}

main().catch((err) => {
  console.error('build-static failed:', err);
  process.exit(1);
});
