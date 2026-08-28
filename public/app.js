const $ = (selector) => document.querySelector(selector);
const fmt = new Intl.NumberFormat('ja-JP');
const yen = new Intl.NumberFormat('ja-JP', { style: 'currency', currency: 'JPY', maximumFractionDigits: 0 });

let token = sessionStorage.getItem('fanza_os_admin_token') || '';
$('#admin-token').value = token;

function notice(message, kind = 'success') {
  const element = $('#notice');
  element.textContent = message;
  element.className = `notice ${kind}`;
  element.hidden = false;
  clearTimeout(notice.timer);
  notice.timer = setTimeout(() => { element.hidden = true; }, 6500);
}

async function api(path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (token) headers.set('authorization', `Bearer ${token}`);
  const response = await fetch(path, { ...options, headers });
  const type = response.headers.get('content-type') || '';
  const data = type.includes('json') ? await response.json() : await response.blob();
  if (!response.ok) throw new Error(data?.error || `HTTP ${response.status}`);
  return { data, response };
}

const pill = (value) => `<span class="pill ${String(value).toLowerCase()}">${value}</span>`;

function renderDashboard(data) {
  const m = data.metrics;
  $('#metric-impressions').textContent = fmt.format(m.impressions);
  $('#metric-ctr').textContent = `${(m.ctr * 100).toFixed(2)}%`;
  $('#metric-clicks').textContent = `クリック ${fmt.format(m.clicks)}`;
  $('#metric-cvr').textContent = `${(m.cvr * 100).toFixed(2)}%`;
  $('#metric-orders').textContent = `注文 ${fmt.format(m.orders)}`;
  $('#metric-epc').textContent = yen.format(m.epc);
  $('#metric-revenue').textContent = `報酬 ${yen.format(m.revenue)}`;
  $('#last-updated').textContent = `UPDATED ${new Date(data.generatedAt).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })}`;
  $('#niche-rows').innerHTML = data.niches.length ? data.niches.map((niche, index) => `
    <tr>
      <td>${String(index + 1).padStart(2, '0')}</td>
      <td class="niche-name">${escapeHtml(niche.name)}</td>
      <td><span class="score-bar"><i style="--score:${niche.score}%"></i>${niche.score.toFixed(1)}</span></td>
      <td>${pill(niche.decision)}</td>
      <td>${fmt.format(niche.clicks)}</td>
      <td>${fmt.format(niche.orders)}</td>
      <td>${yen.format(niche.epc)}</td>
      <td>${Math.round(niche.confidence * 100)}%</td>
    </tr>`).join('') : '<tr><td colspan="8" class="empty">ニッチデータはまだありません。</td></tr>';
}

function renderStudio(experiments) {
  $('#studio-count').textContent = `${experiments.length} experiments`;
  $('#studio-list').innerHTML = experiments.length ? experiments.slice(0, 6).map((item) => `
    <article class="studio-item"><div><h3>${escapeHtml(item.title)}</h3><p>VIEWS ${fmt.format(item.gallery_views)} · FOLLOWS ${fmt.format(item.follows)} · CLICKS ${fmt.format(item.product_clicks)}</p></div>${pill(item.decision)}</article>
  `).join('') : '<p class="empty">実験データはまだありません。</p>';
}

function escapeHtml(value) {
  const element = document.createElement('span');
  element.textContent = String(value ?? '');
  return element.innerHTML;
}

async function refresh() {
  $('#refresh').disabled = true;
  try {
    const [{ data: dashboard }, { data: studio }] = await Promise.all([api('/api/dashboard'), api('/api/studio')]);
    renderDashboard(dashboard);
    renderStudio(studio.experiments);
  } catch (error) {
    notice(`読み込みに失敗しました: ${error.message}`, 'error');
  } finally {
    $('#refresh').disabled = false;
  }
}

$('#refresh').addEventListener('click', refresh);
$('#save-token').addEventListener('click', () => {
  token = $('#admin-token').value.trim();
  if (token) sessionStorage.setItem('fanza_os_admin_token', token);
  else sessionStorage.removeItem('fanza_os_admin_token');
  notice(token ? '管理トークンをこのタブで使用します。' : '管理トークンを消去しました。');
});

$('#import-csv').addEventListener('click', async () => {
  const file = $('#csv-file').files[0];
  if (!file) return notice('CSVファイルを選択してください。', 'error');
  try {
    const text = await file.text();
    const { data } = await api('/api/import/kpi', { method: 'POST', headers: { 'content-type': 'text/csv; charset=utf-8', 'x-filename': file.name }, body: text });
    notice(`${data.imported}行を取り込みました。`);
    await refresh();
  } catch (error) { notice(error.message, 'error'); }
});

$('#sync-dmm').addEventListener('click', async () => {
  const keyword = $('#dmm-keyword').value.trim();
  try {
    const { data } = await api('/api/sync/dmm', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ keyword }) });
    notice(`${data.imported}商品を同期しました。`);
    await refresh();
  } catch (error) { notice(error.message, 'error'); }
});

$('#studio-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const payload = Object.fromEntries(form);
  for (const key of ['galleryViews', 'profileVisits', 'follows', 'productClicks']) payload[key] = Number(payload[key]);
  payload.complianceOk = form.has('complianceOk');
  try {
    const { data } = await api('/api/studio', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
    notice(`Studio Gate: ${data.decision}`);
    event.currentTarget.reset();
    await refresh();
  } catch (error) { notice(error.message, 'error'); }
});

$('#export-obsidian').addEventListener('click', async () => {
  try {
    const { data, response } = await api('/api/export/obsidian');
    const url = URL.createObjectURL(data);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = response.headers.get('content-disposition')?.match(/filename="([^"]+)"/)?.[1] || 'fanza-os-report.md';
    anchor.click();
    URL.revokeObjectURL(url);
    notice('Obsidian用Markdownを出力しました。');
  } catch (error) { notice(error.message, 'error'); }
});

refresh();
