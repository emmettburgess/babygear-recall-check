const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { search } = require('../lib/search');
const { scoreRecall } = require('../lib/match');
const { normalizeCpsc } = require('../lib/sources');

const fixture = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8'));

function fakeFetch(routes) {
  const calls = [];
  const fn = async (url) => {
    calls.push(url);
    const host = new URL(url).host;
    const route = routes[host];
    if (route instanceof Error) throw route;
    return { ok: true, status: 200, json: async () => route };
  };
  fn.calls = calls;
  return fn;
}

const CPSC = 'www.saferproducts.gov';
const NHTSA = 'api.nhtsa.gov';

test('CPSC records normalize to the shared shape', () => {
  const r = normalizeCpsc(fixture('cpsc-crib.json')[0]);
  assert.equal(r.source, 'CPSC');
  assert.equal(r.id, 'TEST-001');
  assert.equal(r.date, '2024-05-02');
  assert.deepEqual(r.upcs, ['012345678905']);
  assert.match(r.hazard, /entrap/);
});

test('model number match ranks the right recall first', async () => {
  const f = fakeFetch({ [CPSC]: fixture('cpsc-crib.json') });
  const out = await search({ q: 'crib', model: 'ds 4420' }, f);
  assert.equal(out.results[0].id, 'TEST-001');
  assert.ok(out.results[0].match.reasons.includes('model or UPC number matches'));
  assert.equal(out.total, 2, 'duplicate records from the two CPSC queries are merged');
});

test('CPSC is queried by product name and by title, as JSON', async () => {
  const f = fakeFetch({ [CPSC]: [] });
  await search({ q: 'stroller' }, f);
  const qs = f.calls.map((u) => new URL(u).searchParams);
  assert.deepEqual(qs.map((s) => s.get('format')), ['json', 'json']);
  assert.deepEqual(qs.map((s) => s.get('ProductName') || s.get('RecallTitle')), ['stroller', 'stroller']);
});

test('NHTSA is only called with brand, model and year', async () => {
  const f = fakeFetch({ [CPSC]: [], [NHTSA]: fixture('nhtsa-seat.json') });
  await search({ q: 'car seat', brand: 'ExampleSeats' }, f);
  assert.ok(!f.calls.some((u) => u.includes(NHTSA)));
  const out = await search({ brand: 'ExampleSeats', model: 'Roadstar 65', year: '2023' }, f);
  const seat = out.results.find((r) => r.source === 'NHTSA');
  assert.equal(seat.id, '24C001000');
  assert.match(seat.remedy, /replacement buckle/);
});

test('one source failing still returns the other, with the error listed', async () => {
  const f = fakeFetch({ [CPSC]: fixture('cpsc-crib.json'), [NHTSA]: new Error('network down') });
  const out = await search({ q: 'crib', brand: 'x', model: 'y', year: '2020' }, f);
  assert.equal(out.total, 2);
  assert.deepEqual(out.errors, [{ source: 'NHTSA', message: 'network down' }]);
});

test('an empty search asks for input instead of calling APIs', async () => {
  const f = fakeFetch({});
  const out = await search({}, f);
  assert.equal(f.calls.length, 0);
  assert.ok(out.note);
});

test('brand alone adds to the score', () => {
  const r = normalizeCpsc(fixture('cpsc-crib.json')[0]);
  assert.ok(scoreRecall(r, { q: 'crib', brand: 'example co' }).score > scoreRecall(r, { q: 'crib' }).score);
});

test('NHTSA dates are DD/MM/YYYY and normalize to ISO', () => {
  const { normalizeNhtsa, nhtsaDate } = require('../lib/sources');
  assert.equal(nhtsaDate('28/08/2019'), '2019-08-28');
  const r = normalizeNhtsa(fixture('nhtsa-seat.json').results[0]);
  assert.equal(r.date, '2024-03-12', 'fixture raw date 12/03/2024 is DD/MM/YYYY');
});

test('CPSC label model buried in the description is extracted', () => {
  const rec = {
    RecallID: 1, RecallNumber: 'X-1', RecallDate: '2026-08-06T00:00:00', Title: 'Mattresses Recalled',
    Description: '"Product Model: BYL001" is printed on a label inside the cover.',
    Products: [{ Name: 'Mattress', Model: '' }], Manufacturers: [], ProductUPCs: [], Hazards: [], Remedies: [], Images: [],
  };
  const r = normalizeCpsc(rec);
  assert.equal(r.products[0].model, 'BYL001');
});

test('model number named only in the description still scores a match', () => {
  const rec = {
    RecallID: 1, RecallNumber: 'X-1', RecallDate: '2026-08-06T00:00:00', Title: 'Mattresses Recalled',
    Description: '"Product Model: BYL001" is printed on a label inside the cover.',
    Products: [{ Name: 'Mattress', Model: '' }], Manufacturers: [], ProductUPCs: [], Hazards: [], Remedies: [], Images: [],
  };
  const r = normalizeCpsc(rec);
  assert.ok(scoreRecall(r, { q: 'mattress', model: 'BYL001' }).reasons.includes('model or UPC number matches'));
});

test('punctuation-insensitive search finds the Rock \'n Play recall', async () => {
  const record = {
    RecallID: 19105, RecallNumber: '19-105', RecallDate: '2019-04-12T00:00:00',
    Title: "Fisher-Price Recalls Rock 'n Play Sleepers Due to Reports of Deaths",
    Description: 'Synthetic record shaped like the real recall.',
    Products: [{ Name: "Rock 'n Play Sleeper", Model: '' }], Manufacturers: [{ Name: 'Fisher-Price' }],
    ProductUPCs: [], Hazards: [], Remedies: [], Images: [],
  };
  // Simulates CPSC's exact-substring matching, punctuation included.
  const cpscSubstringFetch = async (url) => {
    const u = new URL(url);
    if (u.host !== CPSC) return { ok: true, status: 200, json: async () => ({ results: [] }) };
    const term = (u.searchParams.get('ProductName') || u.searchParams.get('RecallTitle') || '').toLowerCase();
    const hay = (record.Title + ' ' + record.Products[0].Name).toLowerCase();
    return { ok: true, status: 200, json: async () => (term && hay.includes(term) ? [record] : []) };
  };
  const out = await search({ q: 'Rock n Play' }, cpscSubstringFetch);
  assert.equal(out.total, 1);
  assert.equal(out.results[0].id, '19-105');
});

test('an NHTSA HTTP 400 (not a vehicle make) is an empty result, not an error', async () => {
  const f = async (url) => {
    if (new URL(url).host === NHTSA) return { ok: false, status: 400, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => [] };
  };
  const out = await search({ brand: 'Graco', model: '4Ever', year: '2020' }, f);
  assert.deepEqual(out.errors, []);
  assert.equal(out.total, 0);
});
