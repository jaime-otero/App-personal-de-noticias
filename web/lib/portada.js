// The front page: the same news for everyone, in order of importance, unlike Para ti. The profile
// only takes out what the person never wants to see (hidden stories, muted words, outlets and
// languages, hidden sections) and orders the section blocks.

import { scoreStory, sectionPref } from './rank.js';

const HOUR = 3.6e6;
const SIDE = 4;
const STRIP = 4;
const BLOCK = 4;
const POINTS = 5;
// Of the first stories (main and side), at most this many of one field.
const MAX_PER_FIELD = 2;

const isSport = (key) => /^deportes(\/|$)|^espana\/deportes$|^eeuu\/(nba|nfl|universitario)$/.test(key);
// What a story is about, to vary the top of the page: Spanish football is sport, not Spain.
const fieldOf = (story) => (isSport(story.sections?.[0] ?? '') ? 'deportes' : (story.sections?.[0] ?? '').split('/')[0]);

// Every doubling of the outlets that tell a story makes up for 18 hours of age. Sport counts half,
// as in Semana: it has far more outlets of its own than any other field.
export function importance(story, now) {
  const outlets = new Set(story.sources.map((s) => s.source ?? s.sourceId)).size * (fieldOf(story) === 'deportes' ? 0.5 : 1);
  const age = story.publishedAt ? Math.max(0, (now - Date.parse(story.publishedAt)) / HOUR) : 36;
  return Math.log2(1 + outlets) * 3 - age / 6;
}

// The first sentence, for "El día en un minuto". A full stop only ends it before a capital, and not
// after an initial or "EE. UU.".
export function firstSentence(text) {
  const m = /^.{30,}?(?<!\b(?:\p{L}|EE|UU|Sr|Sra|Dr|St|Mr|Ms))[.!?…]["»”']?(?=\s+["«“¿¡]?\p{Lu}|$)/u.exec(text.trim());
  return m ? m[0] : text.trim();
}

// → { main, side, strip, points: [{ story, text }], blocks: [{ section, stories }] }; no story shows
// twice. `sections`: the person's, in their order. `skip`: stories that must not show (spoilers).
export function frontPage(stories, profile, sections, now, skip = () => false) {
  const spanish = profile.langs.includes('es');
  const pool = stories
    .filter((s) => s.sources?.length && !skip(s) && scoreStory(s, profile, now))
    // Told only in English: it needs twice the outlets to go as high.
    .map((story) => ({ story, score: importance(story, now) - (spanish && !(story.langs ?? [story.lang]).includes('es') ? 3 : 0) }))
    .sort((a, b) => b.score - a.score)
    .map((e) => e.story);
  const used = new Set();
  const fields = {};
  const take = (n, ok = () => true) => {
    const out = [];
    for (const s of pool) {
      if (out.length === n) break;
      if (used.has(s) || !ok(s)) continue;
      used.add(s);
      fields[fieldOf(s)] = (fields[fieldOf(s)] ?? 0) + 1;
      out.push(s);
    }
    return out;
  };
  const varied = (s) => (fields[fieldOf(s)] ?? 0) < MAX_PER_FIELD;
  // The main story needs a photo, and is not sport: that has its own block.
  const main = take(1, (s) => s.image && fieldOf(s) !== 'deportes')[0] ?? take(1)[0] ?? null;
  const side = take(SIDE, varied);
  const strip = take(STRIP, (s) => s.image);
  const points = [main, ...side, ...strip]
    .filter((s) => s?.aiSummary)
    .slice(0, POINTS)
    .map((story) => ({ story, text: firstSentence(story.aiSummary) }));
  const blocks = [];
  for (const section of sections) {
    if (sectionPref(profile, section.id) <= -2) continue;
    const own = (s) => s.sections?.some((k) => k === section.id || k.startsWith(`${section.id}/`));
    // Its first section decides, so that a story about Spain's economy opens one block, not two.
    // Sport has its own block: in the ones of a country it only fills what the rest leaves.
    const first = (s) => own(s) && s.sections[0].split('/')[0] === section.id && (section.id === 'deportes' || fieldOf(s) !== 'deportes');
    const list = take(1, (s) => first(s) && s.image);
    for (const ok of [first, own]) list.push(...take(BLOCK - list.length, ok));
    if (list.length) blocks.push({ section, stories: list });
  }
  return { main, side, strip, points: points.length >= 3 ? points : [], blocks };
}
