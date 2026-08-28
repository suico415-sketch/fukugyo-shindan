import { median, metrics, nicheDecision, normalizeKpiRow, opportunityScore, parseCsv, studioDecision } from './core.js';

const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
});

const error = (message, status = 400, detail) => json({ ok: false, error: message, ...(detail ? { detail } : {}) }, status);
const slugify = (value) => String(value || 'uncategorized').normalize('NFKC').trim().toLowerCase()
  .replace(/[^a-z0-9\u3040-\u30ff\u3400-\u9fff]+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'uncategorized';

function safeEqual(left, right) {
  const a = String(left || '');
  const b = String(right || '');
  if (!a || a.length !== b.length) return false;
  let mismatch = 0;
  for (let index = 0; index < a.length; index += 1) mismatch |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return mismatch === 0;
}

function authorized(request, env) {
  if (!env.ADMIN_TOKEN) return false;
  const header = request.headers.get('authorization') || '';
  return safeEqual(header.replace(/^Bearer\s+/i, ''), env.ADMIN_TOKEN);
}

async function audit(env, action, detail = '') {
  await env.DB.prepare('INSERT INTO audit_log (action, detail) VALUES (?, ?)').bind(action, String(detail).slice(0, 2000)).run();
}

async function sha256(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function dashboard(env) {
  const totals = await env.DB.prepare(`
    SELECT COALESCE(SUM(impressions), 0) impressions,
           COALESCE(SUM(clicks), 0) clicks,
           COALESCE(SUM(orders), 0) orders,
           COALESCE(SUM(revenue), 0) revenue,
           COALESCE(SUM(returning_visits), 0) returning_visits
    FROM kpi_daily WHERE day >= date('now', '-30 days')
  `).first();
  const productCount = await env.DB.prepare('SELECT COUNT(*) count FROM products').first();
  const experimentCount = await env.DB.prepare('SELECT COUNT(*) count FROM studio_experiments').first();
  const nicheRows = await env.DB.prepare(`
    SELECT n.*,
           COALESCE(SUM(k.impressions), 0) impressions,
           COALESCE(SUM(k.clicks), 0) clicks,
           COALESCE(SUM(k.orders), 0) orders,
           COALESCE(SUM(k.revenue), 0) revenue,
           COALESCE(SUM(k.returning_visits), 0) returning_visits
    FROM niches n LEFT JOIN kpi_daily k ON k.niche_id = n.id AND k.day >= date('now', '-30 days')
    GROUP BY n.id ORDER BY n.updated_at DESC
  `).all();
  const enriched = nicheRows.results.map((row) => ({ ...row, score: opportunityScore(row), ...metrics(row) }));
  const portfolioMedianEpc = median(enriched.filter((row) => row.clicks > 0).map((row) => row.epc));
  enriched.forEach((row) => { row.decision = nicheDecision(row, portfolioMedianEpc); });
  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    metrics: metrics(totals || {}),
    productCount: Number(productCount?.count || 0),
    experimentCount: Number(experimentCount?.count || 0),
    portfolioMedianEpc,
    niches: enriched.sort((a, b) => b.score - a.score),
  };
}

async function ensureNiche(env, name) {
  const slug = slugify(name);
  const existing = await env.DB.prepare('SELECT id FROM niches WHERE name = ? OR slug = ? ORDER BY confidence DESC LIMIT 1')
    .bind(name, slug).first('id');
  if (existing) return existing;
  await env.DB.prepare('INSERT OR IGNORE INTO niches (slug, name) VALUES (?, ?)').bind(slug, name).run();
  return env.DB.prepare('SELECT id FROM niches WHERE slug = ?').bind(slug).first('id');
}

async function importKpi(request, env) {
  const raw = await request.text();
  if (!raw.trim()) return error('CSVが空です。');
  const hash = await sha256(raw);
  const existing = await env.DB.prepare('SELECT id FROM imports WHERE sha256 = ?').bind(hash).first();
  if (existing) return error('このCSVは取り込み済みです。', 409);
  const parsed = parseCsv(raw).map(normalizeKpiRow);
  if (!parsed.length) return error('ヘッダーと1行以上のデータを含むCSVが必要です。');
  if (parsed.length > 5000) return error('1回の上限は5,000行です。', 413);
  for (const row of parsed) {
    const nicheId = await ensureNiche(env, row.niche);
    await env.DB.prepare(`
      INSERT INTO kpi_daily (day, niche_id, impressions, clicks, orders, revenue, returning_visits, source)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'csv')
      ON CONFLICT(day, niche_id, source) DO UPDATE SET
        impressions = excluded.impressions, clicks = excluded.clicks, orders = excluded.orders,
        revenue = excluded.revenue, returning_visits = excluded.returning_visits, updated_at = CURRENT_TIMESTAMP
    `).bind(row.day, nicheId, row.impressions, row.clicks, row.orders, row.revenue, row.returningVisits).run();
  }
  await env.DB.prepare('INSERT INTO imports (sha256, filename, row_count) VALUES (?, ?, ?)')
    .bind(hash, request.headers.get('x-filename') || 'report.csv', parsed.length).run();
  await audit(env, 'KPI_CSV_IMPORTED', `${parsed.length} rows; ${hash.slice(0, 12)}`);
  return json({ ok: true, imported: parsed.length, sha256: hash });
}

async function syncDmm(request, env) {
  if (!env.DMM_API_ID || !env.DMM_AFFILIATE_ID) return error('DMM API ID / アフィリエイトIDが未設定です。', 503);
  const body = await request.json().catch(() => ({}));
  const keyword = String(body.keyword || '').trim();
  const service = String(body.service || 'digital').trim();
  const floor = String(body.floor || 'videoa').trim();
  const url = new URL('https://api.dmm.com/affiliate/v3/ItemList');
  Object.entries({
    api_id: env.DMM_API_ID,
    affiliate_id: env.DMM_AFFILIATE_ID,
    site: 'FANZA',
    service,
    floor,
    hits: '100',
    sort: 'rank',
    output: 'json',
    ...(keyword ? { keyword } : {}),
  }).forEach(([key, value]) => url.searchParams.set(key, value));
  const response = await fetch(url, { headers: { 'user-agent': 'FANZA-Affiliate-OS/1.0' } });
  if (!response.ok) return error('DMM WebサービスAPIから取得できませんでした。', 502, `HTTP ${response.status}`);
  const payload = await response.json();
  const items = payload?.result?.items || [];
  const nicheId = await ensureNiche(env, keyword || `${service}/${floor}`);
  for (const item of items) {
    const price = Number(item?.prices?.price || item?.prices?.deliveries?.delivery?.[0]?.price || 0);
    await env.DB.prepare(`
      INSERT INTO products (id, niche_id, title, content_id, service, floor, price, affiliate_url, public_url, image_url, review_count, review_average, source_updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET niche_id=excluded.niche_id, title=excluded.title, price=excluded.price,
        affiliate_url=excluded.affiliate_url, public_url=excluded.public_url, image_url=excluded.image_url,
        review_count=excluded.review_count, review_average=excluded.review_average,
        source_updated_at=excluded.source_updated_at, updated_at=CURRENT_TIMESTAMP
    `).bind(
      String(item.content_id || item.product_id), nicheId, String(item.title || '名称未取得'), item.content_id || null,
      service, floor, price, String(item.affiliateURL || item.URL || ''), item.URL || null,
      item?.imageURL?.large || item?.imageURL?.list || null, Number(item?.review?.count || 0),
      Number(item?.review?.average || 0), item.date || null,
    ).run();
  }
  await audit(env, 'DMM_SYNC', `${service}/${floor}; keyword=${keyword}; items=${items.length}`);
  return json({ ok: true, imported: items.length, total: Number(payload?.result?.total_count || items.length) });
}

async function recordStudio(request, env) {
  const body = await request.json();
  const required = ['title', 'galleryViews', 'profileVisits', 'follows', 'productClicks'];
  if (required.some((key) => body[key] === undefined)) return error('Studio実験の必須項目が不足しています。');
  const decision = studioDecision({ ...body, complianceOk: Boolean(body.complianceOk) });
  const nicheId = body.niche ? await ensureNiche(env, String(body.niche)) : null;
  const result = await env.DB.prepare(`
    INSERT INTO studio_experiments
      (title, niche_id, gallery_views, profile_visits, follows, product_clicks, compliance_ok, decision, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(String(body.title).slice(0, 200), nicheId, Number(body.galleryViews) || 0,
    Number(body.profileVisits) || 0, Number(body.follows) || 0, Number(body.productClicks) || 0,
    body.complianceOk ? 1 : 0, decision, String(body.notes || '').slice(0, 2000)).run();
  await audit(env, 'STUDIO_RECORDED', `${result.meta.last_row_id}; ${decision}`);
  return json({ ok: true, id: result.meta.last_row_id, decision }, 201);
}

async function exportObsidian(env) {
  const data = await dashboard(env);
  const experiments = await env.DB.prepare(`
    SELECT s.*, n.name niche_name FROM studio_experiments s
    LEFT JOIN niches n ON n.id = s.niche_id ORDER BY s.updated_at DESC LIMIT 20
  `).all();
  const lines = [
    '---', 'type: fanza-affiliate-os-report', `generated_at: ${data.generatedAt}`, '---', '',
    '# FANZA Affiliate OS — 現在地', '',
    `- 表示: ${data.metrics.impressions.toLocaleString('ja-JP')}`,
    `- クリック: ${data.metrics.clicks.toLocaleString('ja-JP')}（CTR ${(data.metrics.ctr * 100).toFixed(2)}%）`,
    `- 注文: ${data.metrics.orders.toLocaleString('ja-JP')}（CVR ${(data.metrics.cvr * 100).toFixed(2)}%）`,
    `- 報酬: ¥${Math.round(data.metrics.revenue).toLocaleString('ja-JP')}（EPC ¥${data.metrics.epc.toFixed(2)}）`,
    '', '## ニッチ順位', '',
    '| 順位 | ニッチ | Score | 判断 | Clicks | Orders | EPC |',
    '|---:|---|---:|---|---:|---:|---:|',
    ...data.niches.map((niche, index) => `| ${index + 1} | ${niche.name} | ${niche.score} | ${niche.decision} | ${niche.clicks} | ${niche.orders} | ¥${niche.epc.toFixed(2)} |`),
    '', '## Studio Gate', '',
    ...(experiments.results.length ? experiments.results.map((item) => `- **${item.title}** — ${item.decision} / Views ${item.gallery_views} / Follows ${item.follows} / Clicks ${item.product_clicks}`) : ['- 実験データなし']),
    '', '## コンプライアンス確認', '',
    '- [ ] 広告であることを明瞭に表示',
    '- [ ] 商品紹介文・レビューを転載していない',
    '- [ ] 画像加工は権利と規約の範囲内',
    '- [ ] 成人向け表示・ラベルを適切に設定',
    '- [ ] 未成年・未成年に見える対象、実在人物模倣、既存IPコピーを扱っていない',
    '- [ ] 自動公開前に人間が最終確認',
  ];
  return new Response(lines.join('\n'), {
    headers: {
      'content-type': 'text/markdown; charset=utf-8',
      'content-disposition': `attachment; filename="fanza-os-${new Date().toISOString().slice(0, 10)}.md"`,
      'cache-control': 'no-store',
    },
  });
}

async function redirectProduct(request, env, id) {
  const product = await env.DB.prepare('SELECT id, niche_id, affiliate_url FROM products WHERE id = ?').bind(id).first();
  if (!product?.affiliate_url) return error('商品が見つかりません。', 404);
  const visitor = request.headers.get('cf-connecting-ip') || request.headers.get('user-agent') || 'unknown';
  const visitorHash = (await sha256(visitor)).slice(0, 24);
  await env.DB.prepare(`INSERT INTO events (type, product_id, niche_id, referrer, visitor_hash) VALUES ('product_click', ?, ?, ?, ?)`)
    .bind(product.id, product.niche_id, request.headers.get('referer') || null, visitorHash).run();
  return Response.redirect(product.affiliate_url, 302);
}

function siteOrigin(request, env) {
  return String(env.SITE_URL || new URL(request.url).origin).replace(/\/$/, '');
}

async function serveHtml(request, env, pathname) {
  const origin = siteOrigin(request, env);
  const assetUrl = new URL(pathname, request.url);
  const asset = await env.ASSETS.fetch(new Request(assetUrl, request));
  const html = (await asset.text()).replaceAll('https://__SITE_URL__', origin);
  return new Response(html, { headers: { ...Object.fromEntries(asset.headers), 'content-type': 'text/html; charset=utf-8' } });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    try {
      if ((path === '/' || path === '/index.html') && request.method === 'GET') return serveHtml(request, env, '/');
      if ((path === '/policy' || path === '/policy.html') && request.method === 'GET') return serveHtml(request, env, '/policy');
      if (path === '/robots.txt' && request.method === 'GET') {
        const origin = siteOrigin(request, env);
        return new Response(`User-agent: *\nAllow: /\nDisallow: /app.html\nDisallow: /api/\nSitemap: ${origin}/sitemap.xml\n`, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
      }
      if (path === '/sitemap.xml' && request.method === 'GET') {
        const origin = siteOrigin(request, env);
        return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${origin}/</loc><lastmod>2026-08-28</lastmod></url><url><loc>${origin}/policy</loc><lastmod>2026-08-28</lastmod></url></urlset>`, { headers: { 'content-type': 'application/xml; charset=utf-8' } });
      }
      if (path === '/api/health' && request.method === 'GET') {
        const result = await env.DB.prepare('SELECT 1 ok').first();
        return json({ ok: result?.ok === 1, service: 'FANZA Affiliate OS', version: '1.0.0', database: 'D1' });
      }
      if (path === '/api/dashboard' && request.method === 'GET') return json(await dashboard(env));
      if (path === '/api/studio' && request.method === 'GET') {
        const result = await env.DB.prepare('SELECT * FROM studio_experiments ORDER BY updated_at DESC LIMIT 50').all();
        return json({ ok: true, experiments: result.results });
      }
      if (path.startsWith('/go/') && request.method === 'GET') return redirectProduct(request, env, decodeURIComponent(path.slice(4)));

      const protectedRoute = path.startsWith('/api/import/') || path.startsWith('/api/sync/') || path === '/api/studio' || path === '/api/export/obsidian';
      if (protectedRoute && !env.ADMIN_TOKEN) return error('管理トークンがCloudflareに未設定です。', 503);
      if (protectedRoute && !authorized(request, env)) return error('管理トークンが正しくありません。', 401);
      if (path === '/api/import/kpi' && request.method === 'POST') return importKpi(request, env);
      if (path === '/api/sync/dmm' && request.method === 'POST') return syncDmm(request, env);
      if (path === '/api/studio' && request.method === 'POST') return recordStudio(request, env);
      if (path === '/api/export/obsidian' && request.method === 'GET') return exportObsidian(env);
      if (path.startsWith('/api/')) return error('APIが見つかりません。', 404);
      return env.ASSETS.fetch(request);
    } catch (cause) {
      console.error(cause);
      return error('サーバー処理に失敗しました。', 500, cause instanceof Error ? cause.message : String(cause));
    }
  },
};
