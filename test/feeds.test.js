import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseFeed } from '../scripts/ingest/parse.js';
import { feedReport } from '../scripts/ci/check-feeds.js';
import { SECTIONS } from '../web/lib/taxonomy.js';

const SRC = { id: 'x', name: 'X', lang: 'es', sections: [] };
const NOW = Date.parse('2026-12-27T12:00:00Z');

test('a photo inside the Atom content, or in an <image> of its own, is used', () => {
  const atom = `<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>A</title><link rel="alternate" href="https://ex.com/a"/>
    <summary>Texto</summary><content type="html">&lt;figure&gt;&lt;img src=&quot;https://ex.com/a.jpg?w=1&amp;amp;h=2&quot; /&gt;&lt;/figure&gt;</content></entry></feed>`;
  assert.equal(parseFeed(atom, SRC)[0].image, 'https://ex.com/a.jpg?w=1&h=2');
  const rss = '<rss><channel><item><title>B</title><link>https://ex.com/b</link><description>x</description><image>https://ex.com/b.jpg</image></item></channel></rss>';
  assert.equal(parseFeed(rss, SRC)[0].image, 'https://ex.com/b.jpg');
  const none = '<rss><channel><item><title>C</title><link>https://ex.com/c</link><description><![CDATA[<img src="data:image/gif;base64,R0">]]></description></item></channel></rss>';
  assert.equal(parseFeed(none, SRC)[0].image, null);
});

test('sources.json: ids are unique, addresses are https and sections exist', () => {
  const sources = JSON.parse(readFileSync(new URL('../sources.json', import.meta.url), 'utf8'));
  const known = new Set(SECTIONS.flatMap((s) => [s.id, ...s.subs.map((x) => x.key)]));
  assert.equal(new Set(sources.map((s) => s.id)).size, sources.length);
  assert.equal(new Set(sources.map((s) => s.url)).size, sources.length);
  for (const s of sources) {
    assert.match(s.url, /^https:\/\//, s.id);
    assert.ok(['es', 'en'].includes(s.lang), s.id);
    for (const sec of s.sections ?? []) assert.ok(known.has(sec), `${s.id}: ${sec}`);
  }
});

test('feedReport flags feeds that fail, stop or come empty', () => {
  const item = (h) => ({ title: 'T', image: null, summary: 'x', publishedAt: new Date(NOW - h * 3.6e6).toISOString() });
  assert.equal(feedReport(SRC, new Error('HTTP 403'), NOW).ok, false);
  assert.equal(feedReport(SRC, [], NOW).note, 'vacía');
  assert.equal(feedReport(SRC, [item(24 * 30)], NOW).note, 'parada');
  const fine = feedReport(SRC, [item(1), item(60)], NOW);
  assert.equal(fine.note, null);
  assert.match(fine.text, /2 noticias, 1 en 48 h, la última hace 1 h, foto 0 %, texto 100 %/);
});
