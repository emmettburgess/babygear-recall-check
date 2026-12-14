// Child car seat recalls from NHTSA's ODI bulk recall files.
//
// Why this exists: api.nhtsa.gov/recalls/recallsByVehicle covers vehicles
// only — child seat brands answer HTTP 400. The same ODI database is
// published as flat files (see RCL.txt next to them for the layout), and
// those files do include child restraints: records whose RCLTYPECD is 'C'.
// Verified live 2026-12-13: 70 child-seat campaigns in the post-2010 file
// alone (Graco, Chicco, Evenflo, Britax, ...), newest received 2026-08-20.
//
// The files are large (~300 MB uncompressed, mostly vehicle rows), so the
// type-C rows are extracted once and cached as JSON (a few MB). The cache
// refreshes after a TTL; a stale cache is used if a refresh fails.

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { scoreRecall, norm } = require('./match');

const FLAT_URLS = [
  'https://static.nhtsa.gov/odi/ffdd/rcl/FLAT_RCL_POST_2010.zip',
  'https://static.nhtsa.gov/odi/ffdd/rcl/FLAT_RCL_PRE_2010.zip',
];
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 120000;

// --- Minimal zip reader (stored + deflated entries, no zip64) ---

function unzipEntries(buf) {
  // Find the End Of Central Directory record by scanning backwards.
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i >= buf.length - 22 - 65536; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('not a zip file (no end of central directory)');
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const entries = [];
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error('corrupt zip central directory');
    const method = buf.readUInt16LE(off + 10);
    const size = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nameLen);
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const data = buf.subarray(dataStart, dataStart + size);
    entries.push({ name, method, data });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function unzipText(buf) {
  const entry = unzipEntries(buf).find((e) => /\.txt$/i.test(e.name));
  if (!entry) throw new Error('zip contains no .txt file');
  if (entry.method === 0) return entry.data.toString('utf8');
  if (entry.method === 8) return zlib.inflateRawSync(entry.data).toString('utf8');
  throw new Error(`unsupported zip compression method ${entry.method}`);
}

// --- Flat file parsing (layout per NHTSA's RCL.txt, fields are 1-based) ---

const stripTags = (s) => String(s || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const ymd = (s) => {
  const v = String(s || '').trim();
  return /^\d{8}$/.test(v) ? `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}` : '';
};

function normalizeFlatRecord(cols) {
  const make = (cols[2] || '').trim();
  const model = (cols[3] || '').trim();
  const component = (cols[6] || '').trim();
  const campno = (cols[1] || '').trim();
  return {
    source: 'NHTSA',
    id: campno,
    title: [make, model, component].filter(Boolean).join(' '),
    date: ymd(cols[15]), // RCDATE, YYYYMMDD
    url: campno ? `https://www.nhtsa.gov/recalls?nhtsaId=${encodeURIComponent(campno)}` : '',
    description: stripTags(cols[19]),
    hazard: stripTags(cols[20]),
    remedy: stripTags(cols[21]),
    products: [{ name: [make, model].filter(Boolean).join(' '), model }],
    manufacturers: [(cols[14] || cols[7] || '').trim()].filter(Boolean),
    upcs: [],
    image: '',
    units: Number(cols[11]) || 0,
    madeFrom: ymd(cols[8]),
    madeTo: ymd(cols[9]),
  };
}

// Keeps only child restraint records (field 11, RCLTYPECD, equals 'C').
function parseFlatFile(text) {
  const out = [];
  for (const line of String(text).split(/\r?\n/)) {
    if (!line) continue;
    const cols = line.split('\t');
    if ((cols[10] || '').trim() === 'C') out.push(normalizeFlatRecord(cols));
  }
  return out;
}

// --- Cache ---

function cachePaths(cacheDir) {
  return path.join(cacheDir, 'nhtsa-child-seats.json');
}

async function loadRecords({ fetchImpl = fetch, cacheDir, ttlMs = DEFAULT_TTL_MS } = {}) {
  // An injected fetchImpl means a test or offline caller: stay hermetic and
  // never read or write the on-disk cache in that case.
  const useCache = fetchImpl === fetch || Boolean(cacheDir);
  const dir = cacheDir || process.env.RECALL_CACHE_DIR || path.join(__dirname, '..', '.cache');
  const file = cachePaths(dir);
  let cached = null;
  if (useCache) {
    try {
      cached = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch { /* no cache yet */ }
  }
  if (cached && Date.now() - cached.fetchedAt < ttlMs) return cached.records;
  try {
    const all = [];
    for (const url of FLAT_URLS) {
      // One retry: these are large downloads from a government host and a
      // single dropped connection should not disable the whole source.
      let buf = null;
      let lastErr = null;
      for (let attempt = 0; attempt < 2 && !buf; attempt++) {
        try {
          const res = await fetchImpl(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
          if (!res.ok) throw new Error(`${new URL(url).host} answered HTTP ${res.status}`);
          buf = Buffer.from(await res.arrayBuffer());
        } catch (err) { lastErr = err; }
      }
      if (!buf) throw lastErr;
      all.push(...parseFlatFile(unzipText(buf)));
    }
    // One row per model within a campaign; drop exact duplicates so a
    // record present in both files is only returned once.
    const seen = new Set();
    const records = all.filter((r) => {
      const key = `${r.id}|${r.products[0].model}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    all.length = 0;
    all.push(...records);
    if (useCache) {
      try {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(file, JSON.stringify({ fetchedAt: Date.now(), records: all }));
      } catch { /* cache write is best-effort */ }
    }
    return all;
  } catch (err) {
    if (cached) return cached.records; // stale data beats no data
    throw err;
  }
}

// Child seat records have no model year (YEARTXT is 9999) and are named by
// product line, so matching uses make / model / component text, not the
// description: a record qualifies when the brand matches, the model number
// matches, or every search word appears in that narrow text.
async function searchChildSeats(query, fetchImpl, opts) {
  const records = await loadRecords({ fetchImpl, ...opts });
  const q = String(query.q || '').trim();
  const brand = String(query.brand || '').trim();
  const model = String(query.model || '').trim();
  return records.filter((r) => {
    const narrow = norm(`${r.products[0].name} ${r.title} ${r.manufacturers.join(' ')}`);
    const words = norm(q).split(' ').filter((w) => w.length > 1);
    // 'car seat' is the user's phrase; the records say 'CHILD SEAT'.
    const wordHit = (w) => narrow.includes(w) || (w === 'car' && narrow.includes('child seat'));
    const allWords = words.length > 0 && words.every(wordHit);
    const brandHit = brand && narrow.includes(norm(brand));
    const scored = scoreRecall(r, { q, brand, model });
    const modelHit = scored.reasons.includes('model or UPC number matches');
    return allWords || brandHit || modelHit;
  });
}

module.exports = { searchChildSeats, parseFlatFile, normalizeFlatRecord, unzipText, unzipEntries, FLAT_URLS };
