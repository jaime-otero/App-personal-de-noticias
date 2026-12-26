import { test } from 'node:test';
import assert from 'node:assert/strict';
import { firstSentence, frontPage, importance } from '../web/lib/portada.js';
import { defaultProfile } from '../web/lib/profile.js';
import { SECTIONS } from '../web/lib/taxonomy.js';

const NOW = Date.parse('2026-12-26T12:00:00Z');
const story = (id, n, sections, { h = 2, ...extra } = {}) => ({
  id, title: `Noticia ${id}`, summary: '', lang: 'es', langs: ['es'], sections, image: `https://ex.com/${id}.jpg`,
  publishedAt: new Date(NOW - h * 3.6e6).toISOString(), aiSummary: `Resumen de la noticia número ${id} de hoy. Y algo más.`,
  sources: Array.from({ length: n }, (_, i) => ({ title: id, url: `https://m${i}.es/${id}`, source: `M${i}`, sourceId: `m${i}` })), ...extra,
});
const page = (stories, p = defaultProfile(NOW), skip) => frontPage(stories, p, SECTIONS, NOW, skip);

test('the most covered story opens the front page, whatever the person likes', () => {
  const p = defaultProfile(NOW);
  p.sections = { ciencia: 3, internacional: 0 };
  const list = [story('ciencia', 3, ['ciencia']), story('guerra', 14, ['internacional/europa']), story('liga', 20, ['deportes/futbol'])];
  assert.equal(page(list, p).main.id, 'guerra');
});

test('no story shows twice, and hidden, muted and skipped ones do not show', () => {
  const ids = SECTIONS.flatMap((s, i) => Array.from({ length: 6 }, (_, k) => story(`${s.id}${k}`, 2 + ((i + k) % 5), [s.id, 'economia'])));
  const p = defaultProfile(NOW);
  p.hidden.espana0 = NOW;
  p.muteKeywords = ['ciencia1'];
  const f = page(ids, p, (s) => s.id === 'eeuu2');
  const shown = [f.main, ...f.side, ...f.strip, ...f.blocks.flatMap((b) => b.stories)].map((s) => s.id);
  assert.equal(new Set(shown).size, shown.length);
  for (const id of ['espana0', 'ciencia1', 'eeuu2']) assert.ok(!shown.includes(id));
});

test('one field does not fill the top of the page', () => {
  const f = page([...Array.from({ length: 8 }, (_, k) => story(`p${k}`, 12, ['espana/politica'])), ...Array.from({ length: 6 }, (_, k) => story(`x${k}`, 3, [['ciencia', 'economia', 'tecnologia'][k % 3]]))]);
  const top = [f.main, ...f.side];
  assert.equal(top.length, 5);
  assert.equal(top.filter((s) => s.id.startsWith('p')).length, 2);
});

test('a hidden section has no block, and blocks follow the person’s order', () => {
  const list = SECTIONS.flatMap((s) => Array.from({ length: 5 }, (_, k) => story(`${s.id}${k}`, 2, [s.id])));
  const p = defaultProfile(NOW);
  p.sections.deportes = -2;
  const order = [...SECTIONS].reverse();
  const ids = frontPage(list, p, order, NOW).blocks.map((b) => b.section.id);
  assert.ok(!ids.includes('deportes'));
  assert.deepEqual(ids, order.map((s) => s.id).filter((id) => ids.includes(id)));
});

test('importance: outlets against age', () => {
  assert.ok(importance(story('a', 20, ['espana'], { h: 30 }), NOW) > importance(story('b', 3, ['espana'], { h: 1 }), NOW));
  assert.ok(importance(story('a', 6, ['espana'], { h: 40 }), NOW) < importance(story('b', 5, ['espana'], { h: 1 }), NOW));
});

test('firstSentence', () => {
  assert.equal(firstSentence('Rusia ha retomado los ataques contra Kiev. Hay un muerto.'), 'Rusia ha retomado los ataques contra Kiev.');
  assert.equal(firstSentence('El presidente de EE. UU. Donald Trump viaja a Pekín en enero. Verá a Xi.'), 'El presidente de EE. UU. Donald Trump viaja a Pekín en enero.');
  assert.equal(firstSentence('La Bolsa sube un 1.5 por ciento tras el dato de empleo'), 'La Bolsa sube un 1.5 por ciento tras el dato de empleo');
});
