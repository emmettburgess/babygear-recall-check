const { searchCpsc, searchNhtsa } = require('./sources');
const { searchChildSeats } = require('./flatfile');
const { rank } = require('./match');

const MAX_RESULTS = 50;

// Runs every source, keeps going when one fails, and reports which failed.
async function search(query, fetchImpl) {
  const q = String(query.q || '').trim();
  const brand = String(query.brand || '').trim();
  const model = String(query.model || '').trim();
  const year = String(query.year || '').trim();
  const cpscTerm = q || [brand, model].filter(Boolean).join(' ');
  if (!cpscTerm) return { results: [], errors: [], note: 'Type an item, brand or model number.' };

  const jobs = [
    ['CPSC', searchCpsc(cpscTerm, fetchImpl)],
    ['NHTSA', searchNhtsa({ brand, model, year }, fetchImpl)],
  ];
  // Child seats live in NHTSA's bulk files, not the vehicle API, and their
  // records carry no model year — so run that source when the search sounds
  // like a seat, or when brand + model are given without a (vehicle) year.
  const seatSearch = /car seat|child seat|booster|infant seat/i.test(q) || (brand && model && !year);
  if (seatSearch) jobs.push(['NHTSA child seats', searchChildSeats({ q, brand, model }, fetchImpl)]);
  const settled = await Promise.allSettled(jobs.map(([, p]) => p));
  const all = [];
  const errors = [];
  settled.forEach((s, i) => {
    if (s.status === 'fulfilled') all.push(...s.value);
    else errors.push({ source: jobs[i][0], message: s.reason.message });
  });
  const ranked = rank(all, { q, brand, model });
  return { results: ranked.slice(0, MAX_RESULTS), total: ranked.length, errors };
}

module.exports = { search };
