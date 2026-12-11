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

function normalizeCpsc(r) {
  return {
    source: 'CPSC',
    id: String(r.RecallNumber || r.RecallID),
    title: r.Title || '',
    date: (r.RecallDate || '').slice(0, 10),
    url: r.URL || '',
    description: r.Description || '',
    hazard: names(r.Hazards).join(' '),
    remedy: names(r.Remedies).join(' '),
    products: (r.Products || []).map((p) => ({ name: p.Name || '', model: p.Model || '' })),
    manufacturers: names(r.Manufacturers),
    upcs: names(r.ProductUPCs, 'UPC'),
    image: (r.Images && r.Images[0] && r.Images[0].URL) || '',
  };
}

function normalizeNhtsa(r) {
  return {
    source: 'NHTSA',
    id: r.NHTSACampaignNumber || '',
    title: [r.Make, r.Model, r.ModelYear, r.Component].filter(Boolean).join(' '),
    date: r.ReportReceivedDate || '',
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

// CPSC matches each parameter as a substring. Search the product name and the
// title separately, since recalls often name the item only in one of them.
async function searchCpsc(q, fetchImpl) {
  const queries = ['ProductName', 'RecallTitle'].map((field) => {
    const u = new URL(CPSC_URL);
    u.searchParams.set(field, q);
    u.searchParams.set('format', 'json');
    return getJson(u.toString(), fetchImpl);
  });
  const seen = new Map();
  for (const list of await Promise.all(queries)) {
    for (const r of Array.isArray(list) ? list : []) {
      const n = normalizeCpsc(r);
      if (!seen.has(n.id)) seen.set(n.id, n);
    }
  }
  return [...seen.values()];
}

// NHTSA's recall search needs make, model and model year. It covers vehicles;
// whether it also returns child car seat recalls is not yet confirmed.
async function searchNhtsa({ brand, model, year }, fetchImpl) {
  if (!brand || !model || !year) return [];
  const u = new URL(NHTSA_URL);
  u.searchParams.set('make', brand);
  u.searchParams.set('model', model);
  u.searchParams.set('modelYear', year);
  const body = await getJson(u.toString(), fetchImpl);
  return (body.results || []).map(normalizeNhtsa);
}

module.exports = { searchCpsc, searchNhtsa, normalizeCpsc, normalizeNhtsa, CPSC_URL, NHTSA_URL };
