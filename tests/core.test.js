import test from 'node:test';
import assert from 'node:assert/strict';
import { median, metrics, nicheDecision, normalizeKpiRow, opportunityScore, parseCsv, studioDecision } from '../src/core.js';

test('metrics calculates CTR, CVR, EPC and revisit rate', () => {
  assert.deepEqual(metrics({ impressions: 1000, clicks: 100, orders: 5, revenue: 2500, returning_visits: 120 }), {
    impressions: 1000, clicks: 100, orders: 5, revenue: 2500, returningVisits: 120,
    ctr: 0.1, cvr: 0.05, epc: 25, revisitRate: 0.12,
  });
});

test('metrics avoids division by zero', () => assert.equal(metrics({}).epc, 0));

test('opportunity score shrinks uncertain scores toward 50', () => {
  const base = { demand: 100, intent: 100, competition: 0, economy: 100, revisit: 100 };
  assert.ok(opportunityScore({ ...base, confidence: 1 }) > opportunityScore({ ...base, confidence: 0 }));
});

test('niche decision pauses inefficient mature niche', () => {
  assert.equal(nicheDecision({ clicks: 100, revenue: 30 }, 1), 'PAUSE');
});

test('niche decision scales proven niche', () => {
  assert.equal(nicheDecision({ clicks: 100, orders: 5, revenue: 240 }, 1.5), 'SCALE');
});

test('studio gate blocks non-compliant experiment', () => {
  assert.equal(studioDecision({ galleryViews: 1000, follows: 50, productClicks: 100, complianceOk: false }), 'BLOCKED');
});

test('studio gate promotes sufficiently proven experiment', () => {
  assert.equal(studioDecision({ galleryViews: 300, follows: 10, productClicks: 50, complianceOk: true }), 'PROMOTE');
});

test('CSV parser handles Japanese headers, commas and quoted cells', () => {
  const rows = parseCsv('日付,ジャンル,表示数,クリック数,注文件数,報酬額\n2026/08/28,"初心者,比較",1,000,5,2500');
  assert.equal(rows[0]['ジャンル'], '初心者,比較');
  const normalized = normalizeKpiRow({ 日付: '2026/08/28', ジャンル: '初心者', 表示数: '1,000', クリック数: '50', 注文件数: '2', 報酬額: '￥1,500' });
  assert.equal(normalized.day, '2026-08-28');
  assert.equal(normalized.revenue, 1500);
});

test('median works for even and odd arrays', () => {
  assert.equal(median([1, 5, 3]), 3);
  assert.equal(median([1, 3, 5, 7]), 4);
});
