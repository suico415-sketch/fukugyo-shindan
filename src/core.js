const clamp = (value, min = 0, max = 100) => Math.min(max, Math.max(min, Number(value) || 0));

export function metrics(row = {}) {
  const impressions = Math.max(0, Number(row.impressions) || 0);
  const clicks = Math.max(0, Number(row.clicks) || 0);
  const orders = Math.max(0, Number(row.orders) || 0);
  const revenue = Math.max(0, Number(row.revenue) || 0);
  const returningVisits = Math.max(0, Number(row.returning_visits ?? row.returningVisits) || 0);
  return {
    impressions,
    clicks,
    orders,
    revenue,
    returningVisits,
    ctr: impressions ? clicks / impressions : 0,
    cvr: clicks ? orders / clicks : 0,
    epc: clicks ? revenue / clicks : 0,
    revisitRate: impressions ? returningVisits / impressions : 0,
  };
}

export function opportunityScore(niche = {}) {
  const raw =
    clamp(niche.demand) * 0.25 +
    clamp(niche.intent) * 0.25 +
    (100 - clamp(niche.competition)) * 0.15 +
    clamp(niche.economy) * 0.20 +
    clamp(niche.revisit) * 0.15;
  const confidence = Math.min(1, Math.max(0, Number(niche.confidence) || 0));
  return Math.round((50 + (raw - 50) * (0.35 + confidence * 0.65)) * 10) / 10;
}

export function nicheDecision(row = {}, portfolioMedianEpc = 0) {
  const kpi = metrics(row);
  if (kpi.clicks >= 100 && portfolioMedianEpc > 0 && kpi.epc < portfolioMedianEpc * 0.7) return 'PAUSE';
  if (kpi.orders >= 5 && (portfolioMedianEpc === 0 || kpi.epc >= portfolioMedianEpc * 1.2)) return 'SCALE';
  if (kpi.clicks >= 30 || kpi.orders >= 2) return 'TEST';
  if (kpi.clicks >= 10) return 'WATCH';
  return 'EXPLORE';
}

export function studioDecision(experiment = {}) {
  if (!Boolean(experiment.compliance_ok ?? experiment.complianceOk)) return 'BLOCKED';
  const views = Number(experiment.gallery_views ?? experiment.galleryViews) || 0;
  const follows = Number(experiment.follows) || 0;
  const clicks = Number(experiment.product_clicks ?? experiment.productClicks) || 0;
  if (views >= 300 && follows >= 10 && clicks >= 50) return 'PROMOTE';
  if (views >= 150 || follows >= 5 || clicks >= 20) return 'ITERATE';
  return 'COLLECT';
}

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const source = String(text || '').replace(/^\uFEFF/, '');
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (char === '"' && quoted && source[index + 1] === '"') {
      cell += '"';
      index += 1;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (char === ',' && !quoted) {
      row.push(cell.trim());
      cell = '';
    } else if ((char === '\n' || char === '\r') && !quoted) {
      if (char === '\r' && source[index + 1] === '\n') index += 1;
      row.push(cell.trim());
      if (row.some(Boolean)) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += char;
    }
  }
  row.push(cell.trim());
  if (row.some(Boolean)) rows.push(row);
  if (rows.length < 2) return [];
  const headers = rows.shift().map((header) => header.trim());
  return rows.map((values) => Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ''])));
}

const aliases = {
  day: ['day', 'date', '日付', '発生日'],
  niche: ['niche', 'genre', 'ニッチ', 'ジャンル', 'サービス'],
  impressions: ['impressions', 'views', '表示数', 'インプレッション'],
  clicks: ['clicks', 'クリック数', '商品クリック'],
  orders: ['orders', 'sales', '注文件数', '成果件数', '件数'],
  revenue: ['revenue', 'reward', '報酬', '報酬額', '売上'],
  returningVisits: ['returning_visits', 'returningVisits', '再訪数', 'リピーター'],
};

const pick = (row, keys) => {
  for (const key of keys) if (row[key] !== undefined && row[key] !== '') return row[key];
  return '';
};

export function normalizeKpiRow(row) {
  const today = new Date().toISOString().slice(0, 10);
  const numeric = (value) => Number(String(value || '0').replace(/[¥￥,円\s]/g, '')) || 0;
  return {
    day: String(pick(row, aliases.day) || today).replaceAll('/', '-'),
    niche: String(pick(row, aliases.niche) || '未分類').trim(),
    impressions: numeric(pick(row, aliases.impressions)),
    clicks: numeric(pick(row, aliases.clicks)),
    orders: numeric(pick(row, aliases.orders)),
    revenue: numeric(pick(row, aliases.revenue)),
    returningVisits: numeric(pick(row, aliases.returningVisits)),
  };
}

export function median(values) {
  const sorted = values.map(Number).filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return 0;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}
