import { loadDefaultSources } from '../lib/rss.js';

export default async function handler(req, res) {
  const sources = loadDefaultSources().map((s) => ({
    ...s,
    status: { ok: true, count: 0, latencyMs: null, checkedAt: new Date().toISOString(), error: null },
  }));
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 's-maxage=60');
  res.status(200).json({ sources, serverless: true });
}
