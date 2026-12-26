// Finding stories by their words (the search page and the topics the person follows) and by what
// they are about (the related ones on a story's page).

import { normalize } from './tokens.js';
import { entities } from './rank.js';

const wordsOf = (text) => normalize(text ?? '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);

// A long word also finds the ones that start with it ("ciberataque", "ciberataques"). One of three or
// four letters, only with a plural or a demonym after it: "Cuba" finds "cubano" and not "Cubarsí".
// A shorter one ("IA", "UE"), only itself.
const ENDINGS = new Set(['', 's', 'es', 'n', 'ns', 'an', 'ans', 'no', 'na', 'nos', 'nas', 'i', 'ies', 'ian', 'ians']);
const hits = (words, q) => words.some((w) => w === q || (q.length > 2 && w.startsWith(q) && (q.length > 4 || ENDINGS.has(w.slice(q.length)))));

// Joining words the person may type and that say nothing.
const EMPTY = new Set(['de', 'del', 'la', 'el', 'los', 'las', 'y', 'en', 'a', 'the', 'of', 'and', 'in']);

// A function that tells how well a story matches: 0 no, 1 somewhere in its texts, 2 in a headline of
// some outlet, 3 in its own headline. Every word has to be there. Null when there is nothing to look for.
export function matcher(query) {
  const all = wordsOf(query);
  const useful = all.filter((w) => !EMPTY.has(w));
  const qs = useful.length ? useful : all;
  if (!qs.length) return null;
  const every = (words) => qs.every((q) => hits(words, q));
  return (story) => {
    const { title, headlines, all } = wordsIn(story);
    return every(title) ? 3 : every(headlines) ? 2 : every(all) ? 1 : 0;
  };
}

// The words of a story, split once: the search goes over thousands of them on every letter typed.
const cache = new WeakMap();
function wordsIn(story) {
  let w = cache.get(story);
  if (!w) {
    const title = wordsOf(story.title);
    const headlines = title.concat(...(story.sources ?? []).map((s) => wordsOf(s.title)));
    w = { title, headlines, all: headlines.concat(wordsOf(story.summary), wordsOf(story.aiSummary)) };
    cache.set(story, w);
  }
  return w;
}

// The stories that match: first the ones with the words in a headline, and the newest first.
export function searchStories(stories, query) {
  const match = matcher(query);
  if (!match) return [];
  const tier = (m) => (m > 1 ? 1 : 0);
  return stories
    .map((story) => ({ story, m: match(story) }))
    .filter((e) => e.m)
    .sort((a, b) => tier(b.m) - tier(a.m) || (b.story.publishedAt ?? '').localeCompare(a.story.publishedAt ?? ''))
    .map((e) => e.story);
}

// Stories about the same as `story`, the closest first: by meaning if both have a vector, else by the
// names their headlines share.
const NEAR = 0.5;
export function relatedTo(story, stories, n = 6) {
  const names = new Set(entities(story.title));
  const closeness = (s) => {
    if (story.vec && s.vec) {
      let dot = 0;
      for (let i = 0; i < s.vec.length; i++) dot += s.vec[i] * story.vec[i];
      return dot >= NEAR ? dot : 0;
    }
    const shared = entities(s.title).filter((e) => names.has(e)).length;
    return shared >= Math.min(2, names.size) ? shared : 0;
  };
  const own = new Set([story.id, ...(story.ids ?? [])]);
  return stories
    .filter((s) => !own.has(s.id))
    .map((s) => ({ s, c: closeness(s) }))
    .filter((e) => e.c > 0)
    .sort((a, b) => b.c - a.c)
    .slice(0, n)
    .map((e) => e.s);
}
