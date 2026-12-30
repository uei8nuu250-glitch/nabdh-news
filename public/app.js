const CATEGORY_LABELS = {
  all: 'الرئيسية',
  iraq: 'العراق',
  world: 'عالمي',
  economy: 'اقتصاد',
  sport: 'رياضة',
  tech: 'تكنولوجيا',
  saved: 'المحفوظات',
};

const FALLBACK_IMAGES = {
  iraq: './assets/iraq.jpg',
  world: './assets/world.jpg',
  economy: './assets/economy.jpg',
  sport: './assets/sports.jpg',
  tech: './assets/economy.jpg',
};

const PAGE_SIZE = 24;

const state = {
  items: [],
  sources: [],
  categoryCounts: { all: 0, iraq: 0, world: 0, economy: 0, sport: 0, tech: 0 },
  activeCategory: 'all',
  activeSource: 'all',
  searchQuery: '',
  visibleCount: PAGE_SIZE,
  lastUpdated: null,
  nextRefreshAt: null,
  refreshIntervalSec: 60,
  freshIds: new Set(),
  pendingNewCount: 0,
  bookmarks: loadBookmarks(),
  currentArticle: null,
  eventSource: null,
  toastTimer: null,
};

function loadBookmarks() {
  try {
    const raw = localStorage.getItem('nabdh_bookmarks_v1');
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveBookmarks() {
  try {
    localStorage.setItem('nabdh_bookmarks_v1', JSON.stringify(state.bookmarks));
  } catch {
    // ignore storage quota errors
  }
}

function isBookmarked(id) {
  return state.bookmarks.some((b) => b.id === id);
}

function toggleBookmark(article) {
  if (!article) return;
  const idx = state.bookmarks.findIndex((b) => b.id === article.id);
  if (idx >= 0) {
    state.bookmarks.splice(idx, 1);
    showToast('تمت إزالة الخبر من المحفوظات');
  } else {
    state.bookmarks.unshift(article);
    if (state.bookmarks.length > 100) state.bookmarks.pop();
    showToast('تم حفظ الخبر في المحفوظات');
  }
  saveBookmarks();
  updateCountsUI();
  renderCurrentView();
  if (state.currentArticle && state.currentArticle.id === article.id) {
    updateReaderBookmarkBtn();
  }
}

// DOM refs
const els = {
  todayDate: document.getElementById('today-date'),
  liveStatus: document.getElementById('live-status'),
  liveStatusText: document.getElementById('live-status-text'),
  refreshInterval: document.getElementById('refresh-interval'),
  countdownLabel: document.getElementById('countdown-label'),
  refreshProgress: document.getElementById('refresh-progress'),
  manualRefreshBtn: document.getElementById('manual-refresh-btn'),
  themeToggleBtn: document.getElementById('theme-toggle-btn'),
  themeIconMoon: document.getElementById('theme-icon-moon'),
  themeIconSun: document.getElementById('theme-icon-sun'),
  brandHome: document.getElementById('brand-home'),
  searchInput: document.getElementById('search-input'),
  searchClearBtn: document.getElementById('search-clear-btn'),
  openSourcesBtn: document.getElementById('open-sources-btn'),
  sourcesCountBadge: document.getElementById('sources-count-badge'),
  tickerTrack: document.getElementById('ticker-track'),
  categoryTabs: document.getElementById('category-tabs'),
  sourceChips: document.getElementById('source-chips'),
  newItemsBanner: document.getElementById('new-items-banner'),
  newItemsText: document.getElementById('new-items-text'),
  showNewItemsBtn: document.getElementById('show-new-items-btn'),
  feedHeading: document.getElementById('feed-heading'),
  feedUpdatedText: document.getElementById('feed-updated-text'),
  loadingSkeleton: document.getElementById('loading-skeleton'),
  heroSection: document.getElementById('hero-section'),
  newsGrid: document.getElementById('news-grid'),
  emptyState: document.getElementById('empty-state'),
  emptyTitle: document.getElementById('empty-title'),
  emptyDesc: document.getElementById('empty-desc'),
  resetFiltersBtn: document.getElementById('reset-filters-btn'),
  loadMoreWrap: document.getElementById('load-more-wrap'),
  loadMoreBtn: document.getElementById('load-more-btn'),
  footerStats: document.getElementById('footer-stats'),
  readerModal: document.getElementById('reader-modal'),
  readerImage: document.getElementById('reader-image'),
  readerCatBadge: document.getElementById('reader-cat-badge'),
  readerSource: document.getElementById('reader-source'),
  readerTime: document.getElementById('reader-time'),
  readerTitle: document.getElementById('reader-title'),
  readerSummary: document.getElementById('reader-summary'),
  readerLink: document.getElementById('reader-link'),
  readerBookmarkBtn: document.getElementById('reader-bookmark-btn'),
  readerCopyBtn: document.getElementById('reader-copy-btn'),
  sourcesDrawer: document.getElementById('sources-drawer'),
  sourcesList: document.getElementById('sources-list'),
  addSourceForm: document.getElementById('add-source-form'),
  customSourceName: document.getElementById('custom-source-name'),
  customSourceCategory: document.getElementById('custom-source-category'),
  customSourceUrl: document.getElementById('custom-source-url'),
  addSourceSubmit: document.getElementById('add-source-submit'),
  addSourceFeedback: document.getElementById('add-source-feedback'),
  toast: document.getElementById('toast'),
};

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getArticleImage(item) {
  if (item.image && /^https?:\/\//i.test(item.image)) return item.image;
  return FALLBACK_IMAGES[item.category] || FALLBACK_IMAGES.world;
}

function getRelativeTime(iso) {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return 'الآن';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 45) return 'الآن';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin === 1) return 'قبل دقيقة';
  if (diffMin === 2) return 'قبل دقيقتين';
  if (diffMin < 11) return `قبل ${diffMin} دقائق`;
  if (diffMin < 60) return `قبل ${diffMin} دقيقة`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr === 1) return 'قبل ساعة';
  if (diffHr === 2) return 'قبل ساعتين';
  if (diffHr < 11) return `قبل ${diffHr} ساعات`;
  if (diffHr < 24) return `قبل ${diffHr} ساعة`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay === 1) return 'أمس';
  if (diffDay === 2) return 'قبل يومين';
  return `قبل ${diffDay} أيام`;
}

function formatClock(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('ar-IQ', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function formatFullDateTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('ar-IQ', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function initDate() {
  try {
    els.todayDate.textContent = new Date().toLocaleDateString('ar-IQ', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });
  } catch {
    els.todayDate.textContent = new Date().toDateString();
  }
}

function initTheme() {
  const saved = localStorage.getItem('nabdh_theme');
  const theme = saved || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  applyTheme(theme);
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  const isDark = theme === 'dark';
  els.themeIconMoon.classList.toggle('hidden', isDark);
  els.themeIconSun.classList.toggle('hidden', !isDark);
  try {
    localStorage.setItem('nabdh_theme', theme);
  } catch {
    // ignore
  }
}

function showToast(msg) {
  els.toast.textContent = msg;
  els.toast.classList.remove('hidden');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    els.toast.classList.add('hidden');
  }, 2800);
}

function updateCountsUI() {
  for (const [key, val] of Object.entries(state.categoryCounts)) {
    const badge = document.querySelector(`[data-count-for="${key}"]`);
    if (badge) badge.textContent = String(val);
  }
  const savedBadge = document.querySelector('[data-count-for="saved"]');
  if (savedBadge) savedBadge.textContent = String(state.bookmarks.length);

  const activeSourcesCount = state.sources.filter((s) => s.enabled && s.status?.ok !== false).length;
  els.sourcesCountBadge.textContent = String(activeSourcesCount);
}

function renderSourceChips() {
  const enabledSources = state.sources.filter((s) => s.enabled);
  const chips = [
    `<button type="button" class="source-chip ${state.activeSource === 'all' ? 'active' : ''}" data-source-id="all">كل المصادر</button>`,
    ...enabledSources.map((s) => {
      const isActive = state.activeSource === s.id;
      const color = escapeHtml(s.color || '#b42318');
      const count = s.status?.count ?? 0;
      return `<button type="button" class="source-chip ${isActive ? 'active' : ''}" data-source-id="${escapeHtml(s.id)}">
        <span class="source-dot" style="background:${color}"></span>
        ${escapeHtml(s.shortName || s.name)}${count ? ` (${count})` : ''}
      </button>`;
    }),
  ];
  els.sourceChips.innerHTML = chips.join('');
}

function renderTicker() {
  const latest = state.items.slice(0, 12);
  if (!latest.length) return;
  const html = latest
    .map(
      (item) =>
        `<span class="ticker-item" data-article-id="${escapeHtml(item.id)}" role="button" tabindex="0">
          <span class="ticker-source">[${escapeHtml(item.sourceShort || item.sourceName)}]</span>
          ${escapeHtml(item.title)}
        </span>`
    )
    .join('');
  // Duplicate for seamless continuous CSS loop
  els.tickerTrack.innerHTML = html + html;
}

function getFilteredArticles() {
  const sourceList = state.activeCategory === 'saved' ? state.bookmarks : state.items;
  const q = state.searchQuery.trim().toLowerCase();

  return sourceList.filter((item) => {
    if (state.activeCategory !== 'all' && state.activeCategory !== 'saved') {
      if (!item.categories || !item.categories.includes(state.activeCategory)) return false;
    }
    if (state.activeSource !== 'all' && state.activeCategory !== 'saved') {
      if (item.sourceId !== state.activeSource) return false;
    }
    if (q) {
      const match =
        (item.title || '').toLowerCase().includes(q) ||
        (item.summary || '').toLowerCase().includes(q) ||
        (item.sourceName || '').toLowerCase().includes(q);
      if (!match) return false;
    }
    return true;
  });
}

function renderHero(lead, sideItems) {
  const fallback = FALLBACK_IMAGES[lead.category] || FALLBACK_IMAGES.world;
  const leadImg = getArticleImage(lead);
  const sideHtml = sideItems
    .map(
      (item, idx) => `
      <article class="side-item" data-article-id="${escapeHtml(item.id)}" tabindex="0">
        <span class="side-num">${idx + 1}</span>
        <div class="side-body">
          <div class="side-meta">
            <span class="source-dot" style="background:${escapeHtml(item.sourceColor || '#b42318')}"></span>
            <span>${escapeHtml(item.sourceShort || item.sourceName)}</span>
            <span>•</span>
            <span data-time-iso="${escapeHtml(item.publishedAt)}">${escapeHtml(getRelativeTime(item.publishedAt))}</span>
          </div>
          <h3 class="side-title">${escapeHtml(item.title)}</h3>
        </div>
      </article>`
    )
    .join('');

  els.heroSection.innerHTML = `
    <article class="hero-lead" data-article-id="${escapeHtml(lead.id)}" tabindex="0">
      <img src="${escapeHtml(leadImg)}" alt="${escapeHtml(lead.title)}" loading="eager" onerror="this.onerror=null;this.src='${fallback}'" />
      <div class="hero-overlay">
        <div class="hero-badges">
          <span class="cat-badge">${escapeHtml(CATEGORY_LABELS[lead.category] || 'أخبار')}</span>
          <span class="hero-source">${escapeHtml(lead.sourceName)}</span>
          <span class="hero-time" data-time-iso="${escapeHtml(lead.publishedAt)}">${escapeHtml(getRelativeTime(lead.publishedAt))}</span>
        </div>
        <h2 class="hero-title">${escapeHtml(lead.title)}</h2>
        ${lead.summary ? `<p class="hero-summary">${escapeHtml(lead.summary)}</p>` : ''}
      </div>
    </article>
    <div class="hero-side">
      <div class="side-header">الأكثر تداولاً الآن</div>
      ${sideHtml}
    </div>
  `;
  els.heroSection.classList.remove('hidden');
}

function renderCard(item) {
  const fallback = FALLBACK_IMAGES[item.category] || FALLBACK_IMAGES.world;
  const img = getArticleImage(item);
  const saved = isBookmarked(item.id);
  const isNew = state.freshIds.has(item.id);
  const catLabel = CATEGORY_LABELS[item.category] || 'عالمي';

  return `
    <article class="news-card ${isNew ? 'is-new' : ''}" data-article-id="${escapeHtml(item.id)}" tabindex="0">
      <div class="card-media">
        <img src="${escapeHtml(img)}" alt="${escapeHtml(item.title)}" loading="lazy" onerror="this.onerror=null;this.src='${fallback}'" />
        <span class="card-cat-tag">${escapeHtml(catLabel)}</span>
        ${isNew ? '<span class="card-new-tag">جديد</span>' : ''}
      </div>
      <div class="card-body">
        <div class="card-meta">
          <span class="card-source">
            <span class="source-dot" style="background:${escapeHtml(item.sourceColor || '#b42318')}"></span>
            ${escapeHtml(item.sourceShort || item.sourceName)}
          </span>
          <span data-time-iso="${escapeHtml(item.publishedAt)}">${escapeHtml(getRelativeTime(item.publishedAt))}</span>
        </div>
        <h3 class="card-title">${escapeHtml(item.title)}</h3>
        ${item.summary ? `<p class="card-summary">${escapeHtml(item.summary)}</p>` : ''}
        <div class="card-footer">
          <span class="read-more-label">اقرأ التفاصيل ←</span>
          <button class="bookmark-btn ${saved ? 'saved' : ''}" type="button" data-bookmark-id="${escapeHtml(item.id)}" aria-label="${saved ? 'إزالة من المحفوظات' : 'حفظ الخبر'}">
            ${saved ? '★ محفوظ' : '☆ حفظ'}
          </button>
        </div>
      </div>
    </article>
  `;
}

function renderCurrentView() {
  const filtered = getFilteredArticles();
  els.loadingSkeleton.classList.add('hidden');

  const isSavedView = state.activeCategory === 'saved';
  const showHero =
    state.activeCategory === 'all' &&
    state.activeSource === 'all' &&
    !state.searchQuery.trim() &&
    filtered.length >= 6;

  // Update heading
  if (state.searchQuery.trim()) {
    els.feedHeading.textContent = `نتائج البحث عن: «${state.searchQuery.trim()}» (${filtered.length})`;
  } else if (isSavedView) {
    els.feedHeading.textContent = `الأخبار المحفوظة (${filtered.length})`;
  } else if (state.activeSource !== 'all') {
    const src = state.sources.find((s) => s.id === state.activeSource);
    els.feedHeading.textContent = `أخبار ${src ? src.name : 'المصدر'} (${filtered.length})`;
  } else {
    els.feedHeading.textContent =
      state.activeCategory === 'all'
        ? 'أبرز الأخبار الآن'
        : `قسم ${CATEGORY_LABELS[state.activeCategory]} (${filtered.length})`;
  }

  if (state.lastUpdated) {
    els.feedUpdatedText.textContent = `آخر تحديث: ${formatClock(state.lastUpdated)} • ${state.items.length} خبر مباشر`;
  }

  const okCount = state.sources.filter((s) => s.enabled && s.status?.ok).length;
  els.footerStats.textContent = `${okCount} مصدر متصل الآن • ${state.items.length} خبر محمّل • تحديث كل ${state.refreshIntervalSec} ث`;

  if (!filtered.length) {
    els.heroSection.classList.add('hidden');
    els.newsGrid.innerHTML = '';
    els.loadMoreWrap.classList.add('hidden');
    els.emptyState.classList.remove('hidden');
    if (isSavedView) {
      els.emptyTitle.textContent = 'لا توجد أخبار محفوظة بعد';
      els.emptyDesc.textContent = 'اضغط على زر "حفظ" في أي خبر للاحتفاظ به والعودة إليه لاحقاً.';
    } else {
      els.emptyTitle.textContent = 'لا توجد أخبار مطابقة';
      els.emptyDesc.textContent = 'جرّب تغيير البحث أو اختيار قسم آخر أو تفعيل المزيد من المصادر.';
    }
    return;
  }

  els.emptyState.classList.add('hidden');

  let gridItems = filtered;
  if (showHero) {
    // Prefer a lead story that has a real fetched image for maximum visual impact
    const leadIdx = filtered.findIndex((i) => i.image && /^https?:\/\//i.test(i.image));
    const chosenLeadIdx = leadIdx >= 0 && leadIdx < 6 ? leadIdx : 0;
    const lead = filtered[chosenLeadIdx];
    const rest = filtered.filter((_, idx) => idx !== chosenLeadIdx);
    const side = rest.slice(0, 4);
    gridItems = rest.slice(4);
    renderHero(lead, side);
  } else {
    els.heroSection.classList.add('hidden');
  }

  const visible = gridItems.slice(0, state.visibleCount);
  els.newsGrid.innerHTML = visible.map(renderCard).join('');

  if (gridItems.length > state.visibleCount) {
    els.loadMoreWrap.classList.remove('hidden');
    els.loadMoreBtn.textContent = `عرض المزيد (${gridItems.length - state.visibleCount} خبر متبقٍ)`;
  } else {
    els.loadMoreWrap.classList.add('hidden');
  }
}

function renderSourcesDrawer() {
  if (!state.sources.length) {
    els.sourcesList.innerHTML = '<p style="color:var(--ink-muted);text-align:center;">لا توجد مصادر.</p>';
    return;
  }
  els.sourcesList.innerHTML = state.sources
    .map((s) => {
      const st = s.status || {};
      let statusText = 'بانتظار الفحص';
      if (!s.enabled) statusText = 'متوقف مؤقتاً';
      else if (st.ok === true) statusText = `متصل • ${st.count} خبر • ${st.latencyMs}ms`;
      else if (st.ok === false) statusText = `تعذر الاتصال (${st.error || 'خطأ'})`;

      return `
        <div class="source-row">
          <div class="source-row-info">
            <div class="source-row-name">
              <span class="source-dot" style="background:${escapeHtml(s.color || '#b42318')}"></span>
              <span>${escapeHtml(s.name)}</span>
            </div>
            <div class="source-row-meta">${escapeHtml(CATEGORY_LABELS[s.category] || 'عام')} • ${escapeHtml(statusText)}</div>
          </div>
          <div class="source-row-actions">
            ${!s.builtin ? `<button type="button" class="delete-src-btn" data-delete-source="${escapeHtml(s.id)}">حذف</button>` : ''}
            <label class="switch" title="${s.enabled ? 'إيقاف المصدر' : 'تفعيل المصدر'}">
              <input type="checkbox" data-toggle-source="${escapeHtml(s.id)}" ${s.enabled ? 'checked' : ''} />
              <span class="slider"></span>
            </label>
          </div>
        </div>
      `;
    })
    .join('');
}

function findArticleById(id) {
  return state.items.find((i) => i.id === id) || state.bookmarks.find((b) => b.id === id) || null;
}

function openReader(articleId) {
  const article = findArticleById(articleId);
  if (!article) return;
  state.currentArticle = article;

  const fallback = FALLBACK_IMAGES[article.category] || FALLBACK_IMAGES.world;
  els.readerImage.src = getArticleImage(article);
  els.readerImage.alt = article.title;
  els.readerImage.onerror = () => {
    els.readerImage.onerror = null;
    els.readerImage.src = fallback;
  };
  els.readerCatBadge.textContent = CATEGORY_LABELS[article.category] || 'عالمي';
  els.readerSource.innerHTML = `<span class="source-dot" style="background:${escapeHtml(article.sourceColor || '#b42318')}"></span> ${escapeHtml(article.sourceName)}`;
  els.readerTime.textContent = `${getRelativeTime(article.publishedAt)} • ${formatFullDateTime(article.publishedAt)}`;
  els.readerTitle.textContent = article.title;
  els.readerSummary.textContent =
    article.summary || 'اضغط على الزر أدناه لقراءة تفاصيل الخبر كاملة في موقع المصدر الأصلي.';
  els.readerLink.href = article.link;
  updateReaderBookmarkBtn();

  els.readerModal.classList.remove('hidden');
  document.body.style.overflow = 'hidden';
}

function updateReaderBookmarkBtn() {
  if (!state.currentArticle) return;
  const saved = isBookmarked(state.currentArticle.id);
  els.readerBookmarkBtn.textContent = saved ? '★ إزالة من المحفوظات' : '☆ حفظ الخبر';
}

function closeReader() {
  els.readerModal.classList.add('hidden');
  document.body.style.overflow = '';
}

function openSourcesDrawer() {
  renderSourcesDrawer();
  els.sourcesDrawer.classList.remove('hidden');
  document.body.style.overflow = 'hidden';
}

function closeSourcesDrawer() {
  els.sourcesDrawer.classList.add('hidden');
  document.body.style.overflow = '';
}

const IS_STATIC_HOST = /\.github\.io$/i.test(window.location.hostname);

async function fetchNews({ showBannerIfNew = false, newIds = [], force = false } = {}) {
  try {
    let data = null;
    if (!IS_STATIC_HOST && !state.staticMode) {
      const url = force ? '/api/news?force=1' : '/api/news';
      const res = await fetch(url, { cache: 'no-store' });
      if (res.ok) {
        data = await res.json();
      } else {
        state.staticMode = true;
      }
    } else {
      state.staticMode = true;
    }

    if (state.staticMode) {
      const staticRes = await fetch(`./data/news.json?t=${Date.now()}`, { cache: 'no-store' });
      if (!staticRes.ok) throw new Error(`HTTP ${staticRes.status}`);
      data = await staticRes.json();
      data.serverless = true;
    }

    const prevIds = new Set(state.items.map((i) => i.id));
    const prevCount = state.items.length;
    state.items = Array.isArray(data.items) ? data.items : [];
    state.sources = Array.isArray(data.sources) ? data.sources : [];
    state.categoryCounts = data.categoryCounts || state.categoryCounts;
    state.lastUpdated = data.lastUpdated;

    if (data.serverless) {
      if (!state.serverless) {
        state.serverless = true;
        if (state.eventSource) {
          state.eventSource.close();
          state.eventSource = null;
        }
        els.liveStatus.classList.remove('offline');
        els.liveStatusText.textContent = 'متصل مباشر';
        startServerlessPolling();
      }
      state.nextRefreshAt = new Date(Date.now() + state.refreshIntervalSec * 1000).toISOString();
      if (prevCount > 0 && !newIds.length) {
        newIds = state.items.filter((i) => !prevIds.has(i.id)).map((i) => i.id);
      }
    } else {
      state.nextRefreshAt = data.nextRefreshAt;
      if (data.refreshIntervalSec) {
        state.refreshIntervalSec = data.refreshIntervalSec;
        els.refreshInterval.value = String(data.refreshIntervalSec);
      }
    }

    if (newIds.length) {
      for (const id of newIds) state.freshIds.add(id);
      setTimeout(() => {
        for (const id of newIds) state.freshIds.delete(id);
      }, 90_000);
    }

    updateCountsUI();
    renderSourceChips();
    renderTicker();
    renderSourcesDrawer();

    if (showBannerIfNew && prevCount > 0 && window.scrollY > 280 && newIds.length > 0) {
      state.pendingNewCount += newIds.length;
      els.newItemsText.textContent = `وصلت ${state.pendingNewCount} أخبار جديدة — اضغط للعرض`;
      els.newItemsBanner.classList.remove('hidden');
    } else {
      renderCurrentView();
      if (newIds.length > 0 && prevCount > 0) {
        showToast(`تم تحديث الأخبار (+${newIds.length} جديد)`);
      }
    }
  } catch (err) {
    console.error('Failed to fetch news:', err);
    els.liveStatus.classList.add('offline');
    els.liveStatusText.textContent = 'إعادة الاتصال…';
  }
}

function startServerlessPolling() {
  if (state.pollTimer) clearTimeout(state.pollTimer);
  const intervalMs = Math.max(15, state.refreshIntervalSec) * 1000;
  state.nextRefreshAt = new Date(Date.now() + intervalMs).toISOString();
  state.pollTimer = setTimeout(async () => {
    await fetchNews({ showBannerIfNew: true });
    startServerlessPolling();
  }, intervalMs);
}

async function triggerManualRefresh() {
  els.manualRefreshBtn.classList.add('spinning');
  els.manualRefreshBtn.disabled = true;
  try {
    if (state.staticMode || IS_STATIC_HOST) {
      await fetchNews({ force: true });
      showToast('تم فحص آخر الأخبار المحدّثة');
    } else {
      const res = await fetch('/api/refresh', { method: 'POST' });
      const data = await res.json();
      await fetchNews({ force: true });
      if (data.throttled) {
        showToast('الأخبار محدثة بالفعل منذ لحظات');
      } else if (data.newCount > 0) {
        showToast(`تم جلب ${data.newCount} أخبار جديدة`);
      } else {
        showToast('تم فحص جميع المصادر — أنت على آخر الأخبار');
      }
    }
  } catch {
    showToast('تعذر التحديث الآن، حاول مرة أخرى');
  } finally {
    els.manualRefreshBtn.classList.remove('spinning');
    els.manualRefreshBtn.disabled = false;
  }
}

function connectSSE() {
  if (state.serverless || state.staticMode || IS_STATIC_HOST) return;
  if (state.eventSource) {
    state.eventSource.close();
  }
  const es = new EventSource('/api/events');
  state.eventSource = es;

  es.addEventListener('connected', (e) => {
    els.liveStatus.classList.remove('offline');
    els.liveStatusText.textContent = 'متصل مباشر';
    try {
      const payload = JSON.parse(e.data);
      if (payload.nextRefreshAt) state.nextRefreshAt = payload.nextRefreshAt;
      if (payload.refreshIntervalSec) {
        state.refreshIntervalSec = payload.refreshIntervalSec;
        els.refreshInterval.value = String(payload.refreshIntervalSec);
      }
    } catch {
      // ignore
    }
  });

  es.addEventListener('status', (e) => {
    try {
      const payload = JSON.parse(e.data);
      if (payload.refreshing) {
        els.liveStatusText.textContent = 'جاري التحديث…';
      }
    } catch {
      // ignore
    }
  });

  es.addEventListener('update', (e) => {
    els.liveStatus.classList.remove('offline');
    els.liveStatusText.textContent = 'متصل مباشر';
    let payload = {};
    try {
      payload = JSON.parse(e.data);
    } catch {
      // ignore
    }
    if (payload.nextRefreshAt) state.nextRefreshAt = payload.nextRefreshAt;
    if (payload.refreshIntervalSec) state.refreshIntervalSec = payload.refreshIntervalSec;
    fetchNews({
      showBannerIfNew: (payload.newCount || 0) > 0,
      newIds: Array.isArray(payload.newIds) ? payload.newIds : [],
    });
  });

  es.addEventListener('settings', (e) => {
    try {
      const payload = JSON.parse(e.data);
      if (payload.refreshIntervalSec) {
        state.refreshIntervalSec = payload.refreshIntervalSec;
        els.refreshInterval.value = String(payload.refreshIntervalSec);
      }
      if (payload.nextRefreshAt) state.nextRefreshAt = payload.nextRefreshAt;
    } catch {
      // ignore
    }
  });

  es.onerror = () => {
    if (state.serverless) return;
    els.liveStatus.classList.add('offline');
    els.liveStatusText.textContent = 'إعادة الاتصال…';
  };
}

function startTimers() {
  // Countdown + progress bar + relative time updates every second
  setInterval(() => {
    if (state.nextRefreshAt) {
      const remainingMs = Date.parse(state.nextRefreshAt) - Date.now();
      const totalMs = state.refreshIntervalSec * 1000;
      const secLeft = Math.max(0, Math.ceil(remainingMs / 1000));
      els.countdownLabel.textContent = secLeft === 0 ? 'الآن…' : `${secLeft} ث`;
      const pct = Math.min(100, Math.max(0, ((totalMs - remainingMs) / totalMs) * 100));
      els.refreshProgress.style.width = `${pct}%`;
    }
  }, 1000);

  // Refresh human relative timestamps every 30s
  setInterval(() => {
    document.querySelectorAll('[data-time-iso]').forEach((el) => {
      el.textContent = getRelativeTime(el.getAttribute('data-time-iso'));
    });
  }, 30_000);
}

function bindEvents() {
  els.themeToggleBtn.addEventListener('click', () => {
    const current = document.documentElement.getAttribute('data-theme');
    applyTheme(current === 'dark' ? 'light' : 'dark');
  });

  els.manualRefreshBtn.addEventListener('click', triggerManualRefresh);

  els.refreshInterval.addEventListener('change', async () => {
    const sec = Number(els.refreshInterval.value);
    if (state.staticMode || IS_STATIC_HOST) {
      state.refreshIntervalSec = sec;
      startServerlessPolling();
      showToast(`تم ضبط التحديث التلقائي كل ${sec >= 60 ? `${sec / 60} دقيقة` : `${sec} ثانية`}`);
      return;
    }
    try {
      const res = await fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshIntervalSec: sec }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'خطأ');
      state.refreshIntervalSec = data.refreshIntervalSec;
      state.nextRefreshAt = data.nextRefreshAt;
      if (state.serverless) startServerlessPolling();
      showToast(`تم ضبط التحديث التلقائي كل ${sec >= 60 ? `${sec / 60} دقيقة` : `${sec} ثانية`}`);
    } catch (err) {
      showToast(err.message);
    }
  });

  els.brandHome.addEventListener('click', (e) => {
    e.preventDefault();
    resetFilters();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  // Category tabs
  els.categoryTabs.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-category]');
    if (!btn) return;
    state.activeCategory = btn.getAttribute('data-category');
    state.visibleCount = PAGE_SIZE;
    document.querySelectorAll('.cat-tab').forEach((t) => {
      const active = t === btn;
      t.classList.toggle('active', active);
      t.setAttribute('aria-selected', String(active));
    });
    renderCurrentView();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  // Source filter chips
  els.sourceChips.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-source-id]');
    if (!chip) return;
    state.activeSource = chip.getAttribute('data-source-id');
    state.visibleCount = PAGE_SIZE;
    renderSourceChips();
    renderCurrentView();
  });

  // Search
  els.searchInput.addEventListener('input', () => {
    state.searchQuery = els.searchInput.value;
    els.searchClearBtn.classList.toggle('hidden', !state.searchQuery);
    state.visibleCount = PAGE_SIZE;
    renderCurrentView();
  });

  els.searchClearBtn.addEventListener('click', () => {
    els.searchInput.value = '';
    state.searchQuery = '';
    els.searchClearBtn.classList.add('hidden');
    renderCurrentView();
  });

  els.resetFiltersBtn.addEventListener('click', resetFilters);

  els.loadMoreBtn.addEventListener('click', () => {
    state.visibleCount += PAGE_SIZE;
    renderCurrentView();
  });

  els.showNewItemsBtn.addEventListener('click', () => {
    state.pendingNewCount = 0;
    els.newItemsBanner.classList.add('hidden');
    renderCurrentView();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  // Open article reader or bookmark from delegated click
  document.addEventListener('click', (e) => {
    const bmBtn = e.target.closest('[data-bookmark-id]');
    if (bmBtn) {
      e.stopPropagation();
      const article = findArticleById(bmBtn.getAttribute('data-bookmark-id'));
      toggleBookmark(article);
      return;
    }

    const articleCard = e.target.closest('[data-article-id]');
    if (articleCard) {
      openReader(articleCard.getAttribute('data-article-id'));
      return;
    }

    if (e.target.closest('[data-close-reader]')) {
      closeReader();
    }
    if (e.target.closest('[data-close-sources]')) {
      closeSourcesDrawer();
    }
  });

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeReader();
      closeSourcesDrawer();
    } else if ((e.key === '/' || (e.key.toLowerCase() === 'k' && (e.ctrlKey || e.metaKey))) && document.activeElement !== els.searchInput) {
      e.preventDefault();
      els.searchInput.focus();
    }
  });

  // Reader modal actions
  els.readerBookmarkBtn.addEventListener('click', () => toggleBookmark(state.currentArticle));
  els.readerCopyBtn.addEventListener('click', async () => {
    if (!state.currentArticle) return;
    try {
      await navigator.clipboard.writeText(state.currentArticle.link);
      showToast('تم نسخ رابط الخبر');
    } catch {
      showToast('تعذر النسخ التلقائي');
    }
  });

  // Sources drawer
  els.openSourcesBtn.addEventListener('click', openSourcesDrawer);

  els.sourcesList.addEventListener('change', async (e) => {
    const toggle = e.target.closest('[data-toggle-source]');
    if (!toggle) return;
    const id = toggle.getAttribute('data-toggle-source');
    try {
      const res = await fetch(`/api/sources/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: toggle.checked }),
      });
      if (!res.ok) throw new Error('فشل تحديث المصدر');
      showToast(toggle.checked ? 'تم تفعيل المصدر' : 'تم إيقاف المصدر مؤقتاً');
      await fetchNews();
    } catch (err) {
      toggle.checked = !toggle.checked;
      showToast(err.message);
    }
  });

  els.sourcesList.addEventListener('click', async (e) => {
    const delBtn = e.target.closest('[data-delete-source]');
    if (!delBtn) return;
    const id = delBtn.getAttribute('data-delete-source');
    try {
      const res = await fetch(`/api/sources/${id}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'تعذر الحذف');
      if (state.activeSource === id) state.activeSource = 'all';
      showToast('تم حذف المصدر');
      await fetchNews();
    } catch (err) {
      showToast(err.message);
    }
  });

  els.addSourceForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = els.customSourceName.value.trim();
    const category = els.customSourceCategory.value;
    const url = els.customSourceUrl.value.trim();

    els.addSourceSubmit.disabled = true;
    els.addSourceSubmit.textContent = 'جاري التحقق…';
    els.addSourceFeedback.className = 'form-feedback hidden';

    try {
      const res = await fetch('/api/sources', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, category, url }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'تعذر إضافة المصدر');
      els.addSourceFeedback.textContent = `تمت إضافة «${name}» بنجاح (${data.foundItems} خبر جاهز)!`;
      els.addSourceFeedback.className = 'form-feedback ok';
      els.addSourceForm.reset();
      await fetchNews();
    } catch (err) {
      els.addSourceFeedback.textContent = err.message;
      els.addSourceFeedback.className = 'form-feedback err';
    } finally {
      els.addSourceSubmit.disabled = false;
      els.addSourceSubmit.textContent = 'إضافة';
    }
  });
}

function resetFilters() {
  state.activeCategory = 'all';
  state.activeSource = 'all';
  state.searchQuery = '';
  state.visibleCount = PAGE_SIZE;
  els.searchInput.value = '';
  els.searchClearBtn.classList.add('hidden');
  document.querySelectorAll('.cat-tab').forEach((t) => {
    const active = t.getAttribute('data-category') === 'all';
    t.classList.toggle('active', active);
    t.setAttribute('aria-selected', String(active));
  });
  renderSourceChips();
  renderCurrentView();
}

// Boot
initDate();
initTheme();
bindEvents();
fetchNews();
connectSSE();
startTimers();
