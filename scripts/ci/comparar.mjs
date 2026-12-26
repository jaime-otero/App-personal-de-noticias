import { readFileSync } from 'node:fs';
const esc = (s) => s.replace(/%/g, '%25').replace(/\r/g, '').replace(/\n/g, '%0A');
const out = (t, s) => console.log(`::notice title=${t}::${esc(s)}`);
const nuevas = new Set(JSON.parse(readFileSync('/tmp/nuevas.json')).map((s) => s.id));
for (const s of JSON.parse(readFileSync('/tmp/main.json'))) nuevas.delete(s.id);
for (const v of ['main', 'nuevas']) {
  const d = JSON.parse(readFileSync(`/tmp/${v}-news.json`));
  const top = [...d.stories].sort((a, b) => b.sources.length - a.sources.length).slice(0, 40);
  out(`Edición ${v}`, readFileSync(`/tmp/${v}.log`, 'utf8') + '\n' + top.map((s) => `${s.sources.length} [${s.sections.slice(0, 3)}] ${s.title.slice(0, 80)}`).join('\n'));
  const img = d.stories.filter((s) => s.image).length;
  const big = d.stories.filter((s) => s.sources.length >= 6).slice(0, 5);
  out(`Grupos ${v}`, `con foto ${img}/${d.stories.length}\n` + big.map((s) => s.sources.map((x) => `${x.source}: ${x.title.slice(0, 70)}`).join('\n')).join('\n--\n'));
}
const d = JSON.parse(readFileSync('/tmp/nuevas-news.json'));
const mine = d.stories.filter((s) => s.sources.every((x) => nuevas.has(x.sourceId)));
out('Solo en fuentes nuevas', `${mine.length}\n` + mine.filter((_, i) => i % Math.ceil(mine.length / 70) === 0).map((s) => `${s.sources[0].sourceId} [${s.sections.slice(0, 3)}] ${s.title.slice(0, 85)}`).join('\n'));
