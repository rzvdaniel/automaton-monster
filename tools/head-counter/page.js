const $ = id => document.getElementById(id);
const esc = s => AutomatonUI.escapeHtml(s == null ? '' : String(s));
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const FULL_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

let activeTab = 'overview';
let showAllReleases = false;
let latestData = null;
let releases = [];

async function api(path, method = 'GET', body = null, retry = true) {
  const headers = { 'X-Head-Counter': '1', 'Content-Type': 'application/json' };
  const saved = sessionStorage.getItem('head-counter-admin');
  if (saved) headers.Authorization = 'Bearer ' + saved;
  const response = await fetch(path, { method, headers, body: body && JSON.stringify(body) });
  if (response.status === 401 && saved) sessionStorage.removeItem('head-counter-admin');
  if (response.status === 401 && retry && (await response.clone().json()).mode === 'token') {
    const entered = prompt('Admin token (ADMIN_TOKEN)');
    if (entered) {
      sessionStorage.setItem('head-counter-admin', entered.trim());
      return api(path, method, body, false);
    }
  }
  if (!response.ok) throw new Error((await response.json()).error || 'Request failed');
  return response.json();
}

function shortDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

function longStartDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
  return `${d.getUTCDate()} ${FULL_MONTHS[d.getUTCMonth()]}`;
}

function shortTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC`;
}

function shortWhen(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const now = new Date();
  const hhmm = `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
  const dayStart = t => Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate());
  const diffDays = Math.round((dayStart(now) - dayStart(d)) / 86400000);
  if (diffDays === 0) return `Today ${hhmm}`;
  if (diffDays === 1) return `Yesterday ${hhmm}`;
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${hhmm}`;
}

function deltaHtml(delta, prev) {
  if (delta == null || prev == null) return 'No previous week yet';
  if (delta > 0) return `<span class="hc-up">&#9650; ${delta}</span> from last week (${prev})`;
  if (delta < 0) return `<span class="hc-down">&#9660; ${Math.abs(delta)}</span> from last week (${prev})`;
  return `Same as last week (${prev})`;
}

function renderOverview(data) {
  const week = data.week;
  const change = data.change;
  const srv = week ? week.server_installs : '—';
  const cli = week ? week.cli_installs : '—';
  const total = data.since_start ? data.since_start.server_installs : '—';
  const startLabel = data.observed_from ? `since ${longStartDate(data.observed_from)}` : 'Waiting for first snapshot';
  const weeks = data.weeks || [];
  const maxVal = Math.max(1, ...weeks.flatMap(w => w.missing ? [0] : [w.server_installs || 0, w.cli_installs || 0]));

  const cols = weeks.map(w => {
    if (w.missing) {
      return `<div class="hc-wk"><div class="hc-cols"><span class="hc-nodata">no data</span></div>&nbsp;</div>`;
    }
    const sh = w.server_installs > 0 ? Math.max(3, Math.round((w.server_installs / maxVal) * 88)) : 0;
    const ch = w.cli_installs > 0 ? Math.max(3, Math.round((w.cli_installs / maxVal) * 88)) : 0;
    const tip = `${w.label}: ${w.server_installs} server, ${w.cli_installs} CLI`;
    return `<div class="hc-wk" title="${esc(tip)}"><div class="hc-cols">` +
      `<span class="hc-bar" style="height:${sh}px"></span>` +
      `<span class="hc-bar hc-bar--cli" style="height:${ch}px"></span>` +
      `</div>${esc(w.label)}<br><b>${w.server_installs}</b> &middot; ${w.cli_installs}</div>`;
  }).join('');

  const updated = data.updated_at ? `Updated ${shortTime(data.updated_at)}.` : 'Waiting for the first snapshot.';
  const partial = week && week.partial ? ' Partial week.' : '';
  const foot = `Downloads, not confirmed running servers. Ours are left out.${partial} ${updated}`;

  $('panel-overview').innerHTML =
    `<div class="hc-tiles">` +
      `<div class="a-card"><div class="a-stat__label">Server installs this week</div><div class="hc-big">${esc(srv)}</div><div class="a-hint">${week ? deltaHtml(change?.server, change?.prev_server) : esc(data.week_error || 'Waiting for snapshot')}</div></div>` +
      `<div class="a-card"><div class="a-stat__label">CLI installs this week</div><div class="hc-big">${esc(cli)}</div><div class="a-hint">${week ? deltaHtml(change?.cli, change?.prev_cli) : esc(data.week_error || 'Waiting for snapshot')}</div></div>` +
      `<div class="a-card"><div class="a-stat__label">Server installs counted</div><div class="hc-big">${esc(total)}</div><div class="a-hint">${esc(startLabel)}</div></div>` +
    `</div>` +
    `<div class="a-card"><div class="a-card__head"><h2 class="a-card__title">Last 8 weeks</h2></div>` +
      `<div class="hc-legend"><span><span class="hc-key"></span>Server</span><span><span class="hc-key hc-key--cli"></span>CLI</span></div>` +
      `<div class="hc-chart">${cols || '<div class="a-empty">Waiting for snapshots.</div>'}</div>` +
    `</div>` +
    `<p class="a-hint">${esc(foot)}</p>`;
}

function renderReleases(data) {
  const all = data.releases_with_downloads || [];
  const shown = showAllReleases ? all : all.slice(0, 10);
  if (!all.length) {
    $('panel-releases').innerHTML =
      `<div class="a-card"><div class="a-card__head"><h2 class="a-card__title">Releases with downloads</h2></div>` +
      `<p class="a-empty">No releases with downloads this week yet.</p></div>`;
    return;
  }
  const body = shown.map(r =>
    `<tr><td>${esc(r.version)}</td><td>${esc(shortDate(r.published_at))}</td>` +
    `<td class="a-num">${r.server_installs}</td><td class="a-num">${r.cli_installs}</td></tr>`
  ).join('');
  const moreBtn = all.length > 10
    ? `<div class="hc-actions"><button type="button" class="a-btn" id="toggle-all">${showAllReleases ? 'Show newest 10' : `Show all (${all.length})`}</button></div>`
    : '';
  $('panel-releases').innerHTML =
    `<div class="a-card"><div class="a-card__head"><h2 class="a-card__title">Releases with downloads</h2></div>` +
    `<p class="a-hint">This week, ours left out</p>` +
    `<div class="a-table-wrap"><table class="a-table"><thead><tr><th>Release</th><th>Published</th><th class="a-num">Server</th><th class="a-num">CLI</th></tr></thead><tbody>${body}</tbody></table></div>` +
    `${moreBtn}</div>`;
  const btn = $('toggle-all');
  if (btn) btn.onclick = () => { showAllReleases = !showAllReleases; renderReleases(latestData); };
}

function renderOurs(data) {
  const tbody = $('ours');
  tbody.replaceChildren();
  for (const r of data.ours || []) {
    const tr = tbody.insertRow();
    for (const v of [shortWhen(r.at), r.version, r.file, r.source]) tr.insertCell().textContent = v;
  }
  const previous = $('version').value;
  releases = data.github || [];
  $('version').replaceChildren(...releases.map(r => new Option(r.version, r.version)));
  if (releases.some(r => r.version === previous)) $('version').value = previous;
  updateFiles();
}

function updateFiles() {
  const previous = $('file').value;
  const release = releases.find(r => r.version === $('version').value);
  const files = new Set(['install-automaton.sh', 'install.sh', 'automaton-server.tar.gz']);
  for (const file of release?.files || []) files.add(file.file);
  $('file').replaceChildren(...Array.from(files, name => new Option(name, name)));
  if (files.has(previous)) $('file').value = previous;
}

function setTab(name) {
  activeTab = name;
  for (const btn of document.querySelectorAll('#tabs button[data-tab]')) {
    btn.setAttribute('aria-selected', String(btn.dataset.tab === name));
  }
  $('panel-overview').hidden = name !== 'overview';
  $('panel-releases').hidden = name !== 'releases';
  $('panel-ours').hidden = name !== 'ours';
}

async function renderHomePreview() {
  $('tabs').hidden = true;
  $('panel-overview').hidden = true;
  $('panel-releases').hidden = true;
  $('panel-ours').hidden = true;
  $('panel-home').hidden = false;
  const card = await fetch('/api/home-card').then(r => r.json());
  const counters = (card.blocks || []).find(b => b.type === 'counters')?.items || [];
  const chart = (card.blocks || []).find(b => b.type === 'chart');
  const vals = chart?.series?.[0]?.values || [];
  const spark = vals.length >= 2
    ? AutomatonUI.sparkline(vals, { label: chart.title || 'Server installs, last 8 weeks' })
    : '';
  const items = counters.map(c =>
    `<div><div class="hc-big">${esc(c.value)}</div><div class="a-hint">${esc(c.label)}</div></div>`
  ).join('');
  $('panel-home').innerHTML =
    `<p class="a-hint">Studio Home card</p>` +
    `<div class="a-card hc-home"><b>Head Counter</b><div class="a-hint">${esc(card.detail || '')}</div>` +
    `<div class="hc-home__two">${items}</div>` +
    `<div class="hc-home__spark">${spark}</div>` +
    `<div class="a-hint">${esc(chart?.title || 'Server installs, last 8 weeks')}</div></div>`;
}

async function refresh() {
  if (new URLSearchParams(location.search).get('view') === 'home') {
    try { await renderHomePreview(); } catch (e) { $('message').textContent = e.message; $('message').hidden = false; }
    return;
  }
  try {
    const data = await api('/api/summary');
    latestData = data;
    renderOverview(data);
    renderReleases(data);
    renderOurs(data);
    $('message').textContent = data.error || '';
    $('message').hidden = !data.error;
  } catch (error) {
    $('message').textContent = error.message;
    $('message').hidden = false;
  }
}

$('tabs').onclick = event => {
  const btn = event.target.closest('button[data-tab]');
  if (btn) setTab(btn.dataset.tab);
};
$('version').onchange = updateFiles;
$('manual').onsubmit = async event => {
  event.preventDefault();
  try {
    await api('/api/manual', 'POST', { version: $('version').value, file: $('file').value });
    await refresh();
  } catch (error) {
    $('message').textContent = error.message;
    $('message').hidden = false;
  }
};

const initialTab = new URLSearchParams(location.search).get('tab');
if (['overview', 'releases', 'ours'].includes(initialTab)) setTab(initialTab);
AutomatonUI.bindThemeToggle();
refresh();
setInterval(refresh, 30000);
