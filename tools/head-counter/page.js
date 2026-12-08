const $ = id => document.getElementById(id);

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

let releases = [];

function rows(id, values) {
  const table = $(id);
  table.replaceChildren();
  for (const valuesOfRow of values) {
    const row = table.insertRow();
    for (const value of valuesOfRow) row.insertCell().textContent = value;
  }
}

function updateFiles() {
  const previous = $('file').value;
  const release = releases.find(r => r.version === $('version').value);
  const files = new Set(['install-automaton.sh', 'install.sh', 'automaton-server.tar.gz']);
  for (const file of release?.files || []) files.add(file.file);
  $('file').replaceChildren(...Array.from(files, name => new Option(name, name)));
  if (files.has(previous)) $('file').value = previous;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const shortDate = iso => iso ? `${MONTHS[+iso.slice(5, 7) - 1]} ${+iso.slice(8, 10)}` : '';
const num = value => value ?? 'no data';
let showAll = false;

function line(id, values) {
  const svg = $(id), known = values.filter(v => v != null);
  svg.replaceChildren();
  const ns = 'http://www.w3.org/2000/svg';
  const make = (tag, attrs) => Object.entries(attrs).reduce((e, [k, v]) => (e.setAttribute(k, v), e), document.createElementNS(ns, tag));
  if (!known.length) { svg.append(make('line', { class: 'a-spark__empty', x1: 0, y1: 17, x2: 100, y2: 17 })); return; }
  const max = Math.max(...known, 1), step = 100 / (values.length - 1);
  const y = v => 32 - (v / max) * 30;
  let path = '', open = false;
  values.forEach((v, i) => {
    if (v == null) { open = false; return; }
    path += `${open ? 'L' : 'M'}${(i * step).toFixed(1)} ${y(v).toFixed(1)}`;
    open = true;
  });
  svg.append(make('path', { class: 'a-spark__line', d: path }));
}

function change(id, value) {
  $(id).textContent = value == null ? 'no change data' : value === 0 ? 'same as last week' : `${value > 0 ? '+' : '−'}${Math.abs(value)} from last week`;
}

function showTab(name) {
  for (const tab of document.querySelectorAll('[data-tab]')) tab.setAttribute('aria-selected', String(tab.dataset.tab === name));
  for (const panel of document.querySelectorAll('[data-panel]')) panel.hidden = panel.dataset.panel !== name;
}

async function refresh() {
  try {
    const data = await api('/api/summary' + (showAll ? '?all=1' : ''));
    const card = data.card;
    $('server').textContent = card?.server_installs.value ?? '—';
    $('cli').textContent = card?.cli_installs.value ?? '—';
    change('server-change', card?.server_installs.change);
    change('cli-change', card?.cli_installs.change);
    line('server-line', card?.server_installs.line || []);
    line('cli-line', card?.cli_installs.line || []);
    $('total').textContent = data.since_start?.server_installs ?? '—';
    $('since').textContent = data.observed_from ? `Since ${shortDate(data.observed_from.slice(0, 10))} (first snapshot)` : '';
    $('window').textContent = data.week
      ? `${data.week.partial ? 'Partial week. ' : ''}Observed ${shortDate(data.week.from.slice(0, 10))} to ${shortDate(data.week.to.slice(0, 10))} (UTC); snapshot refreshed hourly.`
      : (data.week_error || 'Waiting for the first snapshot.');
    rows('history', data.history.map(w => [shortDate(w.week), num(w.server_installs), num(w.cli_installs)]).reverse());
    const since = new Map((data.since_start?.releases || []).map(r => [r.version, r]));
    rows('releases', data.releases.map(r => [r.version, since.get(r.version)?.server_installs ?? 0,
      since.get(r.version)?.cli_installs ?? 0, r.server_downloads, r.cli_downloads]));
    for (const row of $('releases').rows) for (let i = 1; i < row.cells.length; i++) row.cells[i].className = 'a-num';
    for (const row of $('history').rows) for (let i = 1; i < row.cells.length; i++) row.cells[i].className = 'a-num';
    $('all').hidden = showAll || data.releases_total <= data.releases.length;
    $('releases-note').textContent = `${data.releases.length} of ${data.releases_total} releases with downloads`;
    rows('ours', data.ours.map(r => [r.at.slice(0, 16).replace('T', ' '), r.version, r.file, r.source]));
    const previous = $('version').value;
    releases = data.github;
    $('version').replaceChildren(...releases.map(r => new Option(r.version, r.version)));
    if (data.github.some(r => r.version === previous)) $('version').value = previous;
    updateFiles();
    $('message').textContent = data.error || '';
    $('message').hidden = !data.error;
  } catch (error) {
    $('message').textContent = error.message;
    $('message').hidden = false;
  }
}

for (const tab of document.querySelectorAll('[data-tab]')) tab.onclick = () => showTab(tab.dataset.tab);
$('all').onclick = () => { showAll = true; refresh(); };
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
AutomatonUI.bindThemeToggle();
refresh();
setInterval(refresh, 30000);
