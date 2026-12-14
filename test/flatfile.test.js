const test = require('node:test');
const assert = require('node:assert');
const zlib = require('node:zlib');
const { parseFlatFile, unzipText, searchChildSeats } = require('../lib/flatfile');
const { search } = require('../lib/search');

// Builds a one-entry zip in memory (deflated, CRC left 0 — the reader does
// not verify it) so tests never touch the network or the disk cache.
function makeZip(name, text) {
  const data = zlib.deflateRawSync(Buffer.from(text, 'utf8'));
  const nameBuf = Buffer.from(name, 'utf8');
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8);
  local.writeUInt32LE(data.length, 18); local.writeUInt32LE(Buffer.byteLength(text), 22);
  local.writeUInt16LE(nameBuf.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10);
  central.writeUInt32LE(data.length, 20); central.writeUInt32LE(Buffer.byteLength(text), 24);
  central.writeUInt16LE(nameBuf.length, 28); central.writeUInt32LE(0, 42);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(central.length, 12); eocd.writeUInt32LE(local.length + nameBuf.length + data.length, 16);
  return Buffer.concat([local, nameBuf, data, central, nameBuf, eocd]);
}

function flatLine(overrides = {}) {
  const cols = new Array(29).fill('');
  const v = {
    id: '1', campno: '14C001000', make: 'GRACO', model: 'SNUGRIDE 35', year: '9999',
    component: 'CHILD SEAT', mfg: 'Graco Childrens Products Inc.', bgman: '20120101', endman: '20131231',
    type: 'C', units: '1910102', mfgtxt: 'Graco Childrens Products Inc.', rcdate: '20140630',
    desc: 'The harness buckle can become stuck.', consequence: 'A child may not be quickly removed.',
    remedy: 'Owners get a free replacement buckle.', ...overrides,
  };
  cols[0] = v.id; cols[1] = v.campno; cols[2] = v.make; cols[3] = v.model; cols[4] = v.year;
  cols[6] = v.component; cols[7] = v.mfg; cols[8] = v.bgman; cols[9] = v.endman; cols[10] = v.type;
  cols[11] = v.units; cols[14] = v.mfgtxt; cols[15] = v.rcdate; cols[19] = v.desc; cols[20] = v.consequence; cols[21] = v.remedy;
  return cols.join('\t');
}

const SAMPLE = [
  flatLine(),
  flatLine({ id: '2', campno: '20V001000', make: 'FORD', model: 'F-150', type: 'V', component: 'SEATS' }),
  flatLine({ id: '3', campno: '22C002000', make: 'CHICCO', model: 'KEYFIT 30', mfgtxt: 'Artsana USA, Inc.', mfg: 'Artsana USA, Inc.' }),
].join('\n');

test('zip reader round-trips a deflated text entry', () => {
  assert.equal(unzipText(makeZip('FLAT_RCL.txt', SAMPLE)), SAMPLE);
});

test('parseFlatFile keeps only child restraint records and normalizes them', () => {
  const out = parseFlatFile(SAMPLE);
  assert.equal(out.length, 2);
  const graco = out[0];
  assert.equal(graco.source, 'NHTSA');
  assert.equal(graco.id, '14C001000');
  assert.equal(graco.date, '2014-06-30', 'RCDATE YYYYMMDD becomes ISO');
  assert.equal(graco.units, 1910102);
  assert.equal(graco.madeFrom, '2012-01-01');
  assert.equal(graco.madeTo, '2013-12-31');
  assert.match(graco.remedy, /replacement buckle/);
  assert.match(graco.url, /nhtsaId=14C001000/);
});

test('searchChildSeats matches by brand, product line and seat words', async () => {
  const zip = makeZip('FLAT_RCL.txt', SAMPLE);
  const fakeFetch = async () => ({ ok: true, status: 200, arrayBuffer: async () => zip });
  const byBrand = await searchChildSeats({ brand: 'Graco', model: 'SnugRide' }, fakeFetch);
  assert.deepEqual(byBrand.map((r) => r.id), ['14C001000']);
  const byWords = await searchChildSeats({ q: 'car seat' }, fakeFetch);
  assert.equal(byWords.length, 2, "'car seat' matches the CHILD SEAT component");
  const none = await searchChildSeats({ q: 'stroller' }, fakeFetch);
  assert.equal(none.length, 0);
});

test('search() includes child seat records for a brand + model search', async () => {
  const zip = makeZip('FLAT_RCL.txt', SAMPLE);
  const fakeFetch = async (url) => {
    const host = new URL(url).host;
    if (host === 'static.nhtsa.gov') return { ok: true, status: 200, arrayBuffer: async () => zip };
    return { ok: true, status: 200, json: async () => [] };
  };
  const out = await search({ brand: 'Chicco', model: 'KeyFit 30' }, fakeFetch);
  const seat = out.results.find((r) => r.id === '22C002000');
  assert.ok(seat, 'child seat record is in the results');
  assert.equal(seat.source, 'NHTSA');
  assert.deepEqual(out.errors, []);
});
