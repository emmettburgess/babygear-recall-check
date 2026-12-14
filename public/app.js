const form = document.getElementById('search');
const statusEl = document.getElementById('status');
const list = document.getElementById('results');

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  for (const c of children) if (c) node.append(c);
  return node;
}

function card(r) {
  const models = r.products.map((p) => p.model).filter(Boolean).join(', ');
  const li = el('li', { class: 'card' });
  if (r.image) {
    const img = el('img', { src: r.image, alt: '', loading: 'lazy' });
    img.addEventListener('error', () => img.remove());
    li.append(img);
  }
  const body = el('div');
  body.append(
    el('p', { class: 'meta' }, `${r.source} · ${r.date || 'date unknown'} · ${r.id}`),
    el('h2', {}, r.url ? el('a', { href: r.url, target: '_blank', rel: 'noopener' }, r.title) : r.title),
  );
  if (models) body.append(el('p', {}, el('strong', {}, 'Models: '), models));
  if (r.madeFrom || r.madeTo) body.append(el('p', {}, el('strong', {}, 'Made: '), `${r.madeFrom || '…'} to ${r.madeTo || '…'} (check the date on the label)`));
  if (r.units) body.append(el('p', {}, el('strong', {}, 'Units affected: '), r.units.toLocaleString()));
  if (r.hazard) body.append(el('p', {}, el('strong', {}, 'Hazard: '), r.hazard));
  if (r.remedy) body.append(el('p', {}, el('strong', {}, 'Remedy: '), r.remedy));
  if (r.match.reasons.length) body.append(el('p', { class: 'why' }, 'Why it matched: ' + r.match.reasons.join(', ')));
  li.append(body);
  return li;
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const params = new URLSearchParams(new FormData(form));
  list.replaceChildren();
  statusEl.textContent = 'Searching…';
  try {
    const res = await fetch('/api/search?' + params);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || res.statusText);
    const parts = [];
    if (data.note) parts.push(data.note);
    else parts.push(data.total ? `${data.total} possible recall${data.total === 1 ? '' : 's'}, closest matches first.` : 'No matching recalls found.');
    for (const err of data.errors || []) parts.push(`${err.source} could not be reached (${err.message}).`);
    statusEl.textContent = parts.join(' ');
    list.replaceChildren(...data.results.map(card));
  } catch (err) {
    statusEl.textContent = 'Search failed: ' + err.message;
  }
});
