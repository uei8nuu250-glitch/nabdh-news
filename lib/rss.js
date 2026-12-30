import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_SOURCES_FILE = path.join(__dirname, '..', 'sources.json');

export const VALID_CATEGORIES = new Set(['iraq', 'world', 'economy', 'sport', 'tech']);
const FETCH_TIMEOUT_MS = 8_000;
const MAX_FEED_BYTES = 1_500_000;
const MAX_ITEMS_PER_SOURCE = 20;
const MAX_TOTAL_ITEMS = 280;

export function loadDefaultSources() {
  try {
    const raw = fs.readFileSync(DEFAULT_SOURCES_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed;
  } catch (err) {
    console.error('Failed to read sources.json:', err.message);
  }
  return [];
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
    if (match && match[1]) return match[1].trim();
  }
  return '';
}

function extractAttr(block, tagName, attrName) {
  const escaped = tagName.replace(':', '\\:');
  const re = new RegExp(`<${escaped}\\s+[^>]*?${attrName}=["']([^"']+)["'][^>]*?>`, 'i');
  const match = block.match(re);
  return match ? decodeHtmlEntities(match[1]).trim() : '';
}

function extractImage(block, rawDesc) {
  let img = '';

  const mediaMatches = [...block.matchAll(/<media:(?:content|thumbnail)\s+[^>]*?url=["']([^"']+)["'][^>]*?>/gi)];
  for (const m of mediaMatches) {
    const url = decodeHtmlEntities(m[1]);
    if (/^https?:\/\//i.test(url) && !/\.svg(\?|$)/i.test(url)) {
      img = url;
      break;
    }
  }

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

  if (!img) {
    const combined =
      decodeHtmlEntities(rawDesc || '') +
      ' ' +
      decodeHtmlEntities(extractTag(block, ['content:encoded']) || '');
    const imgMatch = combined.match(/<img[^>]+src=["'](https?:\/\/[^"']+)["']/i);
    if (imgMatch) img = imgMatch[1].trim();
  }

  if (img && img.includes('ichef.bbci.co.uk/ace/ws/240/')) {
    img = img.replace('/ace/ws/240/', '/ace/ws/800/');
  }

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
    words.map(
      (w) =>
        new RegExp(
          `(?:^|[\\s،.:؛؟!()«»"'\\-/])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[\\s،.:؛؟!()«»"'\\-/])`
        )
    ),
  ])
);

function classifyArticle(title, summary, rawCategory, sourceCategory) {
  const tags = new Set();
  tags.add(VALID_CATEGORIES.has(sourceCategory) ? sourceCategory : 'world');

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
    ['traffic_source', 'at_medium', 'at_campaign', 'utm_source', 'utm_medium', 'utm_campaign'].forEach((k) =>
      u.searchParams.delete(k)
    );
    u.hash = '';
    return u.toString();
  } catch {
    return url;
  }
}

export function parseFeed(xmlText, source) {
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

    if (Number.isFinite(parsedTime) && Date.now() - parsedTime > 10 * 24 * 60 * 60 * 1000) {
      continue;
    }

    const rawCategory = stripTags(extractTag(block, ['category']));
    const image = extractImage(block, rawDesc);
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

export async function fetchSource(source) {
  const start = Date.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const res = await fetch(source.url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; NabdhNewsBot/1.0)',
        Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.5',
        'Accept-Language': 'ar,en;q=0.7',
      },
      redirect: 'follow',
    });

    if (!res.ok) throw new Error(`HTTP ${res.status}`);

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

    return {
      ok: true,
      sourceId: source.id,
      count: items.length,
      latencyMs: Date.now() - start,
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

export async function aggregateFeeds(sourcesList) {
  const enabledSources = sourcesList.filter((s) => s.enabled !== false);
  const results = await Promise.all(enabledSources.map((s) => fetchSource(s)));

  const statusMap = {};
  const mergedMap = new Map();

  for (const res of results) {
    statusMap[res.sourceId] = {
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
          mergedMap.set(item.link, {
            ...existing,
            categories: [...new Set([...existing.categories, ...item.categories])],
            image: existing.image || item.image,
          });
        } else {
          mergedMap.set(item.link, item);
        }
      }
    }
  }

  const titleSeen = new Set();
  const items = [...mergedMap.values()]
    .sort((a, b) => b.publishedMs - a.publishedMs)
    .filter((item) => {
      const key = item.title.replace(/[\s،.:؟!«»"']/g, '').slice(0, 48);
      if (titleSeen.has(key)) return false;
      titleSeen.add(key);
      return true;
    })
    .slice(0, MAX_TOTAL_ITEMS);

  const categoryCounts = { all: items.length, iraq: 0, world: 0, economy: 0, sport: 0, tech: 0 };
  for (const item of items) {
    for (const c of item.categories) {
      if (categoryCounts[c] !== undefined) categoryCounts[c] += 1;
    }
  }

  const sources = sourcesList.map((s) => ({
    ...s,
    status: statusMap[s.id] || { ok: null, count: 0, latencyMs: null, checkedAt: null, error: null },
  }));

  return {
    items,
    categoryCounts,
    sources,
    totalAll: items.length,
    lastUpdated: new Date().toISOString(),
  };
}
