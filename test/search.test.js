import test from 'node:test';
import assert from 'node:assert/strict';
import { matcher, searchStories, relatedTo } from '../web/lib/search.js';
import { followed, isFollowed, listFollows, mergeFollows, setFollow, MAX_FOLLOWS } from '../web/lib/follows.js';
import { defaultProfile, mergeProfiles, migrate, pruneProfile } from '../web/lib/profile.js';
import { namesIn } from '../web/lib/rank.js';

const story = (id, title, extra = {}) => ({ id, title, summary: '', sources: [{ title, url: 'https://ex.com', source: 'A', sourceId: 'a' }], publishedAt: '2026-12-26T10:00:00Z', ...extra });
const ids = (list) => list.map((s) => s.id);

test('search: every word, without accents, from the start of a word', () => {
  const s = story('1', 'Irán y Cuba negocian', { summary: 'La IA lo resume' });
  assert.equal(matcher('iran')(s), 3);
  assert.equal(matcher('CUBA negoc')(s), 3);
  assert.equal(matcher('cuba gaza')(s), 0);
  assert.equal(matcher('uba')(s), 0, 'not inside a word');
  assert.equal(matcher('ia')(s), 1, 'short words only whole: not "Iran"');
  assert.equal(matcher('ne')(s), 0);
  assert.equal(matcher('cuba')(story('2', 'El cubano que llegó a ministro')), 3);
  assert.equal(matcher('cuba')(story('3', 'Pau Cubarsí renueva')), 0);
  assert.equal(matcher('ciberataque')(story('4', 'Oleada de ciberataques')), 3);
  assert.equal(matcher('la guerra de cuba')(s), 0);
  assert.equal(matcher('el de cuba')(s), 3, 'joining words do not count');
  assert.equal(matcher(' ¿? '), null);
});

test('search: headlines first, of any outlet, and then the newest', () => {
  const list = [
    story('text', 'Otra cosa', { summary: 'Habla de Cuba', publishedAt: '2026-12-26T12:00:00Z' }),
    story('old', 'Cuba, hoy', { publishedAt: '2026-12-24T10:00:00Z' }),
    story('outlet', 'La isla', { sources: [{ title: 'La isla' }, { title: 'Cuba resists' }] }),
    story('no', 'Nada'),
  ];
  assert.deepEqual(ids(searchStories(list, 'cuba')), ['outlet', 'old', 'text']);
  assert.deepEqual(searchStories(list, ''), []);
});

test('related stories: by meaning, or by the names they share; never the story itself', () => {
  const v = (...x) => Float32Array.from(x);
  const me = story('me', 'Trump amenaza a Cuba', { vec: v(1, 0), ids: ['me', 'twin'] });
  const pool = [me, story('twin', 'x', { vec: v(1, 0) }), story('far', 'Trump y Cuba', { vec: v(0, 1) }), story('near', 'La Habana', { vec: v(0.8, 0.6) })];
  assert.deepEqual(ids(relatedTo(me, pool)), ['near']);
  const topic = story('t', 'El presidente Donald Trump amenaza a Cuba');
  assert.deepEqual(ids(relatedTo(topic, [story('a', 'La isla de Cuba espera a Donald Trump'), story('b', 'La isla de Cuba, a oscuras')])), ['a']);
});

test('namesIn keeps the names as the title writes them', () => {
  assert.deepEqual([...namesIn('El ataque de Rusia a Kyiv divide a la OTAN')], [['rusia', 'Rusia'], ['kyiv', 'Kyiv'], ['otan', 'OTAN']]);
});

test('following a topic: what is new since the last visit', () => {
  const p = defaultProfile(0);
  assert.ok(setFollow(p, '  fusión   nuclear ', true, 1000));
  assert.ok(isFollowed(p, 'fusion nuclear'));
  assert.equal(listFollows(p)[0].q, 'Fusión nuclear');
  assert.equal(setFollow(p, '¡!', true), false);
  const [f] = listFollows(p);
  const list = [story('a', 'La fusión nuclear avanza', { publishedAt: new Date(500).toISOString() }), story('b', 'Fusión nuclear en España', { publishedAt: new Date(2000).toISOString() })];
  const { stories, fresh } = followed(f, list);
  assert.deepEqual(ids(stories), ['b', 'a']);
  assert.deepEqual([...fresh], ['b']);
  setFollow(p, 'fusion nuclear', false, 3000);
  assert.equal(isFollowed(p, 'Fusión nuclear'), false);
  for (let i = 0; i < MAX_FOLLOWS; i++) assert.ok(setFollow(p, `tema ${i}`, true));
  assert.equal(setFollow(p, 'uno más', true), false);
});

test('topics followed travel between devices: the newest change wins', () => {
  const a = { cuba: { q: 'Cuba', t: 1, seen: 50 }, gaza: { q: 'Gaza', t: 5, seen: 5 } };
  const b = { cuba: { q: 'Cuba', t: 1, seen: 90 }, gaza: { t: 9, x: 1 }, ia: { q: 'IA', t: 2, seen: 2 } };
  assert.deepEqual(mergeFollows(a, b), { cuba: { q: 'Cuba', t: 1, seen: 90 }, gaza: { t: 9, x: 1 }, ia: { q: 'IA', t: 2, seen: 2 } });
  const old = migrate({ v: 2, liked: {} }); // a profile saved before topics could be followed
  setFollow(old, 'Cuba', true, 10);
  const merged = mergeProfiles(defaultProfile(0), old);
  assert.ok(isFollowed(merged, 'cuba'));
  merged.follows.x = { t: 0, x: 1 };
  assert.deepEqual(Object.keys(pruneProfile(merged, 40 * 864e5).follows), ['cuba']);
});
