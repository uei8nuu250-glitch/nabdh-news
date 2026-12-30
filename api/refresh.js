import { aggregateFeeds, loadDefaultSources } from '../lib/rss.js';

export default async function handler(req, res) {
  if (req.method !== 'POST' && req.method !== 'GET') {
    res.status(405).json({ error: 'Method Not Allowed' });
    return;
  }
  try {
    const sources = loadDefaultSources();
    const aggregated = await aggregateFeeds(sources);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({
      ok: true,
      total: aggregated.totalAll,
      newCount: 0,
      lastUpdated: aggregated.lastUpdated,
      nextRefreshAt: new Date(Date.now() + 60_000).toISOString(),
      serverless: true,
    });
  } catch (err) {
    res.status(500).json({ error: err.message || 'تعذر التحديث الآن' });
  }
}
