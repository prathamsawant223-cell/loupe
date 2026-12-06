import 'dotenv/config';
import express from 'express';
const app = express(), E = process.env, UA = 'Loupe/1.0 (self-hosted image search)';
app.use(express.static('public'));

// ---- tiny cache + per-IP rate limit (swap for Redis in production) ----
const cache = new Map(), TTL = 10 * 60e3, hits = new Map();
app.use('/api', (req, res, next) => {
  const k = req.ip, now = Date.now(), h = (hits.get(k) || []).filter(t => now - t < 60e3);
  if (h.length >= 90) return res.status(429).json({ error: 'Too many requests. Wait a minute.' });
  h.push(now); hits.set(k, h); next();
});

const ext = u => ((u || '').split('?')[0].split('.').pop() || '').toLowerCase().replace('jpeg', 'jpg');
const host = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
const J = async (url, opt = {}) => {
  const r = await fetch(url, { ...opt, headers: { 'User-Agent': UA, ...opt.headers }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(r.status === 429 ? 'rate limited' : 'HTTP ' + r.status);
  return r.json();
};
const MOD = { wallpaper: 'wallpaper hd', illustration: 'illustration', png: 'transparent background png', vector: 'vector', gif: 'animated gif', anime: 'anime' };
const OPENVERSE_CAT = { photo: 'photograph', illustration: 'illustration', vector: 'illustration' };
const MINSIZE = { low: 0, medium: 640, hd: 1280, fhd: 1920, '4k': 3840, '8k': 7680 };
const BLOCK = /\b(child|children|kid|kids|minor|underage|teen|teens|teenage|loli|lolita|shota|preteen|schoolgirl|schoolboy|young girl|young boy|toddler|infant|baby|cp|rape|nonconsensual|revenge porn|leaked)\b/i;

// ---- providers: each returns normalized items [{id,title,thumb,full,w,h,page,source,provider,license,fmt}] ----
const providers = {
  serper: {
    on: () => !!E.SERPER_API_KEY,
    async run(p) {
      const q = [p.q, MOD[p.cat], p.domain && 'site:' + p.domain].filter(Boolean).join(' ');
      const r = await fetch('https://google.serper.dev/images', { method: 'POST', signal: AbortSignal.timeout(8000),
        headers: { 'X-API-KEY': E.SERPER_API_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ q, page: p.page, num: 40 }) });
      if (!r.ok) throw new Error(r.status === 403 ? 'key invalid or credits over' : 'HTTP ' + r.status);
      const d = await r.json();
      return (d.images || []).map(x => ({ title: x.title, thumb: x.thumbnailUrl, full: x.imageUrl, w: x.imageWidth, h: x.imageHeight,
        page: x.link, source: x.domain || x.source }));
    }
  },
  brave: {
    on: () => !!E.BRAVE_API_KEY,
    async run(p) {
      const q = [p.q, MOD[p.cat], p.domain && 'site:' + p.domain].filter(Boolean).join(' ');
      const d = await J(`https://api.search.brave.com/res/v1/images/search?` + new URLSearchParams({
        q, count: 50, offset: p.page - 1, safesearch: p.safe === 'off' ? 'off' : 'strict' }),
        { headers: { 'X-Subscription-Token': E.BRAVE_API_KEY, Accept: 'application/json' } });
      return (d.results || []).map(r => ({
        title: r.title, thumb: r.thumbnail?.src, full: r.properties?.url || r.thumbnail?.src,
        w: r.properties?.width, h: r.properties?.height, page: r.url, source: r.source || host(r.url) }));
    }
  },
  openverse: {
    on: () => true,
    async run(p) {
      const a = { q: p.q + (p.cat === 'png' ? ' png' : ''), page: p.page, page_size: 40 };
      if (OPENVERSE_CAT[p.cat]) a.category = OPENVERSE_CAT[p.cat];
      if (p.cat === 'gif') a.extension = 'gif';
      if (p.orient) a.aspect_ratio = { landscape: 'wide', portrait: 'tall', square: 'square' }[p.orient];
      if (p.license === 'commercial') a.license_type = 'commercial';
      const d = await J('https://api.openverse.org/v1/images/?' + new URLSearchParams(a));
      return (d.results || []).map(r => ({
        title: r.title, thumb: r.thumbnail || r.url, full: r.url, w: r.width, h: r.height,
        page: r.foreign_landing_url, source: r.source || host(r.foreign_landing_url),
        license: (r.license || '').toUpperCase() + (r.license_version ? ' ' + r.license_version : '') }));
    }
  },
  commons: {
    on: () => true,
    async run(p) {
      const d = await J('https://commons.wikimedia.org/w/api.php?' + new URLSearchParams({
        action: 'query', format: 'json', generator: 'search', gsrnamespace: 6, gsrsearch: p.q + ' filetype:bitmap',
        gsrlimit: 30, gsroffset: (p.page - 1) * 30, prop: 'imageinfo', iiprop: 'url|size|mime', iiurlwidth: 500 }));
      return Object.values(d.query?.pages || {}).filter(x => x.imageinfo?.[0]).map(x => {
        const i = x.imageinfo[0];
        return { title: x.title.replace(/^File:/, '').replace(/\.\w+$/, ''), thumb: i.thumburl, full: i.url, w: i.width, h: i.height,
          page: i.descriptionurl, source: 'commons.wikimedia.org', license: 'See page' };
      });
    }
  },
  pixabay: {
    on: () => !!E.PIXABAY_API_KEY,
    async run(p) {
      const a = { key: E.PIXABAY_API_KEY, q: p.q, page: p.page, per_page: 40, safesearch: 'true', min_width: MINSIZE[p.size] || 0,
        order: p.sort === 'new' ? 'latest' : 'popular' };
      const t = { photo: 'photo', illustration: 'illustration', vector: 'vector' }[p.cat]; if (t) a.image_type = t;
      if (p.orient === 'landscape') a.orientation = 'horizontal'; if (p.orient === 'portrait') a.orientation = 'vertical';
      if (p.color) a.colors = p.color;
      const d = await J('https://pixabay.com/api/?' + new URLSearchParams(a));
      return (d.hits || []).map(r => ({ title: r.tags, thumb: r.webformatURL, full: r.largeImageURL, w: r.imageWidth, h: r.imageHeight,
        page: r.pageURL, source: 'pixabay.com', license: 'Pixabay License' }));
    }
  }
};

app.get('/api/search', async (req, res) => {
  const p = { q: String(req.query.q || '').trim().slice(0, 200), page: Math.max(1, +req.query.page || 1), cat: req.query.cat || 'all',
    orient: req.query.orient || '', color: req.query.color || '', license: req.query.license || '', domain: (req.query.domain || '').replace(/[^\w.-]/g, ''),
    safe: req.query.safe || 'strict', size: req.query.size || '', fmt: req.query.fmt || '', sort: req.query.sort || '' };
  if (!p.q) return res.json({ items: [], hasMore: false, providers: {} });
  const adult = p.cat === 'adult';
  if (adult && req.query.adult !== '1') return res.status(403).json({ error: '18+ confirmation required.' });
  if (adult && BLOCK.test(p.q)) return res.status(400).json({ error: 'This search is not allowed.' });
  const key = JSON.stringify(p), hit = cache.get(key);
  if (hit && Date.now() - hit.t < TTL) return res.json(hit.v);

  const names = adult ? ['brave'] : Object.keys(providers);
  const status = {}, lists = await Promise.all(names.map(async n => {
    const pr = providers[n];
    if (!pr.on()) { status[n] = 'no API key'; return []; }
    if (p.domain && n !== 'brave' && n !== 'serper') { status[n] = 'skipped (domain filter)'; return []; }
    try { const r = (await pr.run(p)).filter(x => x.thumb && x.full).map(x => ({ ...x, provider: n })); status[n] = 'ok'; return r; }
    catch (e) { status[n] = e.message; return []; }
  }));
  // interleave providers, then filter + de-duplicate
  const seen = new Set(), out = [], max = Math.max(...lists.map(l => l.length), 0);
  for (let i = 0; i < max; i++) for (const l of lists) { const x = l[i]; if (!x) continue;
    const k = x.full.split('?')[0].toLowerCase() + '|' + (x.title || '').toLowerCase().slice(0, 40);
    if (seen.has(k)) continue; seen.add(k);
    x.fmt = ext(x.full); x.id = x.provider + ':' + Buffer.from(x.full).toString('base64url').slice(-24);
    if (p.fmt && x.fmt !== p.fmt && !(p.fmt === 'webp' && x.fmt === 'webp')) continue;
    if (p.size && x.w && x.w < MINSIZE[p.size]) continue;
    if (p.orient && x.w && x.h) { const o = x.w > x.h * 1.05 ? 'landscape' : x.h > x.w * 1.05 ? 'portrait' : 'square'; if (o !== p.orient) continue; }
    if (p.license === 'free' && (x.provider === 'brave' || x.provider === 'serper')) continue; // Brave results carry no license data
    out.push(x); }
  const v = { items: out, page: p.page, hasMore: out.length > 0 && p.page < 10, providers: status };
  if (Object.values(status).some(s => s === 'ok')) cache.set(key, { t: Date.now(), v });
  res.json(v);
});

app.get('/api/suggest', async (req, res) => {
  try { const d = await J('https://en.wikipedia.org/w/api.php?' + new URLSearchParams({ action: 'opensearch', search: String(req.query.q || ''), limit: 6, format: 'json' })); res.json(d[1] || []); }
  catch { res.json([]); }
});

// file size / type of the original (server-side to avoid CORS); blocks private hosts
app.get('/api/head', async (req, res) => {
  try {
    const u = new URL(String(req.query.url));
    if (!/^https?:$/.test(u.protocol) || /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.|\[)/.test(u.hostname)) throw 0;
    const r = await fetch(u, { method: 'HEAD', redirect: 'follow', headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(5000) });
    res.json({ size: +r.headers.get('content-length') || null, type: r.headers.get('content-type') });
  } catch { res.json({}); }
});

app.listen(E.PORT || 3000, () => console.log('Loupe running on http://localhost:' + (E.PORT || 3000)));
