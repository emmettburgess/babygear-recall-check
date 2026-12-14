// Fetches recalls from public government APIs and normalizes them to one shape:
// { source, id, title, date, url, hazard, remedy, products: [{ name, model }], upcs, image }

const CPSC_URL = 'https://www.saferproducts.gov/RestWebServices/Recall';
const NHTSA_URL = 'https://api.nhtsa.gov/recalls/recallsByVehicle';

const TIMEOUT_MS = 15000;

async function getJson(url, fetchImpl = fetch) {
  const res = await fetchImpl(url, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`${new URL(url).host} answered HTTP ${res.status}`);
  return res.json();
}

const names = (list, key = 'Name') => (list || []).map((x) => x && x[key]).filter(Boolean);

// Real CPSC records usually leave Products[].Model empty; the model number
// is often only in the description, e.g. '"Product Model: BYL001" is printed
// on a label'. Pull that explicit label model out so it can be shown and
// matched against what the user typed.
function labelModel(description) {
  const m = String(description || '').match(/Product Model[:\s]*"?([A-Za-z0-9][A-Za-z0-9\-]*)/i);
  return m ? m[1] : '';
}

function normalizeCpsc(r) {
  const found = labelModel(r.Description);
  const products = (r.Products || []).map((p) => ({ name: p.Name || '', model: p.Model || '' }));
  if (found && products.length && !products.some((p) => p.model)) products[0].model = found;
  return {
    source: 'CPSC',
    id: String(r.RecallNumber || r.RecallID),
    title: r.Title || '',
    date: (r.RecallDate || '').slice(0, 10),
    url: r.URL || '',
    description: r.Description || '',
    hazard: names(r.Hazards).join(' '),
    remedy: names(r.Remedies).join(' '),
    products,
    manufacturers: names(r.Manufacturers),
    upcs: names(r.ProductUPCs, 'UPC'),
    image: (r.Images && r.Images[0] && r.Images[0].URL) || '',
  };
}

// NHTSA dates arrive as DD/MM/YYYY (e.g. 28/08/2019), not the US order.
// Normalize to ISO so display and date sorting agree with CPSC records.
function nhtsaDate(raw) {
  const m = String(raw || '').match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return String(raw || '').slice(0, 10);
  const [, dd, mm, yyyy] = m;
  return `${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}`;
}

function normalizeNhtsa(r) {
  return {
    source: 'NHTSA',
    id: r.NHTSACampaignNumber || '',
    title: [r.Make, r.Model, r.ModelYear, r.Component].filter(Boolean).join(' '),
    date: nhtsaDate(r.ReportReceivedDate),
    url: r.NHTSACampaignNumber
      ? `https://www.nhtsa.gov/recalls?nhtsaId=${encodeURIComponent(r.NHTSACampaignNumber)}`
      : '',
    description: r.Summary || '',
    hazard: r.Consequence || '',
    remedy: r.Remedy || '',
    products: [{ name: [r.Make, r.Model].filter(Boolean).join(' '), model: r.Model || '' }],
    manufacturers: names([{ Name: r.Manufacturer }]),
    upcs: [],
    image: '',
  };
}

// CPSC matches each parameter as an exact substring, punctuation included:
// 'Rock n Play' finds nothing while "Rock 'n Play" finds the recall. Build
// spelling variants (curly quotes, punctuation stripped, 'n' <-> "'n'",
// '&' <-> 'and') so how the user types the name does not decide the result.
function queryVariants(q) {
  const base = String(q).replace(/[\u2018\u2019]/g, "'").trim();
  const noPunct = base.replace(/[^a-zA-Z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
  const variants = new Set([base, noPunct]);
  variants.add(noPunct.replace(/\bn\b/gi, "'n"));
  variants.add(noPunct.replace(/\bn\b/gi, "'n'"));
  variants.add(base.replace(/\s*&\s*/g, ' and '));
  variants.add(base.replace(/\band\b/gi, '&'));
  return [...variants].filter(Boolean);
}

// CPSC matches each parameter as a substring. Search the product name and the
// title separately, since recalls often name the item only in one of them.
async function searchCpsc(q, fetchImpl) {
  const seen = new Map();
  const queried = new Set();
  const run = async (term) => {
    if (queried.has(term)) return;
    queried.add(term);
    const queries = ['ProductName', 'RecallTitle'].map((field) => {
      const u = new URL(CPSC_URL);
      u.searchParams.set(field, term);
      u.searchParams.set('format', 'json');
      return getJson(u.toString(), fetchImpl);
    });
    for (const list of await Promise.all(queries)) {
      for (const r of Array.isArray(list) ? list : []) {
        const n = normalizeCpsc(r);
        if (!seen.has(n.id)) seen.set(n.id, n);
      }
    }
  };
  for (const v of queryVariants(q)) await run(v);
  // Fallback: if no variant matched, the words may not sit side by side in
  // the record ('Fisher-Price Rock' vs 'Fisher-Price Recalls Rock ...').
  // Query each word on its own; ranking puts records matching every word
  // first, so a zero here no longer hides a real recall.
  if (seen.size === 0) {
    const words = [...new Set(q.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2))];
    for (const w of words) await run(w);
  }
  return [...seen.values()];
}

// NHTSA's recall search needs make, model and model year, and it covers
// VEHICLES only (verified live 2026-12-13): child car seat brands such as
// Graco, Chicco and Evenflo are not valid makes and the endpoint answers
// HTTP 400. That 400 means 'no such vehicle', not 'source unreachable', so
// it is treated as an empty result instead of a user-facing error. Car seat
// searches therefore rely on CPSC until a child-seat/equipment source is
// wired in; do not read an empty NHTSA result as 'seat not recalled'.
async function searchNhtsa({ brand, model, year }, fetchImpl) {
  if (!brand || !model || !year) return [];
  const u = new URL(NHTSA_URL);
  u.searchParams.set('make', brand);
  u.searchParams.set('model', model);
  u.searchParams.set('modelYear', year);
  try {
    const body = await getJson(u.toString(), fetchImpl);
    return (body.results || []).map(normalizeNhtsa);
  } catch (err) {
    if (/HTTP 400/.test(err.message)) return [];
    throw err;
  }
}

module.exports = { searchCpsc, searchNhtsa, normalizeCpsc, normalizeNhtsa, queryVariants, nhtsaDate, CPSC_URL, NHTSA_URL };
