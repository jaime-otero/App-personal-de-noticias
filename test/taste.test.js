import test from 'node:test';
import assert from 'node:assert/strict';
import { train, emptyModel, scoreStory, tasteOf, vecFromB64, rankStories } from '../web/lib/rank.js';
import { defaultProfile } from '../web/lib/profile.js';
import { toInt8B64, fromInt8B64 } from '../scripts/ingest/embed.js';

const unit = (i, dims = 384) => Array.from({ length: dims }, (_, j) => (j === i ? 1 : j === i + 1 ? 0.3 : 0));
const story = (id, title, vec, sections = ['internacional']) => ({ id, title, vec, sections, lang: 'es', sources: [{ sourceId: 'a', source: 'A', title, url: 'https://a.es' }], publishedAt: new Date(0).toISOString() });

test('vecFromB64 reads the vectors the ingest writes', () => {
  const v = Array.from({ length: 384 }, (_, i) => Math.sin(i));
  const b64 = toInt8B64(v);
  const a = vecFromB64(b64);
  const b = fromInt8B64(b64);
  assert.equal(a.length, 384);
  for (let i = 0; i < 384; i++) assert.ok(Math.abs(a[i] - b[i]) < 1e-6);
});

test('the taste waits for a few positives, then favours stories close in meaning', () => {
  const m = emptyModel(0);
  train(m, story('1', 'Uno', unit(0)), 'like', 0);
  train(m, story('2', 'Dos', unit(0)), 'like', 0);
  assert.equal(tasteOf(m, unit(0)), 0);
  train(m, story('3', 'Tres', unit(0)), 'open', 0);
  assert.ok(tasteOf(m, unit(0)) > 0.9);
  assert.ok(Math.abs(tasteOf(m, unit(100))) < 0.01);
});

test('a story with no word in common but the same meaning ranks above an unrelated one', () => {
  const p = defaultProfile(0);
  for (const id of ['a', 'b', 'c']) train(p.model, story(id, `Ucrania ${id}`, unit(0)), 'like', 0);
  const near = scoreStory(story('n', 'El Kremlin responde', unit(0)), p, 0);
  const far = scoreStory(story('f', 'La Liga arranca', unit(200)), p, 0);
  assert.ok(near.score > far.score + 1);
});

test('stories scrolled past teach a weak "no" for what they are about', () => {
  const m = emptyModel(0);
  train(m, story('x', 'Fichajes del mercado de invierno', null, ['deportes/futbol']), 'pass', 0);
  assert.ok(m.w['s:deportes/futbol'] < 0);
  assert.ok(m.w['w:fichajes'] < 0);
  assert.ok(m.w['w:fichajes'] > -0.1, 'weak: much less than a 👎');
});

test('"Para descubrir" keeps showing up after the model has learned', () => {
  const p = defaultProfile(0);
  const many = Array.from({ length: 40 }, (_, i) => ({ ...story(`s${i}`, `Noticia ${i} sobre ciencia`, null, [i % 2 ? 'ciencia' : 'deportes']), sources: [{ sourceId: 'a', source: 'A' }, { sourceId: 'b', source: 'B' }] }));
  for (const s of many.filter((s) => s.sections[0] === 'ciencia')) train(p.model, s, 'open', 0);
  for (const s of many.filter((s) => s.sections[0] === 'deportes')) train(p.model, s, 'pass', 0);
  assert.ok(rankStories(many, p, 0, { explore: true }).some((e) => e.explore));
});
