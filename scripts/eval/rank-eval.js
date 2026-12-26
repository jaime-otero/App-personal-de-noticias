// Offline evaluation of the personal ranking (web/lib/rank.js) with simulated readers.
//
//   node scripts/eval/rank-eval.js weekly/2026-W48.pool.json weekly/2026-W49.pool.json …
//
// The pools of the weekly archive (branch `datos`) hold every story of a week with its sections,
// outlets, publication time and vector. Each simulated reader has a hidden taste and visits the
// app twice a day: it sees the top of "Para ti" (the stories of the last 36 h), opens what it likes
// with some probability and likes some of what it opens; the app learns from that as it does in
// the browser. The score, over the last two weeks: of the unread stories the reader would open and
// that fit in ten cards, how many are in the top 10 (100 % = no order could do better). Counting
// against ten instead would punish the readers of a theme with only a few stories a day.

import { readFileSync } from 'node:fs';
import { rankStories, train, TUNING } from '../../web/lib/rank.js';
import { defaultProfile } from '../../web/lib/profile.js';
import { dot, fromInt8B64 } from '../ingest/embed.js';

const files = process.argv.slice(2);
if (!files.length) {
  console.error('Uso: node scripts/eval/rank-eval.js <semana>.pool.json …');
  process.exit(1);
}
const stories = files
  .flatMap((f) => Object.values(JSON.parse(readFileSync(f, 'utf8')).stories))
  .filter((s) => s.title && s.sections && s.publishedAt && s.sources?.length)
  .map((s) => ({ ...s, vec: s.vec ? Array.from(fromInt8B64(s.vec)) : null, sources: s.sources.map((x) => ({ ...x, sourceId: x.sourceId ?? x.source })) }))
  .sort((a, b) => a.publishedAt.localeCompare(b.publishedAt));

// Hidden tastes: section fans, and readers of themes that cross sections (named in the titles).
const inSec = (s, keys) => s.sections.some((k) => keys.some((x) => k === x || k.startsWith(`${x}/`)));
const theme = (re) => (s) => re.test(s.title);
const READERS = {
  'ciencia + NBA': (s) => inSec(s, ['ciencia', 'eeuu/nba']),
  'tecnología + economía': (s) => inSec(s, ['tecnologia', 'economia']),
  'deportes (no NBA)': (s) => inSec(s, ['deportes', 'espana/deportes']) && !inSec(s, ['eeuu/nba']),
  'Ucrania y Rusia': theme(/ucrania|ukrain|rusia|russia|putin|kremlin|zelensk|moscú|moscow/i),
  'IA y chips': theme(/\bIA\b|\bAI\b|inteligencia artificial|openai|chatgpt|nvidia|gemini|anthropic|chips?\b|semiconduct/i),
  'lo más cubierto': (s) => s.sources.length >= 4, // follows the big news, whatever they are about
  // Several unrelated tastes at once, like anyone.
  'Ucrania + ciclismo + física': (s) => READERS['Ucrania y Rusia'](s) || inSec(s, ['deportes/ciclismo', 'ciencia/fisica', 'ciencia/espacio']),
  'IA + tenis + clima': (s) => READERS['IA y chips'](s) || inSec(s, ['deportes/tenis', 'ciencia/clima']),
  'Oriente Medio': theme(/israel|gaza|iran|irán|hamas|hezbol|líbano|lebanon|siria|syria|yemen|arabia/i),
};

const P_OPEN = { yes: 0.6, no: 0.04 }; // chance of opening a story it likes / does not
const P_LIKE = 0.3; // of the opened ones it likes, how many get a ❤️
const SEEN = 20; // cards it scrolls through in a visit
const HOUR = 3.6e6;
const SAME = 0.6; // cosine from which two stories of the top 10 count as repeated

function rand(seed) {
  let x = seed;
  return () => (x = (x * 16807) % 2147483647) / 2147483647;
}

function simulate(likes, seed) {
  const rnd = rand(seed);
  const t0 = Date.parse(stories[0].publishedAt) + 36 * HOUR;
  const t1 = Date.parse(stories.at(-1).publishedAt);
  const profile = { ...defaultProfile(t0), onboarded: true };
  let hits = 0;
  let possible = 0;
  let repeated = 0;
  let sections = 0;
  let explored = 0;
  let visits = 0;
  for (let now = t0; now < t1; now += 12 * HOUR) {
    const pool = stories.filter((s) => {
      const t = Date.parse(s.publishedAt);
      return t <= now && t > now - 36 * HOUR;
    });
    const top = rankStories(pool, profile, now, { explore: true }).slice(0, SEEN);
    const scored = now > t1 - 14 * 24 * HOUR;
    if (scored) {
      visits++;
      const ten = top.slice(0, 10).map((e) => e.story);
      const wanted = (s) => likes(s) && !profile.read[s.id];
      hits += ten.filter(wanted).length;
      possible += Math.min(10, pool.filter(wanted).length);
      sections += new Set(ten.map((s) => s.sections[0].split('/')[0])).size;
      repeated += ten.filter((s, i) => s.vec && ten.slice(0, i).some((t) => t.vec && dot(s.vec, t.vec) > SAME)).length;
      explored += top.filter((e) => e.explore).length;
    }
    top.forEach(({ story }) => {
      const wants = likes(story);
      if (profile.read[story.id]) return;
      if (rnd() < (wants ? P_OPEN.yes : P_OPEN.no)) {
        profile.read[story.id] = now;
        train(profile.model, story, 'open', now);
        if (wants && rnd() < P_LIKE) train(profile.model, story, 'like', now);
      } else train(profile.model, story, 'pass', now);
    });
  }
  return { hit: hits / (possible || 1), sections: sections / visits, repeated: repeated / visits, explored: explored / visits };
}

// The ranking until December 2026, and each change added to the ones before it.
const OLD = { tasteWeight: 2.5, slow: 1, sectionWindow: Infinity, sameCost: 0 };
const VARIANTS = {
  antes: OLD,
  '+ gusto': { ...OLD, tasteWeight: TUNING.tasteWeight },
  '+ frescura': { ...OLD, tasteWeight: TUNING.tasteWeight, slow: TUNING.slow },
  '+ secciones': { ...OLD, tasteWeight: TUNING.tasteWeight, slow: TUNING.slow, sectionWindow: TUNING.sectionWindow },
  'ahora (+ sin repetir)': {},
};
const pct = (x) => `${(x * 100).toFixed(1).replace('.', ',')} %`;
const base = { ...TUNING, ...JSON.parse(process.env.TUNING ?? '{}') };
const SEEDS = [1, 2, 3];
console.log(`${stories.length} noticias. Por lector: de lo que abriría y cabe en 10 tarjetas, cuánto está en el top 10; secciones distintas y noticias repetidas en ese top 10, en las últimas 2 semanas (media de ${SEEDS.length} semillas)\n`);
const rows = [];
const total = {};
for (const [name, likes] of Object.entries(READERS)) {
  const row = { lector: name };
  for (const [v, knobs] of Object.entries(VARIANTS)) {
    Object.assign(TUNING, base, knobs);
    const runs = SEEDS.map((s) => simulate(likes, s));
    const avg = (k) => runs.reduce((a, r) => a + r[k], 0) / runs.length;
    const dec = (k) => avg(k).toFixed(1).replace('.', ',');
    total[v] = (total[v] ?? 0) + avg('hit') / Object.keys(READERS).length;
    row[v] = `${pct(avg('hit'))} · ${dec('sections')} s · ${dec('repeated')} r${avg('explored') ? '' : ' · sin ✨'}`;
  }
  rows.push(row);
}
Object.assign(TUNING, base);
rows.push({ lector: 'MEDIA', ...Object.fromEntries(Object.entries(total).map(([v, x]) => [v, pct(x)])) });
console.table(rows);
