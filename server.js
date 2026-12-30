import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const SOURCES_FILE = path.join(__dirname, 'sources.json');
const PORT = Number(process.env.PORT || 3000);

const VALID_CATEGORIES = new Set(['iraq', 'world', 'economy', 'sport', 'tech']);
const FETCH_TIMEOUT_MS = 10_000;
const MAX_FEED_BYTES = 2_000_000;
const MAX_ITEMS_PER_SOURCE = 25;
const MAX_TOTAL_ITEMS = 320;
const MIN_MANUAL_REFRESH_GAP_MS = 5_000;

let sources = loadSources();
let settings = { refreshIntervalSec: 60 }; // default: every 60 seconds
let cache = {
  items: [],
  sourceStatus: {},
  lastUpdated: null,
  nextRefreshAt: null,
  refreshing: false,
  cycleCount: 0,
};
let seenIds = new Set();
let refreshTimer = null;
let lastManualRefresh = 0;
const sseClients = new Set();

function loadSources() {
  try {
    const raw = fs.readFileSync(SOURCES_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed;
  } catch (err) {
    console.error('Failed to read sources.json:', err.message);
  }
  return [];
}

function saveSources() {
  try {
    fs.writeFileSync(SOURCES_FILE, JSON.stringify(sources, null, 2), 'utf8');
  } catch (err) {
    console.error('Failed to write sources.json:', err.message);
  }
}

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    const [a, b] = parts;
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::') return true;
    if (lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd')) return true;
    if (lower.startsWith('::ffff:')) {
      return isPrivateIp(lower.slice(7));
    }
    return false;
  }
  return true;
}

async function validateExternalUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('الرابط غير صالح');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('يُسمح فقط بروابط http أو https');
  }
  const hostname = parsed.hostname.toLowerCase();
  if (hostname === 'localhost' || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    throw new Error('غير مسموح بالوصول إلى عناوين محلية');
  }
  if (net.isIP(hostname) && isPrivateIp(hostname)) {
    throw new Error('غير مسموح بعناوين الشبكة الخاصة');
  }
  try {
    const records = await dns.lookup(hostname, { all: true });
    if (!records.length || records.some((r) => isPrivateIp(r.address))) {
      throw new Error('العنوان يشير إلى شبكة خاصة غير مسموحة');
    }
  } catch (err) {
    if (err.message.includes('غير مسموح')) throw err;
    throw new Error('تعذر التحقق من نطاق المصدر');
  }
  return parsed.toString();
}

function decodeHtmlEntities(str = '') {
  return str
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, num) => {
      const code = Number(num);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
    })
    .replace(/&amp;/g, '&');
}

function stripTags(str = '') {
  let text = decodeHtmlEntities(str);
  text = text.replace(/<script[\s\S]*?<\/script>/gi, ' ');
  text = text.replace(/<style[\s\S]*?<\/style>/gi, ' ');
  text = text.replace(/<[^>]+>/g, ' ');
  text = decodeHtmlEntities(text);
  return text.replace(/\s+/g, ' ').trim();
}

function extractTag(block, tagNames) {
  for (const tag of tagNames) {
    const escaped = tag.replace(':', '\\:');
    const re = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, 'i');
    const match = block.match(re);
    if (match && match[1]) {
      return match[1].trim();
    }
  }
  return '';
}

function extractAttr(block, tagName, attrName) {
  const escaped = tagName.replace(':', '\\:');
  const re = new RegExp(`<${escaped}\\s+[^>]*?${attrName}=["']([^"']+)["'][^>]*?>`, 'i');
  const match = block.match(re);
  return match ? decodeHtmlEntities(match[1]).trim() : '';
}

function extractImage(block, rawDesc, sourceId) {
  let img = '';

  // 1) media:content or media:thumbnail
  const mediaMatches = [...block.matchAll(/<media:(?:content|thumbnail)\s+[^>]*?url=["']([^"']+)["'][^>]*?>/gi)];
  for (const m of mediaMatches) {
    const url = decodeHtmlEntities(m[1]);
    if (/^https?:\/\//i.test(url) && !/\.svg(\?|$)/i.test(url)) {
      img = url;
      break;
    }
  }

  // 2) enclosure with image type or image extension
  if (!img) {
    const encMatches = [...block.matchAll(/<enclosure\s+[^>]*>/gi)];
    for (const m of encMatches) {
      const tag = m[0];
      const urlMatch = tag.match(/url=["']([^"']+)["']/i);
      const typeMatch = tag.match(/type=["']([^"']+)["']/i);
      if (urlMatch) {
        const url = decodeHtmlEntities(urlMatch[1]);
        const isImgType = typeMatch && /image/i.test(typeMatch[1]);
        const isImgExt = /\.(jpe?g|png|webp|avif)(\?|$)/i.test(url);
        if (/^https?:\/\//i.test(url) && (isImgType || isImgExt)) {
          img = url;
          break;
        }
      }
    }
  }

  // 3) inline <img> inside description or content:encoded
  if (!img) {
    const combined = decodeHtmlEntities(rawDesc || '') + ' ' + decodeHtmlEntities(extractTag(block, ['content:encoded']) || '');
    const imgMatch = combined.match(/<img[^>]+src=["'](https?:\/\/[^"']+)["']/i);
    if (imgMatch) {
      img = imgMatch[1].trim();
    }
  }

  // Upgrade known low-res thumbnails safely
  if (img && img.includes('ichef.bbci.co.uk/ace/ws/240/')) {
    img = img.replace('/ace/ws/240/', '/ace/ws/800/');
  }

  // Avoid hotlink-protected Sky News images (return HTTP 403 in browser)
  if (img && /images\.skynewsarabia\.com/i.test(img)) {
    img = '';
  }

  if (img && !/^https?:\/\//i.test(img)) return '';
  return img;
}

const CATEGORY_KEYWORDS = {
  iraq: ['العراق', 'العراقي', 'العراقية', 'عراقي', 'عراقية', 'بغداد', 'البصرة', 'أربيل', 'الموصل', 'نينوى', 'كركوك', 'كربلاء', 'النجف', 'الأنبار', 'صلاح الدين', 'ديالى', 'ذي قار', 'ميسان', 'المثنى', 'واسط', 'بابل', 'الديوانية', 'القادسية', 'السليمانية', 'دهوك', 'كردستان', 'الكرخ', 'الرصافة', 'دجلة', 'الفرات'],
  economy: ['اقتصاد', 'اقتصادي', 'اقتصادية', 'النفط', 'الدولار', 'الدينار', 'البورصة', 'الذهب', 'أسعار', 'تضخم', 'مصرف', 'البنك المركزي', 'استثمار', 'تجارة', 'ميزانية', 'الموازنة', 'أسهم', 'أرباح', 'عملات', 'الغاز', 'أوبك'],
  sport: ['رياضة', 'رياضي', 'رياضية', 'كرة القدم', 'مباراة', 'مباريات', 'المنتخب', 'دوري', 'الدوري', 'لاعب', 'اللاعب', 'مدرب', 'المدرب', 'بطولة', 'نادي', 'ريال مدريد', 'برشلونة', 'ليفربول', 'مانشستر', 'تشلسي', 'ميسي', 'رونالدو', 'كأس', 'أبطال أوروبا', 'فيفا', 'كرة السلة', 'كرة اليد', 'فانتازي'],
  tech: ['تكنولوجيا', 'ذكاء اصطناعي', 'الذكاء الاصطناعي', 'تقنية', 'آيفون', 'أندرويد', 'غوغل', 'جوجل', 'مايكروسوفت', 'إنستغرام', 'واتساب', 'تطبيق', 'هاتف', 'اختراق', 'سيبراني', 'برمجة', 'روبوت', 'فضاء', 'للفضاء', 'الفضاء', 'ناسا', 'رقائق', 'شيفرة', 'خوارزمية'],
};

const COMPILED_KEYWORDS = Object.fromEntries(
  Object.entries(CATEGORY_KEYWORDS).map(([cat, words]) => [
    cat,
    words.map((w) => new RegExp(`(?:^|[\\s،.:؛؟!()«»"'\\-/])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[\\s،.:؛؟!()«»"'\\-/])`)),
  ])
);

function classifyArticle(title, summary, rawCategory, sourceCategory) {
  const tags = new Set();
  if (VALID_CATEGORIES.has(sourceCategory)) {
    tags.add(sourceCategory);
  } else {
    tags.add('world');
  }

  const haystack = `${title} ${summary}`;
  const lowerCat = (rawCategory || '').toLowerCase();

  if (lowerCat.includes('رياض')) tags.add('sport');
  if (lowerCat.includes('اقتصاد') || lowerCat.includes('أعمال') || lowerCat.includes('مال')) tags.add('economy');
  if (lowerCat.includes('تكنو') || lowerCat.includes('علوم') || lowerCat.includes('رقمي')) tags.add('tech');
  if (lowerCat.includes('محلي') && sourceCategory === 'iraq') tags.add('iraq');

  for (const [cat, patterns] of Object.entries(COMPILED_KEYWORDS)) {
    if (patterns.some((re) => re.test(haystack))) {
      tags.add(cat);
    }
  }

  // Primary badge category keeps source identity strong
  let primary = sourceCategory;
  if (sourceCategory === 'world') {
    if (tags.has('iraq')) primary = 'iraq';
    else if (lowerCat.includes('رياض')) primary = 'sport';
    else if (lowerCat.includes('اقتصاد') || lowerCat.includes('أعمال')) primary = 'economy';
    else if (lowerCat.includes('تكنو') || lowerCat.includes('علوم')) primary = 'tech';
    else primary = 'world';
  }

  return { primary, tags: [...tags] };
}

function normalizeUrl(url) {
  try {
    const u = new URL(url);
    u.searchParams.delete('traffic_source');
    u.searchParams.delete('at_medium');
    u.searchParams.delete('at_campaign');
    u.searchParams.delete('utm_source');
    u.searchParams.delete('utm_medium');
    u.searchParams.delete('utm_campaign');
    u.hash = '';
    return u.toString();
  } catch {
    return url;
  }
}

function parseFeed(xmlText, source) {
  const items = [];
  const rssMatches = [...xmlText.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)];
  const atomMatches = rssMatches.length ? [] : [...xmlText.matchAll(/<entry(?:\s[^>]*)?>([\s\S]*?)<\/entry>/gi)];
  const rawEntries = rssMatches.length ? rssMatches : atomMatches;

  for (const match of rawEntries.slice(0, MAX_ITEMS_PER_SOURCE)) {
    const block = match[1];
    const title = stripTags(extractTag(block, ['title']));
    if (!title || title.length < 4) continue;

    let link = stripTags(extractTag(block, ['link']));
    if (!link) link = extractAttr(block, 'link', 'href');
    if (!link) link = stripTags(extractTag(block, ['guid', 'id']));
    if (!/^https?:\/\//i.test(link)) continue;
    const cleanLink = normalizeUrl(link);

    const rawDesc = extractTag(block, ['description', 'summary', 'content:encoded', 'content']);
    let summary = stripTags(rawDesc);
    if (summary.length > 260) {
      summary = summary.slice(0, 257).replace(/\s+\S*$/, '') + '…';
    }
    if (summary === title) summary = '';

    const rawDate = extractTag(block, ['pubDate', 'published', 'updated', 'dc:date']);
    const parsedTime = rawDate ? Date.parse(rawDate) : NaN;
    const publishedAt = Number.isFinite(parsedTime) ? new Date(parsedTime).toISOString() : new Date().toISOString();
    const publishedMs = Number.isFinite(parsedTime) ? parsedTime : Date.now();

    // Filter out very stale items (older than 10 days) unless we have no date
    if (Number.isFinite(parsedTime) && Date.now() - parsedTime > 10 * 24 * 60 * 60 * 1000) {
      continue;
    }

    const rawCategory = stripTags(extractTag(block, ['category']));
    const image = extractImage(block, rawDesc, source.id);
    const { primary, tags } = classifyArticle(title, summary, rawCategory, source.category);

    const id = crypto
      .createHash('sha1')
      .update(`${cleanLink}|${title}`)
      .digest('hex')
      .slice(0, 14);

    items.push({
      id,
      title,
      summary,
      link: cleanLink,
      image,
      publishedAt,
      publishedMs,
      sourceId: source.id,
      sourceName: source.name,
      sourceShort: source.shortName || source.name,
      sourceColor: source.color || '#b42318',
      category: primary,
      categories: tags,
      rawCategory,
    });
  }
  return items;
}

async function fetchSource(source) {
  const start = Date.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const res = await fetch(source.url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; NabdhNewsBot/1.0; +https://example.local)',
        Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.5',
        'Accept-Language': 'ar,en;q=0.7',
      },
      redirect: 'follow',
    });

    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }

    const reader = res.body?.getReader();
    let totalBytes = 0;
    const chunks = [];
    if (reader) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > MAX_FEED_BYTES) {
          controller.abort();
          break;
        }
        chunks.push(value);
      }
    }
    const xmlText = Buffer.concat(chunks).toString('utf8');
    const items = parseFeed(xmlText, source);
    const latencyMs = Date.now() - start;

    return {
      ok: true,
      sourceId: source.id,
      count: items.length,
      latencyMs,
      checkedAt: new Date().toISOString(),
      error: null,
      items,
    };
  } catch (err) {
    return {
      ok: false,
      sourceId: source.id,
      count: 0,
      latencyMs: Date.now() - start,
      checkedAt: new Date().toISOString(),
      error: err.name === 'AbortError' ? 'انتهت مهلة الاتصال' : err.message,
      items: [],
    };
  } finally {
    clearTimeout(timeout);
  }
}

function broadcastSse(eventName, payload) {
  const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(frame);
    } catch {
      sseClients.delete(res);
    }
  }
}

function scheduleNextRefresh() {
  if (refreshTimer) clearTimeout(refreshTimer);
  const intervalMs = Math.max(15, settings.refreshIntervalSec) * 1000;
  cache.nextRefreshAt = new Date(Date.now() + intervalMs).toISOString();
  refreshTimer = setTimeout(() => {
    refreshAllFeeds('auto').catch((e) => console.error('Auto refresh error:', e));
  }, intervalMs);
}

async function refreshAllFeeds(reason = 'auto') {
  if (cache.refreshing) return { skipped: true };
  cache.refreshing = true;
  broadcastSse('status', { refreshing: true, reason });

  const isFirstCycle = cache.cycleCount === 0;
  const enabledSources = sources.filter((s) => s.enabled);

  try {
    const results = await Promise.all(enabledSources.map((s) => fetchSource(s)));
    const newStatus = { ...cache.sourceStatus };
    const mergedMap = new Map();

    // Keep previous cached items from temporarily failing sources
    for (const item of cache.items) {
      const src = sources.find((s) => s.id === item.sourceId);
      if (src && src.enabled) {
        mergedMap.set(item.link, item);
      }
    }

    for (const res of results) {
      newStatus[res.sourceId] = {
        ok: res.ok,
        count: res.count,
        latencyMs: res.latencyMs,
        checkedAt: res.checkedAt,
        error: res.error,
      };
      if (res.ok) {
        for (const item of res.items) {
          const existing = mergedMap.get(item.link);
          if (existing) {
            // Merge categories and prefer item with image
            const mergedCats = [...new Set([...existing.categories, ...item.categories])];
            mergedMap.set(item.link, {
              ...existing,
              categories: mergedCats,
              image: existing.image || item.image,
            });
          } else {
            mergedMap.set(item.link, item);
          }
        }
      }
    }

    // Deduplicate near-identical titles
    const titleSeen = new Set();
    const sorted = [...mergedMap.values()]
      .sort((a, b) => b.publishedMs - a.publishedMs)
      .filter((item) => {
        const key = item.title.replace(/[\s،.:؟!«»"']/g, '').slice(0, 48);
        if (titleSeen.has(key)) return false;
        titleSeen.add(key);
        return true;
      })
      .slice(0, MAX_TOTAL_ITEMS);

    const freshItems = [];
    for (const item of sorted) {
      if (!seenIds.has(item.id)) {
        seenIds.add(item.id);
        if (!isFirstCycle) freshItems.push(item.id);
      }
    }
    if (seenIds.size > 4000) {
      seenIds = new Set(sorted.map((i) => i.id));
    }

    cache.items = sorted;
    cache.sourceStatus = newStatus;
    cache.lastUpdated = new Date().toISOString();
    cache.cycleCount += 1;

    scheduleNextRefresh();

    const okSourcesCount = results.filter((r) => r.ok).length;
    console.log(
      `[cycle #${cache.cycleCount} | ${reason}] ${sorted.length} items from ${okSourcesCount}/${enabledSources.length} sources (+${freshItems.length} new)`
    );

    broadcastSse('update', {
      lastUpdated: cache.lastUpdated,
      nextRefreshAt: cache.nextRefreshAt,
      total: sorted.length,
      newCount: freshItems.length,
      newIds: freshItems.slice(0, 30),
      cycleCount: cache.cycleCount,
      reason,
      refreshIntervalSec: settings.refreshIntervalSec,
    });

    return {
      ok: true,
      total: sorted.length,
      newCount: freshItems.length,
      lastUpdated: cache.lastUpdated,
      nextRefreshAt: cache.nextRefreshAt,
    };
  } finally {
    cache.refreshing = false;
  }
}

function sendJson(res, statusCode, data) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 64_000) {
        reject(new Error('حجم الطلب كبير جداً'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!body.trim()) return resolve({});
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new Error('صيغة JSON غير صالحة'));
      }
    });
    req.on('error', reject);
  });
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

function serveStatic(req, res, pathname) {
  const safePath = pathname === '/' ? '/index.html' : pathname;
  const resolved = path.normalize(path.join(PUBLIC_DIR, safePath));
  if (!resolved.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  fs.stat(resolved, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
    });
    fs.createReadStream(resolved).pipe(res);
  });
}

function getSourceListWithStatus() {
  return sources.map((s) => ({
    ...s,
    status: cache.sourceStatus[s.id] || {
      ok: null,
      count: 0,
      latencyMs: null,
      checkedAt: null,
      error: null,
    },
  }));
}

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const pathname = reqUrl.pathname;

  try {
    // Server-Sent Events for live push updates
    if (req.method === 'GET' && pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write(
        `event: connected\ndata: ${JSON.stringify({
          lastUpdated: cache.lastUpdated,
          nextRefreshAt: cache.nextRefreshAt,
          refreshIntervalSec: settings.refreshIntervalSec,
          total: cache.items.length,
        })}\n\n`
      );
      sseClients.add(res);
      const keepAlive = setInterval(() => {
        try {
          res.write(': ping\n\n');
        } catch {
          clearInterval(keepAlive);
          sseClients.delete(res);
        }
      }, 25_000);
      req.on('close', () => {
        clearInterval(keepAlive);
        sseClients.delete(res);
      });
      return;
    }

    // GET /api/news
    if (req.method === 'GET' && pathname === '/api/news') {
      const category = reqUrl.searchParams.get('category') || 'all';
      const sourceId = reqUrl.searchParams.get('source') || 'all';
      const query = (reqUrl.searchParams.get('q') || '').trim().toLowerCase();

      let filtered = cache.items;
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

      const categoryCounts = { all: cache.items.length, iraq: 0, world: 0, economy: 0, sport: 0, tech: 0 };
      for (const item of cache.items) {
        for (const c of item.categories) {
          if (categoryCounts[c] !== undefined) categoryCounts[c] += 1;
        }
      }

      return sendJson(res, 200, {
        items: filtered,
        totalAll: cache.items.length,
        totalFiltered: filtered.length,
        categoryCounts,
        lastUpdated: cache.lastUpdated,
        nextRefreshAt: cache.nextRefreshAt,
        refreshing: cache.refreshing,
        refreshIntervalSec: settings.refreshIntervalSec,
        cycleCount: cache.cycleCount,
        sources: getSourceListWithStatus(),
      });
    }

    // POST /api/refresh
    if (req.method === 'POST' && pathname === '/api/refresh') {
      const now = Date.now();
      if (now - lastManualRefresh < MIN_MANUAL_REFRESH_GAP_MS && cache.items.length > 0) {
        return sendJson(res, 200, {
          ok: true,
          throttled: true,
          lastUpdated: cache.lastUpdated,
          nextRefreshAt: cache.nextRefreshAt,
          total: cache.items.length,
        });
      }
      lastManualRefresh = now;
      const result = await refreshAllFeeds('manual');
      return sendJson(res, 200, result);
    }

    // POST /api/settings
    if (req.method === 'POST' && pathname === '/api/settings') {
      const body = await readJsonBody(req);
      const sec = Number(body.refreshIntervalSec);
      const allowed = new Set([15, 30, 60, 120, 300]);
      if (!allowed.has(sec)) {
        return sendJson(res, 400, { error: 'اختر مدة تحديث صحيحة (15، 30، 60، 120، أو 300 ثانية)' });
      }
      settings.refreshIntervalSec = sec;
      scheduleNextRefresh();
      broadcastSse('settings', {
        refreshIntervalSec: settings.refreshIntervalSec,
        nextRefreshAt: cache.nextRefreshAt,
      });
      return sendJson(res, 200, {
        ok: true,
        refreshIntervalSec: settings.refreshIntervalSec,
        nextRefreshAt: cache.nextRefreshAt,
      });
    }

    // GET /api/sources
    if (req.method === 'GET' && pathname === '/api/sources') {
      return sendJson(res, 200, { sources: getSourceListWithStatus() });
    }

    // POST /api/sources (add custom RSS source)
    if (req.method === 'POST' && pathname === '/api/sources') {
      const body = await readJsonBody(req);
      const name = String(body.name || '').trim().slice(0, 60);
      const rawUrl = String(body.url || '').trim();
      const category = VALID_CATEGORIES.has(body.category) ? body.category : 'world';
      const color = /^#[0-9a-fA-F]{6}$/.test(body.color || '') ? body.color : '#b42318';

      if (!name) return sendJson(res, 400, { error: 'يرجى إدخال اسم المصدر' });
      const url = await validateExternalUrl(rawUrl);

      if (sources.some((s) => s.url === url)) {
        return sendJson(res, 409, { error: 'هذا المصدر مضاف مسبقاً' });
      }

      const id = `custom-${crypto.randomBytes(4).toString('hex')}`;
      const newSource = {
        id,
        name,
        shortName: name,
        url,
        category,
        color,
        enabled: true,
        builtin: false,
      };

      // Probe immediately to confirm it is a valid RSS/Atom feed
      const probe = await fetchSource(newSource);
      if (!probe.ok || probe.count === 0) {
        return sendJson(res, 422, {
          error: probe.ok
            ? 'الرابط لا يحتوي على أخبار RSS صالحة'
            : `تعذر جلب المصدر: ${probe.error}`,
        });
      }

      sources.push(newSource);
      saveSources();
      refreshAllFeeds('source-added').catch(() => {});
      return sendJson(res, 201, { ok: true, source: newSource, foundItems: probe.count });
    }

    // PATCH /api/sources/:id (enable / disable)
    const patchMatch = pathname.match(/^\/api\/sources\/([a-z0-9-]+)$/i);
    if (req.method === 'PATCH' && patchMatch) {
      const id = patchMatch[1];
      const src = sources.find((s) => s.id === id);
      if (!src) return sendJson(res, 404, { error: 'المصدر غير موجود' });
      const body = await readJsonBody(req);
      if (typeof body.enabled === 'boolean') {
        src.enabled = body.enabled;
        saveSources();
        if (!src.enabled) {
          cache.items = cache.items.filter((i) => i.sourceId !== id);
        } else {
          refreshAllFeeds('source-enabled').catch(() => {});
        }
        broadcastSse('update', {
          lastUpdated: cache.lastUpdated,
          nextRefreshAt: cache.nextRefreshAt,
          total: cache.items.length,
          newCount: 0,
          newIds: [],
          reason: 'source-toggled',
          refreshIntervalSec: settings.refreshIntervalSec,
        });
      }
      return sendJson(res, 200, { ok: true, source: src });
    }

    // DELETE /api/sources/:id (custom only)
    if (req.method === 'DELETE' && patchMatch) {
      const id = patchMatch[1];
      const idx = sources.findIndex((s) => s.id === id);
      if (idx === -1) return sendJson(res, 404, { error: 'المصدر غير موجود' });
      if (sources[idx].builtin) {
        return sendJson(res, 400, { error: 'لا يمكن حذف المصادر الأساسية، يمكنك إيقافها فقط' });
      }
      sources.splice(idx, 1);
      delete cache.sourceStatus[id];
      cache.items = cache.items.filter((i) => i.sourceId !== id);
      saveSources();
      broadcastSse('update', {
        lastUpdated: cache.lastUpdated,
        nextRefreshAt: cache.nextRefreshAt,
        total: cache.items.length,
        newCount: 0,
        newIds: [],
        reason: 'source-deleted',
        refreshIntervalSec: settings.refreshIntervalSec,
      });
      return sendJson(res, 200, { ok: true });
    }

    // Static assets
    if (req.method === 'GET' || req.method === 'HEAD') {
      return serveStatic(req, res, pathname);
    }

    sendJson(res, 405, { error: 'Method Not Allowed' });
  } catch (err) {
    console.error('Request error:', err);
    sendJson(res, 400, { error: err.message || 'حدث خطأ غير متوقع' });
  }
});

server.listen(PORT, '0.0.0.0', async () => {
  console.log(`Nabdh News running on http://localhost:${PORT}`);
  await refreshAllFeeds('startup');
});
