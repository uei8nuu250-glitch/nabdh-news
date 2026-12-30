import { aggregateFeeds, loadDefaultSources } from '../lib/rss.js';

let memo = { data: null, expiresAt: 0 };

export default async function handler(req, res) {
  try {
    const now = Date.now();
    const force = req.query?.force === '1';

    if (!memo.data || force || now >= memo.expiresAt) {
      const sources = loadDefaultSources();
      const aggregated = await aggregateFeeds(sources);
      memo = {
        data: aggregated,
        expiresAt: now + 30_000, // 30s edge/memory cache
      };
    }

    const category = String(req.query?.category || 'all');
    const sourceId = String(req.query?.source || 'all');
    const query = String(req.query?.q || '').trim().toLowerCase();

    let filtered = memo.data.items;
    if (category && category !== 'all') {
      filtered = filtered.filter((item) => item.categories.includes(category));
    }
    if (sourceId && sourceId !== 'all') {
      filtered = filtered.filter((item) => item.sourceId === sourceId);
    }
    if (query) {
      filtered = filtered.filter(
        (item) =>
          item.title.toLowerCase().includes(query) ||
          item.summary.toLowerCase().includes(query) ||
          item.sourceName.toLowerCase().includes(query)
      );
    }

    const refreshIntervalSec = 60;
    const nextRefreshAt = new Date(Date.now() + refreshIntervalSec * 1000).toISOString();

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', force ? 'no-store' : 's-maxage=30, stale-while-revalidate=60');
    res.status(200).json({
      items: filtered,
      totalAll: memo.data.totalAll,
      totalFiltered: filtered.length,
      categoryCounts: memo.data.categoryCounts,
      lastUpdated: memo.data.lastUpdated,
      nextRefreshAt,
      refreshing: false,
      refreshIntervalSec,
      serverless: true,
      sources: memo.data.sources,
    });
  } catch (err) {
    res.status(500).json({ error: err.message || 'تعذر جلب الأخبار الآن' });
  }
}
