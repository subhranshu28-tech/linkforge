const form = document.getElementById('create-form');
const tokenInput = document.getElementById('token');
const created = document.getElementById('created');
const createError = document.getElementById('create-error');
const linksEl = document.getElementById('links');
const statsEl = document.getElementById('stats-content');

tokenInput.value = localStorage.getItem('linkforge-token') || '';
tokenInput.addEventListener('change', () => localStorage.setItem('linkforge-token', tokenInput.value.trim()));

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}

function shortUrl(code) {
  return `${location.origin}/${code}`;
}

async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json' };
  const token = tokenInput.value.trim();
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(path, { ...options, headers: { ...headers, ...options.headers } });
  let body;
  try {
    body = await response.json();
  } catch {
    throw new Error(`Server returned a non-JSON response (${response.status}).`);
  }
  if (!response.ok) throw new Error(body?.error?.message || `Request failed (${response.status}).`);
  return body;
}

function renderCreated(link) {
  created.hidden = false;
  created.innerHTML = `
    <div>Short URL <a href="${escapeHtml(shortUrl(link.code))}" target="_blank" rel="noopener">${escapeHtml(shortUrl(link.code))}</a></div>
    <div class="muted">Destination: ${escapeHtml(link.url)}${link.expiresAt ? ` · expires ${escapeHtml(link.expiresAt.slice(0, 10))}` : ''}</div>
    <div><button type="button" id="copy" class="small">Copy URL</button> <button type="button" id="view-stats" class="small secondary">View stats</button></div>`;
  document.getElementById('copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(shortUrl(link.code));
      document.getElementById('copy').textContent = 'Copied';
    } catch {
      document.getElementById('copy').textContent = 'Copy failed';
    }
  });
  document.getElementById('view-stats').addEventListener('click', () => loadStats(link.code));
}

function renderLinks(links) {
  if (links.length === 0) {
    linksEl.innerHTML = '<p class="muted">No links yet. Create one above.</p>';
    return;
  }
  linksEl.innerHTML = links.map((link) => `
    <div class="link-row">
      <span class="code">/${escapeHtml(link.code)}</span>
      <span class="dest" title="${escapeHtml(link.url)}">${escapeHtml(link.url)}</span>
      <span class="count">${link.clicks} clicks</span>
      <span class="row-actions">
        <button class="small secondary" data-stats="${escapeHtml(link.code)}" type="button">Stats</button>
        <button class="small" data-copy="${escapeHtml(link.code)}" type="button">Copy</button>
      </span>
    </div>`).join('');
}

function renderStats(data) {
  const { link, totalClicks, timeline, topReferrers, browsers, recent } = data;
  const max = Math.max(1, ...timeline.map((point) => point.count));
  const bars = timeline.length
    ? timeline.map((point) => `<div class="bar" style="height:${Math.max(4, (point.count / max) * 100)}%" title="${escapeHtml(point.day)}: ${point.count} clicks"><span>${escapeHtml(point.day.slice(5))}</span></div>`).join('')
    : '<p class="muted">No clicks recorded yet.</p>';
  const rows = (items, label) => items.length
    ? `<table>${items.map((item) => `<tr><td>${escapeHtml(item[label])}</td><td>${item.count}</td></tr>`).join('')}</table>`
    : '<p class="muted">No data.</p>';
  const recentRows = recent.length
    ? `<table>${recent.map((click) => `<tr><td>${escapeHtml(click.browser)} / ${escapeHtml(click.os)}</td><td>${escapeHtml(click.referrer)}</td></tr>`).join('')}</table>`
    : '<p class="muted">No data.</p>';
  statsEl.innerHTML = `
    <div class="stat-top"><span class="big">${totalClicks}</span><span class="muted">clicks on <span class="code">/${escapeHtml(link.code)}</span></span></div>
    <p class="muted dest">${escapeHtml(link.url)}</p>
    <h3>Clicks per day</h3><div class="chart-wrap"><div class="bars">${bars}</div></div>
    <h3>Top referrers</h3>${rows(topReferrers, 'referrer')}
    <h3>Browsers</h3>${rows(browsers, 'browser')}
    <h3>Recent events</h3>${recentRows}`;
}

async function loadLinks() {
  try {
    const { links } = await api('/api/links');
    renderLinks(links);
  } catch (error) {
    linksEl.innerHTML = `<p class="error">${escapeHtml(error.message)}</p>`;
  }
}

async function loadStats(code) {
  statsEl.innerHTML = '<p class="muted">Loading…</p>';
  try {
    renderStats(await api(`/api/links/${encodeURIComponent(code)}/stats`));
  } catch (error) {
    statsEl.innerHTML = `<p class="error">${escapeHtml(error.message)}</p>`;
  }
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  createError.textContent = '';
  const data = Object.fromEntries(new FormData(form));
  const payload = { url: data.url };
  if (data.alias.trim()) payload.alias = data.alias.trim();
  if (data.expiresInDays) payload.expiresInDays = Number(data.expiresInDays);
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const { link } = await api('/api/links', { method: 'POST', body: JSON.stringify(payload) });
    renderCreated(link);
    form.reset();
    tokenInput.value = localStorage.getItem('linkforge-token') || '';
    await loadLinks();
  } catch (error) {
    createError.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

document.getElementById('refresh').addEventListener('click', loadLinks);

linksEl.addEventListener('click', async (event) => {
  const statsButton = event.target.closest('[data-stats]');
  const copyButton = event.target.closest('[data-copy]');
  if (statsButton) return loadStats(statsButton.dataset.stats);
  if (copyButton) {
    try {
      await navigator.clipboard.writeText(shortUrl(copyButton.dataset.copy));
      copyButton.textContent = 'Copied';
    } catch {
      copyButton.textContent = 'Copy failed';
    }
  }
});

loadLinks();
