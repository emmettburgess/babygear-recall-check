const { searchCpsc, searchNhtsa } = require('./sources');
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
