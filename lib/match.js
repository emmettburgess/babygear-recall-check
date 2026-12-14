// Ranks recalls against what the user typed. A recall is never proof an item is
// safe or unsafe: the UI shows model numbers so the user can compare by hand.

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const compact = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

function scoreRecall(recall, { q = '', brand = '', model = '' } = {}) {
  const words = norm(q).split(' ').filter((w) => w.length > 1);
  const haystack = norm([recall.title, recall.description, ...recall.products.map((p) => p.name)].join(' '));
  const makers = norm(recall.manufacturers.join(' ') + ' ' + recall.title);
  let score = 0;
  const reasons = [];

  if (words.length) {
    const hits = words.filter((w) => haystack.includes(w)).length;
    score += (hits / words.length) * 50;
    if (hits === words.length) reasons.push('all search words match');
  }
  if (brand && makers.includes(norm(brand))) {
    score += 20;
    reasons.push('brand matches');
  }
  const wantModel = compact(model);
  if (wantModel.length >= 3) {
    const models = recall.products.map((p) => compact(p.model)).join(' ');
    const upcs = recall.upcs.map(compact).join(' ');
    // Real CPSC records usually leave the structured model field empty and
    // name the model only in the description text, so search there too —
    // but a match in the structured field itself is stronger evidence.
    const inText = compact(recall.description) + compact(recall.title);
    if (models.includes(wantModel) || upcs.includes(wantModel)) {
      score += 40;
      reasons.push('model or UPC number matches');
    } else if (inText.includes(wantModel)) {
      score += 30;
      reasons.push('model or UPC number matches');
    }
  }
  return { score: Math.round(score), reasons };
}

function rank(recalls, query) {
  return recalls
    .map((r) => ({ ...r, match: scoreRecall(r, query) }))
    .sort((a, b) => b.match.score - a.match.score || b.date.localeCompare(a.date));
}

module.exports = { scoreRecall, rank, norm };
