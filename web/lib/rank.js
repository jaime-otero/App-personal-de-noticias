import { normalize, tokens } from './tokens.js';
import { SECTION_BY_ID, sectionLabel } from './taxonomy.js';

// Personal ranking.
//
// Score = explicit preference (section weights from Ajustes)
//       + learned interest (online logistic regression over story features)
//       + editorial signals (how many outlets cover it, freshness)
// then a diversity pass and a little exploration so the feed does not become a bubble.

const HOUR = 3.6e6;
const MAX_FEATURES = 2000;
const LEARNING_RATE = 0.35;
const L2 = 0.002;
const DAILY_DECAY = 0.97;

// ---------- features ----------

// Starts at a word boundary that also works before accented capitals (\b is ASCII-only): Óscar, Ángel.
const ENTITY_RE = /(?<![\p{L}\p{N}])(?:\p{Lu}[\p{L}'’.-]+|[A-Z]{2,}\d*)(?:\s+(?:de\s+(?:la\s+|los\s+)?)?(?:\p{Lu}[\p{L}'’.-]+|[A-Z]{2,}\d*))*/gu;
const ENTITY_STOP = new Set(['el', 'la', 'los', 'las', 'un', 'una', 'the', 'a', 'an', 'en', 'in', 'por', 'how', 'why', 'what', 'who', 'this', 'es', 'se']);

// Proper names in the title ("Golden State", "CERN", "Pedro Sánchez"), skipping the
// capitalised first word of the sentence when it is a lone common word.
export const entities = (title) => [...namesIn(title).keys()];

// The same names, each with how the title writes it.
export function namesIn(title) {
  const out = new Map();
  for (const m of title.matchAll(ENTITY_RE)) {
    const words = m[0].split(/\s+/);
    if (m.index === 0 && words.length === 1 && !/^[A-Z]{2,}/.test(words[0])) continue;
    const e = normalize(m[0]).replace(/[’'.]+$/, '').replace(/^(el|la|los|las|the) /, '');
    if (e.length > 2 && !ENTITY_STOP.has(e) && !out.has(e)) out.set(e, m[0].replace(/[’'.]+$/, '').replace(/^(El|La|Los|Las|The) /, ''));
  }
  return out;
}

// Feature name → value. Values are scaled so long titles do not outweigh short ones.
export function featuresOf(story) {
  const f = {};
  for (const s of story.sections ?? []) {
    f[`s:${s}`] = 1;
    if (s.includes('/')) f[`s:${s.split('/')[0]}`] = 0.6;
  }
  for (const src of new Set((story.sources ?? []).map((s) => s.sourceId))) f[`src:${src}`] = 0.5;
  const words = tokens(story.title ?? '');
  const scale = 1 / Math.sqrt(words.length || 1);
  for (const w of new Set(words)) f[`w:${w}`] = scale;
  for (let i = 0; i < words.length - 1; i++) f[`b:${words[i]} ${words[i + 1]}`] = scale;
  for (const e of entities(story.title ?? '')) f[`e:${e}`] = 0.8;
  return f;
}

// Signals and the label/weight they teach the model with.
// 'skip' = shown near the top several times and never opened: only blames section and outlet.
export const SIGNALS = {
  like: { y: 1, weight: 2 },
  save: { y: 1, weight: 1.5 },
  open: { y: 1, weight: 0.6 },
  unlike: { y: 0, weight: 1 },
  dislike: { y: 0, weight: 2 },
  hide: { y: 0, weight: 1 },
  skip: { y: 0, weight: 0.25, only: /^(s|src):/ },
  // Read on screen (a card well in view for a while) and scrolled past without opening it: a weak "no"
  // for everything it is about. Without it the model only ever hears "yes", and whatever you open
  // makes almost every story look interesting.
  pass: { y: 0, weight: 0.1 },
};

// Tuning knobs, here so the offline evaluation (scripts/eval/rank-eval.js) can switch them.
export const TUNING = {
  pass: true, // learn from stories scrolled past
  taste: true, // the meaning of what you like (embeddings), on top of its words
  tasteWeight: 6, // score of a story as close as can be to your taste (cosine 1)
  slow: 2, // how many times longer science and technology stay fresh
  sectionCost: 0.9, // cost of each story of the same section among the last ones
  sectionWindow: 5,
  sameCost: 4, // cost of a story that means the same as one just shown, up to identical
};

const sigmoid = (z) => 1 / (1 + Math.exp(-z));

export function emptyModel(now = Date.now()) {
  return { w: {}, b: 0, n: 0, updatedAt: now };
}

export function logit(model, feats) {
  let z = model.b;
  for (const [k, v] of Object.entries(feats)) z += (model.w[k] ?? 0) * v;
  return z;
}

// One step of stochastic gradient descent on the logistic loss.
export function train(model, story, signal, now = Date.now()) {
  const sig = SIGNALS[signal];
  if (!sig || (signal === 'pass' && !TUNING.pass)) return model;
  decay(model, now);
  if (story.vec && !sig.only) learnTaste(model, story.vec, sig);
  let feats = featuresOf(story);
  if (sig.only) feats = Object.fromEntries(Object.entries(feats).filter(([k]) => sig.only.test(k)));
  const p = sigmoid(logit(model, feats));
  const g = LEARNING_RATE * sig.weight * (sig.y - p);
  for (const [k, v] of Object.entries(feats)) {
    const w = model.w[k] ?? 0;
    model.w[k] = clamp(w * (1 - L2) + g * v, -6, 6);
  }
  model.b = clamp(model.b + g * 0.05, -2, 2);
  model.n++;
  model.t = now;
  prune(model);
  return model;
}

function decay(model, now) {
  const days = (now - (model.updatedAt ?? now)) / 864e5;
  if (days >= 1) {
    const f = Math.pow(DAILY_DECAY, days);
    if (model.v) model.v = model.v.map((x) => x * f);
    for (const k of Object.keys(model.w)) {
      model.w[k] *= f;
      if (Math.abs(model.w[k]) < 0.02) delete model.w[k];
    }
    model.updatedAt = now;
  }
}

function prune(model) {
  const keys = Object.keys(model.w);
  if (keys.length <= MAX_FEATURES) return;
  keys.sort((a, b) => Math.abs(model.w[b]) - Math.abs(model.w[a]));
  for (const k of keys.slice(MAX_FEATURES)) delete model.w[k];
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// ---------- taste: what you like, by meaning ----------

// model.v: the sum of the vectors (embeddings) of the stories you liked, saved or opened, minus a
// little of the ones you rejected or passed by, each by its signal's weight, forgotten like the
// words. A story's taste is its cosine with it: close in meaning to what you like, even with none of
// its words ("Kremlin" after liking Ukraine stories, in Spanish or English).
const TASTE_DIMS = 384;
const NEG_TASTE = 0.3; // a "no" moves it less than a "yes": it says less about what you like

function learnTaste(model, vec, sig) {
  if (vec.length !== TASTE_DIMS) return;
  const k = sig.weight * (sig.y ? 1 : -NEG_TASTE);
  const v = model.v ?? new Array(TASTE_DIMS).fill(0);
  model.v = v.map((x, i) => Math.round((x + k * vec[i]) * 1000) / 1000);
  if (sig.y) model.vn = (model.vn ?? 0) + 1;
}

// A story vector of data/vectors.json (int8 in base64, as written by the ingest) as numbers.
export function vecFromB64(b64) {
  const bin = atob(b64);
  const out = new Float32Array(bin.length);
  let n = 0;
  for (let i = 0; i < bin.length; i++) {
    const x = (bin.charCodeAt(i) << 24) >> 24; // byte → signed int8
    out[i] = x;
    n += x * x;
  }
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < out.length; i++) out[i] /= n;
  return out;
}

// Cosine between a story's vector and the taste vector; 0 until it has a few positives to go on.
export function tasteOf(model, vec) {
  const v = model.v;
  if (!TUNING.taste || !v || !vec || vec.length !== v.length || (model.vn ?? 0) < 3) return 0;
  return cosine(v, vec);
}

function cosine(a, b) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

// ---------- explicit preferences ----------

// Weight of a section key: its own setting, else its parent's, else 1 (normal).
export function sectionPref(profile, key) {
  const v = profile.sections[key] ?? profile.sections[key.split('/')[0]];
  return v ?? 1;
}

const containsKeyword = (text, kw) => kw && normalize(text).includes(normalize(kw));

// ---------- scoring ----------

// Points a story loses per hour: one every 8 h, half as fast in the sections where yesterday's story
// is still worth reading today.
const SLOW = /^(ciencia|tecnologia)(\/|$)/;
const hoursPerPoint = (story) => 8 * (SLOW.test(story.sections?.[0] ?? '') ? TUNING.slow : 1);

// Returns { score, interest, learned, reasons } or null when the story must not be shown.
// `interest`: the part of the score that is about the person (sections, what was learned, keywords,
// outlets), without the editorial signals (coverage, freshness).
export function scoreStory(story, profile, now = Date.now()) {
  if (profile.hidden[story.id] || profile.disliked[story.id]) return null;
  // A story told in both languages shows if any of its outlets writes in one the person reads.
  if (!(story.langs ?? [story.lang]).some((l) => profile.langs.includes(l))) return null;
  const sourceWeights = story.sources.map((s) => profile.sources[s.sourceId] ?? 0);
  if (sourceWeights.every((w) => w < 0)) return null;
  const text = `${story.title} ${story.summary ?? ''}`;
  if (profile.muteKeywords.some((k) => containsKeyword(text, k))) return null;

  const prefs = (story.sections ?? []).map((s) => sectionPref(profile, s));
  if (prefs.length && prefs.every((p) => p <= -2)) return null;
  const pref = prefs.length ? Math.max(...prefs) : 0.5;

  const feats = featuresOf(story);
  const taste = tasteOf(profile.model, story.vec);
  const learned = clamp(logit(profile.model, feats) + TUNING.tasteWeight * taste, -5, 5);
  const boost = profile.boostKeywords.filter((k) => containsKeyword(text, k)).length * 3;
  const sourceScore = Math.max(...sourceWeights) * 1.5;
  const coverage = Math.log2(story.sources.length) * 1.2;
  const ageH = story.publishedAt ? Math.max(0, (now - Date.parse(story.publishedAt)) / HOUR) : 36;
  const recency = -ageH / hoursPerPoint(story);
  const readPenalty = profile.read[story.id] ? -4 : 0;

  const interest = pref * 1.5 + learned + boost + sourceScore;
  const score = interest + coverage + recency + readPenalty + (story.aiSummary ? 0.3 : 0);
  return { score, interest, learned, reasons: reasons(profile, feats) };
}

// The two learned features that pull this story up the most, in words.
function reasons(profile, feats) {
  const top = Object.entries(feats)
    .map(([k, v]) => [k, (profile.model.w[k] ?? 0) * v])
    .filter(([, c]) => c > 0.25)
    .sort((a, b) => b[1] - a[1]);
  const out = [];
  for (const [k] of top) {
    const label = featureLabel(k);
    if (label && !out.includes(label)) out.push(label);
    if (out.length === 2) break;
  }
  return out;
}

export function featureLabel(key, sourceNames = {}) {
  const [kind, ...rest] = key.split(':');
  const v = rest.join(':');
  if (kind === 's') return SECTION_BY_ID[v.split('/')[0]] ? sectionLabel(v) : null;
  if (kind === 'src') return sourceNames[v] ?? v;
  if (kind === 'e' || kind === 'b' || kind === 'w') return v;
  return null;
}

// Sort by score, keep topics varied and slot in an exploration pick every EXPLORE_EVERY
// positions (a well-covered story the model does not expect you to like).
const EXPLORE_EVERY = 10;

export function rankStories(stories, profile, now = Date.now(), { explore = false } = {}) {
  const scored = [];
  for (const story of stories) {
    const r = scoreStory(story, profile, now);
    if (r) scored.push({ story, ...r });
  }
  scored.sort((a, b) => b.score - a.score);

  const pool = scored.slice(0, 400);
  const result = [];
  // "Not expected to like" = in the lower half of what was learned for this feed. (It used to be
  // `learned <= 0`, which almost nothing stays at once the model has learned a little: the picks
  // stopped showing up.)
  const learnedMedian = median(pool.map((s) => s.learned));
  const explorePool = explore
    ? pool.filter((s) => s.story.sources.length >= 2 && s.learned <= learnedMedian && !profile.read[s.story.id]).sort((a, b) => b.story.sources.length - a.story.sources.length)
    : [];
  while (pool.length) {
    if (explore && result.length % EXPLORE_EVERY === EXPLORE_EVERY - 1) {
      const pick = explorePool.find((s) => pool.includes(s));
      if (pick) {
        pool.splice(pool.indexOf(pick), 1);
        result.push({ ...pick, explore: true });
        continue;
      }
    }
    result.push(pickVaried(pool, result));
  }
  return result.concat(scored.slice(400));
}

function median(xs) {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor((s.length - 1) / 2)];
}

// Takes from `pool` (sorted by score) the best of its first 15 once two things cost points: being of
// the section of the last few stories (`result`), so that one does not fill the feed, and telling
// the same as one of them in other words. Only the last few count: what was shown further up does
// not push down for good the section the person reads the most.
const SAME_WINDOW = 8;
const SAME_FROM = 0.6; // cosine from which two stories are about the same thing

function pickVaried(pool, result) {
  const seenSections = {};
  for (const { story } of result.slice(-TUNING.sectionWindow)) seenSections[story.sections[0]] = (seenSections[story.sections[0]] ?? 0) + 1;
  const shown = TUNING.sameCost ? result.slice(-SAME_WINDOW).map((e) => e.story.vec).filter(Boolean) : [];
  let bestI = 0;
  let bestVal = -Infinity;
  for (let i = 0; i < Math.min(pool.length, 15); i++) {
    const { story, score } = pool[i];
    let val = score - TUNING.sectionCost * (seenSections[story.sections[0]] ?? 0);
    if (story.vec && shown.length) {
      const same = Math.max(...shown.map((v) => cosine(v, story.vec)));
      if (same > SAME_FROM) val -= (TUNING.sameCost * (same - SAME_FROM)) / (1 - SAME_FROM);
    }
    if (val > bestVal) {
      bestVal = val;
      bestI = i;
    }
  }
  return pool.splice(bestI, 1)[0];
}

// "Para mí" in Semana: the WEEK_TOP biggest topics of the week first, in their order, so the
// person never misses them; then the rest in the person's order. Interest as in the feed, plus
// WEEK_IMPORTANCE per doubling of the topic's importance (its weekly score): twice the coverage is
// worth a little more than one level of a section, so a topic the person loves gets in with a third
// of the coverage of the general ones, and one eight times bigger stays above it. Freshness does
// not count: the whole week is the window.
export const WEEK_IMPORTANCE = 2;
export const WEEK_TOP = 3;

export function rankWeek(stories, profile) {
  const importanceOf = (story) => Math.max(story.score ?? story.n ?? story.sources.length, 1);
  const pool = [];
  for (const story of stories) {
    const r = scoreStory(story, profile);
    if (!r) continue;
    pool.push({ story, importance: importanceOf(story), score: r.interest + WEEK_IMPORTANCE * Math.log2(importanceOf(story)), reasons: r.reasons });
  }
  // The biggest ones (of what the person did not filter out), in the order of importance.
  const top = [...pool].sort((a, b) => b.importance - a.importance).slice(0, WEEK_TOP);
  const rest = pool.filter((e) => !top.includes(e)).sort((a, b) => b.score - a.score);
  const result = top.map(({ importance, ...e }) => e);
  while (rest.length) {
    const { importance, ...e } = pickVaried(rest, result);
    result.push(e);
  }
  return result;
}

// What the model has learned, for the Ajustes page.
export function topFeatures(model, n = 12) {
  const entries = Object.entries(model.w).filter(([k]) => featureLabel(k));
  const pos = entries.filter(([, w]) => w > 0.3).sort((a, b) => b[1] - a[1]).slice(0, n);
  const neg = entries.filter(([, w]) => w < -0.3).sort((a, b) => a[1] - b[1]).slice(0, n);
  return { pos, neg };
}

// Keeps a feed in the order it was first drawn (`order`: story ids), so that coming back to the app or
// pressing "Ver más" does not move the stories the person was looking at (an opened story drops, what
// was learned changes). Stories the order does not know go after it, in their ranked order.
export function keepOrder(entries, order) {
  if (!order) return entries;
  const pos = new Map(order.map((id, i) => [id, i]));
  const at = (e) => pos.get(e.story.id) ?? Infinity;
  return entries.map((e, i) => [e, at(e), i]).sort((a, b) => a[1] - b[1] || a[2] - b[2]).map(([e]) => e);
}

// Alternative orders for a ranked list (filters already applied): newest first, or the
// stories covered by the most outlets first. 'foryou' keeps the personalised order.
export const SORTS = [
  ['foryou', 'Para ti'],
  ['recent', 'Más recientes'],
  ['coverage', 'Más medios'],
];

export function sortEntries(entries, mode) {
  if (mode !== 'recent' && mode !== 'coverage') return entries;
  const time = (e) => Date.parse(e.story.publishedAt) || 0;
  const byTime = (a, b) => time(b) - time(a);
  const cmp = mode === 'recent' ? byTime : (a, b) => b.story.sources.length - a.story.sources.length || byTime(a, b);
  return entries.map(({ explore, ...e }) => e).sort(cmp);
}
