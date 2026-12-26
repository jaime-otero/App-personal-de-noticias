// Reads every feed of sources.json (or of the JSON file given) once and says how each one answers:
// how many stories, how old the newest is, how many carry a photo and a summary. Used by the "Probar fuentes" workflow
// before adding a source, because many outlets only answer from a real server.
//
//   npm run feeds:check [-- file.json]
//
// It never fails because of a feed: an outlet that is down today must not block a pull request.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { readFeed } from '../ingest/parse.js';
import { fetchText } from '../ingest/fetch.js';

const STALE_DAYS = 14;

// One line about a feed: { id, ok, note, text }. `note` flags what needs a look.
export function feedReport(source, items, now = Date.now()) {
  if (items instanceof Error) return { id: source.id, ok: false, note: 'no responde', text: String(items.message).slice(0, 120) };
  const dates = items.map((a) => Date.parse(a.publishedAt)).filter(Number.isFinite);
  const hours = dates.length ? Math.round((now - Math.max(...dates)) / 3.6e6) : null;
  const share = (fn) => (items.length ? Math.round((100 * items.filter(fn).length) / items.length) : 0);
  const recent = dates.filter((d) => now - d < 48 * 3.6e6).length;
  const note = !items.length ? 'vacía' : hours == null ? 'sin fechas' : hours > STALE_DAYS * 24 ? 'parada' : null;
  const age = hours == null ? '—' : hours > 72 ? `${Math.round(hours / 24)} días` : `${hours} h`;
  const text = `${items.length} noticias, ${recent} en 48 h, la última hace ${age}, foto ${share((a) => a.image)} %, texto ${share((a) => a.summary)} %`;
  return { id: source.id, ok: true, note, text, sample: items[0]?.title };
}

async function main() {
  const file = process.argv[2] ?? fileURLToPath(new URL('../../sources.json', import.meta.url));
  const sources = JSON.parse(await readFile(file, 'utf8'));
  const reports = new Array(sources.length);
  let next = 0;
  const worker = async () => {
    while (next < sources.length) {
      const i = next++;
      const src = sources[i];
      reports[i] = feedReport(src, await fetchText(src.url).then((body) => readFeed(body, src)).catch((err) => (err instanceof Error ? err : new Error(String(err)))));
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  const lines = reports.map((r) => `${r.ok ? (r.note ? '⚠' : '✓') : '✗'} ${r.id}: ${r.note ? `${r.note}. ` : ''}${r.text}${r.sample ? ` | ${r.sample.slice(0, 70)}` : ''}`);
  console.log(lines.join('\n'));
  const bad = reports.filter((r) => r.note).length;
  // As an annotation too, so the result shows on the pull request without opening the log.
  if (process.env.GITHUB_ACTIONS) {
    const esc = (s) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
    for (let i = 0; i < lines.length; i += 25) console.log(`::notice title=Fuentes ${i + 1}-${Math.min(i + 25, lines.length)} de ${lines.length} (${bad} por mirar)::${esc(lines.slice(i, i + 25).join('\n'))}`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
