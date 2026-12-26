import { loadProfile, saveProfile, pruneProfile, defaultProfile, migrate, isOn, listOf, setFlag, toRemote, mergeProfiles, orderedSections, moveSection } from './lib/profile.js';
import { rankStories, rankWeek, sortEntries, keepOrder, vecFromB64, SORTS, train, topFeatures, featureLabel, sectionPref, scoreStory, emptyModel } from './lib/rank.js';
import { SECTIONS, SECTION_BY_ID, sectionLabel } from './lib/taxonomy.js';
import { isSpoiler } from './lib/spoilers.js';
import { frontPage } from './lib/portada.js';
import { applyCorrections, setCorrection, clearCorrection, listCorrections } from './lib/corrections.js';

const PAGE = 30;
const SESSION = Date.now();
const state = { frozen: null, data: null, profile: pruneProfile(loadProfile()), account: null, route: { view: 'portada' }, limit: PAGE, revealed: new Set(), weekly: { index: null, weeks: new Map(), week: null } };
const $main = document.getElementById('main');
const $tabs = document.getElementById('tabs');
const $subtabs = document.getElementById('subtabs');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const safeUrl = (u) => (/^https?:\/\//i.test(u ?? '') ? u : '#');
// The drawn icons of index.html.
const icon = (name) => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const rtf = new Intl.RelativeTimeFormat('es', { numeric: 'auto', style: 'short' });

function timeAgo(iso) {
  if (!iso) return '';
  const mins = Math.round((Date.parse(iso) - Date.now()) / 6e4);
  if (mins > -60) return rtf.format(Math.min(mins, 0), 'minute');
  if (mins > -1440) return rtf.format(Math.round(mins / 60), 'hour');
  return rtf.format(Math.round(mins / 1440), 'day');
}

// `undo`: shows a "Deshacer" button (and keeps the message longer) that calls it once.
function toast(text, undo) {
  document.querySelector('.toast.undo')?.remove(); // one undo at a time: the newest
  const el = Object.assign(document.createElement('div'), { className: `toast${undo ? ' undo' : ''}`, textContent: text, role: 'status' });
  if (undo) {
    const btn = Object.assign(document.createElement('button'), { textContent: 'Deshacer' });
    btn.addEventListener('click', () => {
      el.remove();
      undo();
    });
    el.append(' ', btn);
  }
  document.body.append(el);
  setTimeout(() => el.remove(), undo ? 6000 : 2600);
}

// prefs = an explicit preference changed (decides which copy wins when syncing).
// sync = a change other devices should get; it stays pending (sync.dirty) until a push succeeds.
function persist({ prefs = false, sync = true } = {}) {
  const now = Date.now();
  state.profile.updatedAt = now;
  if (prefs) state.profile.prefsAt = now;
  if (sync) state.profile.sync.dirty = now;
  saveProfile(state.profile);
  if (sync) scheduleSync();
}

const sourceNames = () => Object.fromEntries((state.data?.sources ?? []).map((s) => [s.id, s.name]));

// ---------- routing ----------

function parseRoute() {
  const h = decodeURIComponent(location.hash.replace(/^#\/?/, ''));
  const [view, sec, sub] = h.split('/');
  if (view === 's' && SECTION_BY_ID[sec]) return { view: 'section', sec, sub: SECTION_BY_ID[sec].subs.some((s) => s.id === sub) ? sub : null };
  if (['parati', 'megusta', 'guardados', 'ajustes'].includes(view)) return { view: view === 'parati' ? 'foryou' : view };
  return { view: 'portada' };
}

// The views that show the edition, or its week: the others are lists of the person's and Ajustes.
const inFeed = () => ['portada', 'foryou', 'section'].includes(state.route.view);

window.addEventListener('hashchange', () => {
  if (location.hash.startsWith('#sync=')) return linkSync(location.hash.slice(6));
  state.route = parseRoute();
  state.limit = PAGE;
  state.frozen = null;
  render();
  window.scrollTo({ top: 0 });
});

// Desktop: the tab bars hide their scrollbar, so let the mouse wheel and a click-drag scroll them sideways.
function scrollableSideways(bar) {
  bar.addEventListener(
    'wheel',
    (e) => {
      if (e.ctrlKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return; // trackpads already scroll sideways
      const max = bar.scrollWidth - bar.clientWidth;
      if (max <= 0 || (e.deltaY < 0 && bar.scrollLeft <= 0) || (e.deltaY > 0 && bar.scrollLeft >= max - 1)) return;
      e.preventDefault();
      bar.scrollLeft += e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    },
    { passive: false },
  );
  let drag = null;
  bar.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button === 0) drag = { x: e.clientX, left: bar.scrollLeft, moved: false };
  });
  bar.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x;
    if (!drag.moved && Math.abs(dx) < 5) return;
    if (!drag.moved) bar.setPointerCapture(e.pointerId);
    drag.moved = true;
    bar.scrollLeft = drag.left - dx;
  });
  let suppressClickUntil = 0;
  bar.addEventListener('click', (e) => {
    if (performance.now() < suppressClickUntil) e.preventDefault(); // a drag isn't a tap on the tab under the cursor
  }, true);
  const end = () => {
    if (drag?.moved) suppressClickUntil = performance.now() + 100;
    drag = null;
  };
  bar.addEventListener('pointerup', end);
  bar.addEventListener('pointercancel', () => (drag = null));
  bar.addEventListener('dragstart', (e) => e.preventDefault()); // links would otherwise start a native drag
}
scrollableSideways($tabs);
scrollableSideways($subtabs);

// ---------- data ----------

// The meaning of each story (its embedding), for the taste part of the ranking. Optional: without
// it (an old edition, the file missing) the ranking goes on with words alone.
async function fetchVectors() {
  try {
    const res = await fetch('data/vectors.json', { cache: 'no-cache' });
    return res.ok ? (await res.json()).vectors ?? {} : {};
  } catch {
    return {};
  }
}

function attachVectors(data, vectors) {
  for (const s of data.stories) if (vectors[s.id]) s.vec = vecFromB64(vectors[s.id]);
}

async function loadData() {
  try {
    const vectors = fetchVectors();
    const res = await fetch('data/news.json', { cache: 'no-cache' });
    if (res.status === 401) return goLogin();
    if (!res.ok) throw new Error(res.status);
    state.data = await res.json();
    attachVectors(state.data, await vectors);
  } catch {
    $main.innerHTML = `<div class="empty"><p>No se han podido cargar las noticias.</p><p class="muted">Comprueba la conexión o vuelve a intentarlo en un rato.</p></div>`;
    return;
  }
  showUpdated();
  render();
  if (savedView) restoreScroll(savedView);
  if (!state.profile.onboarded && !location.hash.startsWith('#sync=')) openOnboarding();
}

const goLogin = () => location.assign(`/login?next=${encodeURIComponent(location.pathname + location.hash)}`);

// With login enabled, the account's own sync code replaces any device link: the profile is
// merged into the account and follows the person to every device where they log in.
// Returns true when it already pulled, so boot does not pull twice.
async function initAccount() {
  try {
    const res = await fetch('api/me', { cache: 'no-store' });
    if (res.status === 401) return goLogin();
    if (!res.ok) return;
    state.account = await res.json();
  } catch {
    return;
  }
  const code = state.account?.sync;
  if (!code || state.profile.sync.code === code) return;
  state.profile.sync = { code, lastPull: 0, lastPush: 0 };
  saveProfile(state.profile);
  const pulled = await pull();
  if (pulled) {
    // The account already has a profile: no need for the welcome questions on this device.
    state.profile.onboarded = true;
    document.getElementById('onboarding').close?.();
  }
  persist({ sync: false });
  return pulled;
}

function logout() {
  if (!confirm('¿Cerrar sesión? Tus gustos siguen guardados en tu cuenta.')) return;
  try {
    localStorage.clear();
  } catch {}
  location.assign('/logout');
}

const longDay = new Intl.DateTimeFormat('es', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
function showUpdated() {
  if (!state.data) return;
  const day = longDay.format(new Date());
  document.getElementById('today').textContent = day[0].toUpperCase() + day.slice(1);
  document.getElementById('updated').innerHTML = `<span class="long">Actualizado </span>${esc(timeAgo(state.data.generatedAt))}`;
}

// ---------- new editions while the app is open ----------

const CHECK_EVERY = 10 * 60e3;
let lastCheck = Date.now();

// Polls the tiny meta.json; if a newer edition exists, offers it without touching the page.
async function checkForUpdate() {
  if (!state.data) return;
  lastCheck = Date.now();
  try {
    const res = await fetch('data/meta.json', { cache: 'no-store' });
    if (!res.ok) return;
    const meta = await res.json();
    if (Date.parse(meta.generatedAt) > Date.parse(state.data.generatedAt)) showNewEdition();
  } catch {
    /* offline: try again later */
  }
}

function showNewEdition() {
  if (document.getElementById('new-edition')) return;
  const btn = Object.assign(document.createElement('button'), { id: 'new-edition', className: 'new-edition', textContent: 'Hay noticias nuevas · Actualizar' });
  btn.style.top = `${document.querySelector('.top').offsetHeight + 8}px`; // below the tabs and subtabs
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      const vectors = fetchVectors();
      const res = await fetch('data/news.json', { cache: 'no-cache' });
      if (!res.ok) throw new Error(res.status);
      state.data = await res.json();
      attachVectors(state.data, await vectors);
      state.limit = PAGE;
      state.frozen = null;
      state.weekly = { index: null, weeks: new Map(), week: state.weekly.week };
      showUpdated();
      render();
      window.scrollTo({ top: 0 });
      btn.remove();
    } catch {
      btn.disabled = false;
      toast('No se han podido cargar las noticias nuevas');
    }
  });
  document.body.append(btn);
}

setInterval(showUpdated, 60e3);
setInterval(checkForUpdate, CHECK_EVERY);

// A weekly topic can share its id with a story of "Ahora" (its lead story still in the edition): in
// "Semana" the card is the topic, and that is the one to like, save or redraw.
const inWeekView = () => feedMode === 'week' && inFeed();
const weeklyStory = (id) => state.weekly.weeks.get(state.weekly.week)?.stories[id];
const findStory = (id) =>
  (inWeekView() && weeklyStory(id)) ||
  (state.data?.stories.find((s) => s.id === id) ?? weeklyStory(id) ?? state.profile.liked[id]?.d ?? state.profile.saved[id]?.d);
const inSection = (story, key) => (story.sections ?? []).some((s) => s === key || s.startsWith(`${key}/`));

// ---------- views ----------

const href = (route) => (route.view === 'section' ? `#/s/${route.sec}${route.sub ? `/${route.sub}` : ''}` : route.view === 'portada' ? '#/' : route.view === 'foryou' ? '#/parati' : `#/${route.view}`);

function tabsHtml() {
  const r = state.route;
  const tabs = [[{ view: 'portada' }, 'Portada'], [{ view: 'foryou' }, 'Para ti']];
  for (const s of orderedSections(state.profile)) if (sectionPref(state.profile, s.id) > -2) tabs.push([{ view: 'section', sec: s.id }, s.label]);
  return tabs
    .map(([route, label]) => {
      const active = route.view === r.view && route.sec === r.sec;
      return `<a class="tab${active ? ' active' : ''}" href="${href(route)}"${active ? ' aria-current="page"' : ''}>${esc(label)}</a>`;
    })
    .join('');
}

function subtabsHtml() {
  const r = state.route;
  if (r.view !== 'section') return '';
  const sec = orderedSections(state.profile).find((s) => s.id === r.sec);
  const subs = sec.subs.filter((s) => sectionPref(state.profile, s.key) > -2);
  return [{ id: null, label: 'Todo' }, ...subs]
    .map((s) => `<a class="subtab${r.sub === s.id ? ' active' : ''}" href="${href({ view: 'section', sec: r.sec, sub: s.id })}">${esc(s.label)}</a>`)
    .join('');
}

// What a story is about, over its headline: its section, or the subsection while browsing one.
function kicker(story) {
  const r = state.route;
  const keys = story.sections ?? [];
  if (r.view !== 'section') return keys[0] ? sectionLabel(keys[0].split('/')[0]) : '';
  const here = keys.find((k) => k.startsWith(`${r.sec}/`) && k !== `${r.sec}/${r.sub}`);
  const other = keys.find((k) => k.split('/')[0] !== r.sec);
  return here ? sectionLabel(here) : other ? sectionLabel(other, { withParent: true }) : '';
}

const actButton = (act, name, label, title, pressed) =>
  `<button data-act="${act}"${pressed == null ? '' : ` aria-pressed="${pressed}"`} aria-label="${label}" title="${title}">${icon(name)}</button>`;

// `size`: 'main' (the story that opens a page: big photo and headline), 'wide' (photo beside the
// text), 'tile' (photo over a short text), 'row' (small photo at the side) or 'line' (no photo).
// Tiles and lines, on the front page, keep their buttons in the ⋯ menu.
function storyCard(entry, size = 'row') {
  const story = entry.story ?? entry;
  const p = state.profile;
  const [first, ...rest] = story.sources;
  const read = p.read[story.id] ? ' read' : '';
  const attrs = `data-id="${esc(story.id)}" data-size="${size}"`;
  // Weekly archive topics keep a few outlets and the count over the week (n); the date says more
  // than "hace 4 días", and how many days the topic lasted.
  const more = (story.n ?? story.sources.length) - 1;
  const when = story.n != null ? `${dayLabel(story.publishedAt)}${story.days > 1 ? ` · ${story.days} días` : ''}` : timeAgo(story.publishedAt);

  if (p.spoilers.nba && !state.revealed.has(story.id) && isSpoiler(story, p.spoilers.extra)) {
    return `<article class="card ${size} spoiler" ${attrs}>
      <div class="body">
        <p class="kicker">NBA</p>
        <p class="spoiler-msg">Posible spoiler de la NBA</p>
        <p class="meta">${esc(first.source)} · ${when}</p>
        <div class="actions"><button data-act="reveal">Mostrar</button><button data-act="hide">Ocultar</button></div>
      </div>
    </article>`;
  }

  const front = state.route.view === 'portada' && feedMode === 'now';
  const short = front && size !== 'main';
  const text = short
    ? ''
    : story.aiSummary
      ? `<p class="summary${size === 'row' ? ' clamp' : ''}">${esc(story.aiSummary)} <span class="badge" title="Resumen generado con IA a partir de los titulares y extractos de los medios">IA</span></p>`
      : story.summary
        ? `<p class="summary clamp">${esc(story.summary)}</p>`
        : '';
  const why = entry.explore
    ? `<span class="why explore" title="Algo distinto a lo habitual, para que no te pierdas nada importante">Para descubrir</span>`
    : (entry.reasons ?? []).length
      ? `<span class="why" title="Por lo que has marcado con me gusta, guardado o leído">Te interesa: ${esc(entry.reasons.join(', '))}</span>`
      : '';
  const about = kicker(story);
  const top = about || why ? `<p class="kicker">${esc(about)}${about && why ? ' ' : ''}${why}</p>` : '';
  // Weekly topics that go on from the week before link to it.
  const prev = story.prev
    ? `<p class="prevweek"><button data-act="week" data-week="${esc(story.prev.week)}" title="${esc(story.prev.title)}">Viene de la semana pasada</button> <span class="muted">${story.prev.n} ${story.prev.n === 1 ? 'medio' : 'medios'} entonces</span></p>`
    : '';
  // The time never breaks in two ("hace 3" / "h").
  const outlets = `<strong>${esc(first.source)}</strong>${more > 0 ? ` y ${more} más` : ''} · ${when.split(' · ').map((x) => x.replace(/ /g, '\u00a0')).join(' · ')}`;
  const meta = rest.length
    ? `<details class="others"><summary class="meta" title="Ver cómo lo cuenta cada medio">${outlets}</summary><ul>${rest
        .map((s) => `<li><a href="${esc(safeUrl(s.url))}" target="_blank" rel="noopener" data-open="${esc(story.id)}"><strong>${esc(s.source)}</strong> · ${esc(s.title)}</a></li>`)
        .join('')}</ul></details>`
    : `<p class="meta">${outlets}</p>`;
  const liked = isOn(p.liked, story.id);
  const saved = isOn(p.saved, story.id);
  const menu = actButton('menu', 'more', 'Más opciones', 'Más opciones');
  const actions = short
    ? menu
    : actButton('like', liked ? 'heart-full' : 'heart', 'Me gusta', 'Me gusta: verás más noticias así', liked) +
      actButton('dislike', 'less', 'No me interesa', 'No me interesa: verás menos noticias así') +
      actButton('save', saved ? 'saved' : 'save', saved ? 'Guardada' : 'Guardar', saved ? 'Guardada: quitar de Guardados' : 'Guardar para leer después', saved) +
      menu;
  const photo = story.image && size !== 'line';
  return `<article class="card ${size}${read}${short ? ' short' : ''}" ${attrs}>
    ${photo ? `<img class="thumb" src="${esc(safeUrl(story.image))}" alt=""${size === 'main' ? '' : ' loading="lazy"'} referrerpolicy="no-referrer" onerror="this.remove()">` : ''}
    <div class="body">
      ${top}
      <h2><a href="${esc(safeUrl(first.url))}" target="_blank" rel="noopener" data-open="${esc(story.id)}">${esc(story.title)}</a></h2>
      ${text}
      ${prev}
      <div class="foot">${meta}<div class="card-actions">${actions}</div></div>
    </div>
  </article>`;
}

// A feed opens with a big story, and has another with a wide photo every few rows.
const WIDE_EVERY = 7;
const sizeAt = (i, story) => (i === 0 ? 'main' : i % WIDE_EVERY === 0 && story.image ? 'wide' : 'row');

function listHtml(entries, emptyMsg) {
  if (!entries.length) return `<div class="empty"><p>${emptyMsg}</p></div>`;
  const page = entries.slice(0, state.limit);
  return `<div class="list">${page.map((e, i) => storyCard(e, sizeAt(i, e.story ?? e))).join('')}</div>${entries.length > page.length ? `<button class="more" data-act="more">Ver más</button>` : ''}`;
}

const collapsed = (() => {
  try {
    return new Set(JSON.parse(localStorage.getItem('midiario.collapsed') ?? '[]'));
  } catch {
    return new Set();
  }
})();

// How the feeds (Para ti and sections) are ordered; a per-device choice.
let sortMode = (() => {
  try {
    const v = localStorage.getItem('midiario.sort');
    return SORTS.some(([id]) => id === v) ? v : 'foryou';
  } catch {
    return 'foryou';
  }
})();

// Every feed (Para ti, sections, subsections) shows either the latest stories or the most important
// ones of a week. Per visit: the app always opens on "Ahora".
let feedMode = 'now';
// In "Semana": every topic, or only the ones the person has not opened. Per visit too.
let weekFilter = 'all';
// In "Semana": the most important topics, or the person's order ("Para mí"); a per-device choice.
let weekOrder = (() => {
  try {
    return localStorage.getItem('midiario.weekorder') === 'me' ? 'me' : 'top';
  } catch {
    return 'top';
  }
})();

const modeBar = () =>
  `<div class="modebar" role="group" aria-label="Qué noticias ver">${[['now', 'Ahora'], ['week', 'Semana']]
    .map(([id, label]) => `<button data-mode="${id}" aria-pressed="${feedMode === id}">${label}</button>`)
    .join('')}</div>`;

const sortBar = () =>
  `<div class="sortbar" role="group" aria-label="Ordenar noticias">${SORTS.map(([id, label]) => `<button data-sort="${id}" aria-pressed="${sortMode === id}">${label}</button>`).join('')}</div>`;

// What to see (Ahora or Semana) and in which order, on one line.
const tools = (order = '') => `<div class="tools">${modeBar()}${order}</div>`;

function feedHtml(ranked, emptyMsg) {
  // The order the feed was first drawn in stays while the person is on it (see keepOrder).
  const key = `${href(state.route)} ${sortMode}`;
  const entries = keepOrder(sortEntries(ranked, sortMode), state.frozen?.key === key ? state.frozen.order : null);
  state.frozen = { key, order: entries.map((e) => e.story.id) };
  return listHtml(entries, emptyMsg);
}

// A collapsible AI summary; `id` remembers whether it was folded.
function briefingBox(id, title, text, note) {
  return `<details class="briefing" data-briefing="${esc(id)}"${collapsed.has(id) ? '' : ' open'}>
    <summary><h2>${esc(title)}</h2><span class="badge">IA</span></summary>
    <p class="summary clamp">${esc(text)}</p>
    <p class="muted small">${note} Puede contener errores: abre las fuentes para contrastar.</p>
  </details>`;
}

function briefingHtml(key, title) {
  const b = state.data.briefings?.[key];
  if (!b) return '';
  return briefingBox(key, title, b.text, `Resumen generado con IA ${timeAgo(b.at)} a partir de los titulares de los medios.`);
}

// "La semana en …": Para ti, each section (not its subsections) and the NBA, as in "Ahora".
function weeklyBriefingHtml(week, key) {
  const b = week.briefings?.[key];
  if (!b) return '';
  const title = key === 'all' ? 'Lo importante de la semana' : key === 'eeuu/nba' ? 'La semana · NBA (sin resultados)' : `La semana · ${sectionLabel(key)}`;
  const note = b.final
    ? 'Resumen de la semana generado con IA a partir de sus noticias más importantes.'
    : `Resumen provisional generado con IA ${timeAgo(b.at)}: se rehace cada día hasta que acaba la semana.`;
  return briefingBox(`week:${key}`, title, b.text, note);
}

function sectionView() {
  const { sec, sub } = state.route;
  const key = sub ? `${sec}/${sub}` : sec;
  const s = SECTION_BY_ID[sec];
  if (feedMode === 'week') return tools() + weeklyView(key);
  const briefing = !sub ? briefingHtml(sec, `Lo importante · ${s.label}`) : key === 'eeuu/nba' ? briefingHtml(key, 'Lo importante · NBA (sin resultados)') : '';
  const stories = state.data.stories.filter((st) => inSection(st, key));
  return tools(sortBar()) + briefing + feedHtml(rankStories(stories, state.profile), 'No hay noticias de esta sección ahora mismo.');
}

// ---------- front page ----------

function frontHtml() {
  const p = state.profile;
  const spoiler = (s) => p.spoilers.nba && !state.revealed.has(s.id) && isSpoiler(s, p.spoilers.extra);
  // Dated by the edition, not by the clock: it does not move until there is a new one.
  const { main, side, strip, points, blocks } = frontPage(state.data.stories, p, orderedSections(p), Date.parse(state.data.generatedAt), spoiler);
  if (!main) return '<div class="empty"><p>No hay noticias que encajen con tus filtros.</p></div>';
  const b = state.data.briefings?.portada;
  const minute = points.length
    ? `<section class="minute" aria-labelledby="minute">
        <h2 id="minute">El día en un minuto</h2>
        <ul>${points.map(({ story, text }) => `<li><a href="${esc(safeUrl(story.sources[0].url))}" target="_blank" rel="noopener" data-open="${esc(story.id)}">${esc(text)}</a></li>`).join('')}</ul>
        <p class="muted small">Resumido con IA${b ? ` ${timeAgo(b.at)}` : ''}: puede contener errores.</p>
      </section>`
    : b
      ? briefingHtml('portada', 'Lo importante ahora')
      : '';
  const cards = (list, size) => list.map((s) => storyCard(s, size)).join('');
  const sections = blocks
    .map(
      ({ section, stories: [lead, ...rest] }) => `<section class="block" aria-labelledby="b-${section.id}">
        <header><h2 id="b-${section.id}">${esc(section.label)}</h2><a href="${href({ view: 'section', sec: section.id })}" aria-label="Ver todo en ${esc(section.label)}">Ver todo</a></header>
        <div class="${rest.length ? 'split' : ''}">${storyCard(lead, 'tile')}<div class="lines">${cards(rest, 'line')}</div></div>
      </section>`,
    )
    .join('');
  return `<div class="front">
    ${minute}
    <div class="lead">${storyCard(main, 'main')}<div class="side">${cards(side, 'row')}</div></div>
    ${strip.length ? `<div class="strip">${cards(strip, 'tile')}</div>` : ''}
    ${sections}
    <p class="center"><a class="button" href="${href({ view: 'foryou' })}">Seguir en Para ti</a></p>
  </div>`;
}

// ---------- weekly archive ----------

const dayFmt = new Intl.DateTimeFormat('es', { weekday: 'short', day: 'numeric', month: 'short' });
const dayLabel = (iso) => (iso ? dayFmt.format(new Date(iso)) : '');

// "Del 5 al 11 de octubre" / "Del 28 de septiembre al 4 de octubre" (start and end are YYYY-MM-DD).
function weekLabel(w) {
  const d = (ymd) => new Date(`${ymd}T12:00:00Z`);
  const [a, b] = [d(w.start), d(w.end)];
  const month = (x) => x.toLocaleDateString('es', { month: 'long', timeZone: 'UTC' });
  const year = a.getUTCFullYear() !== new Date().getFullYear() ? ` de ${a.getUTCFullYear()}` : '';
  return a.getUTCMonth() === b.getUTCMonth()
    ? `Del ${a.getUTCDate()} al ${b.getUTCDate()} de ${month(b)}${year}`
    : `Del ${a.getUTCDate()} de ${month(a)} al ${b.getUTCDate()} de ${month(b)}${year}`;
}

// Fetches the list of weeks and the chosen week the first time the tab is opened, then renders.
function loadWeekly() {
  state.weekly.loading ??= fetchWeekly().finally(() => {
    state.weekly.loading = null;
    if (feedMode === 'week') render();
  });
}

async function fetchWeekly() {
  const wk = state.weekly;
  try {
    if (!wk.index) {
      const res = await fetch('data/weekly/index.json', { cache: 'no-cache' });
      if (res.status === 401) return goLogin();
      if (res.status === 404) wk.index = { weeks: [] };
      else if (!res.ok) throw new Error(res.status);
      else wk.index = await res.json();
      if (!wk.index.weeks.some((w) => w.id === wk.week)) wk.week = wk.index.weeks.some((w) => w.id === wk.index.current) ? wk.index.current : (wk.index.weeks[0]?.id ?? null);
    }
    if (wk.week && !wk.weeks.has(wk.week)) {
      const res = await fetch(`data/weekly/${wk.week}.json`, { cache: 'no-cache' });
      if (!res.ok) throw new Error(res.status);
      wk.weeks.set(wk.week, await res.json());
    }
    wk.error = false;
  } catch {
    wk.error = true;
  }
}

// "8 temas nuevos · 4 siguen de la semana pasada": what changed from the week before, when the week
// knows (weeks saved before topics did not link to the one before).
function weekSummary(week, stories) {
  if (!stories.some((st) => st.ids)) return '';
  const going = stories.filter((st) => st.prev).length;
  const fresh = stories.length - going;
  const parts = [fresh && `${fresh} ${fresh === 1 ? 'tema nuevo' : 'temas nuevos'}`, going && `${going} ${going === 1 ? 'sigue' : 'siguen'} de la semana pasada`].filter(Boolean);
  return parts.length ? `<p class="weeksum muted small">${parts.join(' · ')}</p>` : '';
}

// key: 'all' (Para ti), a section or a subsection.
function weeklyView(key) {
  const wk = state.weekly;
  if (wk.error) return `<div class="empty"><p>No se han podido cargar las noticias de la semana.</p><div class="actions center-row"><button data-act="weekly-retry">Reintentar</button></div></div>`;
  if (!wk.index || (wk.week && !wk.weeks.has(wk.week))) {
    loadWeekly();
    return '<p class="muted center">Cargando la semana…</p>';
  }
  if (!wk.index.weeks.length) return '<div class="empty"><p>Todavía no hay noticias de la semana.</p><p class="muted">Se irán guardando con cada edición: aquí quedarán las más importantes de cada semana.</p></div>';

  const weeks = wk.index.weeks; // newest first
  const i = weeks.findIndex((w) => w.id === wk.week);
  const w = weeks[i];
  const nav = `<div class="weeknav">
    <button data-act="week" data-week="${esc(weeks[i + 1]?.id ?? '')}"${weeks[i + 1] ? '' : ' disabled'} aria-label="Semana anterior">‹</button>
    <div><strong>${esc(weekLabel(w))}</strong><span class="muted small">${w.id === wk.index.current ? 'Semana en curso: se actualiza con cada edición' : 'Los temas que más medios cubrieron, y durante más días'}</span></div>
    <button data-act="week" data-week="${esc(weeks[i - 1]?.id ?? '')}"${i > 0 ? '' : ' disabled'} aria-label="Semana siguiente">›</button>
  </div>`;

  // The objective order (coverage over the week), only leaving out what the person has hidden or
  // filtered; or "Para mí": every topic the week published in this feed (not only its top list),
  // in the person's order, as many as the top list shows.
  const week = wk.weeks.get(wk.week);
  const size = key === 'all' ? 20 : 10;
  const entries =
    weekOrder === 'me'
      ? rankWeek(Object.values(week.stories).filter((st) => key === 'all' || inSection(st, key)), state.profile).slice(0, size)
      : (week.top[key] ?? []).map((id) => week.stories[id]).filter((st) => st && scoreStory(st, state.profile)).map((story) => ({ story }));
  const ranked = entries.map((entry, n) => ({ st: entry.story, entry, rank: n + 1 }));
  // What the person missed: topics none of whose stories they opened, liked or saved. Opened
  // stories are remembered for two weeks, so only this week and the one before can tell.
  const p = state.profile;
  const engaged = (st) => (st.ids ?? [st.id]).some((id) => p.read[id] || isOn(p.liked, id) || isOn(p.saved, id));
  const recent = Date.parse(`${w.end}T23:59:59Z`) > Date.now() - 14 * 864e5;
  const missed = recent ? ranked.filter(({ st }) => !engaged(st)) : [];
  const filter = recent && weekFilter === 'missed' ? 'missed' : 'all';
  const orders = [['top', 'Lo más importante'], ['me', 'Para mí']]
    .map(([id, label]) => `<button data-worder="${id}" aria-pressed="${weekOrder === id}">${label}</button>`)
    .join('');
  const filterBar =
    `<div class="tools"><div class="sortbar" role="group" aria-label="Orden de los temas">${orders}</div>` +
    (recent
      ? `<div class="sortbar" role="group" aria-label="Qué temas ver"><button data-wfilter="all" aria-pressed="${filter === 'all'}">Todos</button><button data-wfilter="missed" aria-pressed="${filter === 'missed'}">No abiertos (${missed.length})</button></div>`
      : '') +
    '</div>';
  const shown = filter === 'missed' ? missed : ranked;
  const list = shown.length
    ? `<ol class="list ranked">${shown.map(({ entry, rank }, i) => `<li data-rank="${rank}">${storyCard(entry, i ? 'row' : 'main')}</li>`).join('')}</ol>`
    : filter === 'missed'
      ? '<div class="empty"><p>Has abierto todos los temas importantes de esta semana.</p></div>'
      : '<div class="empty"><p>No hay noticias de esta sección esta semana.</p></div>';
  return nav + weekSummary(week, ranked.map(({ st }) => st)) + weeklyBriefingHtml(week, key) + filterBar + list;
}

function settingsHtml() {
  const p = state.profile;
  const levels = [[-2, 'Ocultar'], [0, 'Poco'], [1, 'Normal'], [2, 'Mucho'], [3, 'Me encanta']];
  const select = (key, isSub) => {
    const own = p.sections[key];
    const opts = (isSub ? [['', 'Como la sección']] : []).concat(levels);
    const current = own ?? (isSub ? '' : 1);
    return `<select data-section="${key}">${opts.map(([v, l]) => `<option value="${v}"${String(current) === String(v) ? ' selected' : ''}>${l}</option>`).join('')}</select>`;
  };
  const move = (key, label, i, n) =>
    `<span class="move"><button data-move="${key}" data-dir="-1" title="Subir ${esc(label)}" aria-label="Subir ${esc(label)}"${i === 0 ? ' disabled' : ''}>↑</button><button data-move="${key}" data-dir="1" title="Bajar ${esc(label)}" aria-label="Bajar ${esc(label)}"${i === n - 1 ? ' disabled' : ''}>↓</button></span>`;
  const sections = orderedSections(p);
  const sectionRows = sections
    .map(
      (s, i) => `<div class="group"><div class="row">${move(s.id, s.label, i, sections.length)}<label><strong>${s.label}</strong>${select(s.id, false)}</label></div>
      ${s.subs.map((sub, j) => `<div class="row sub">${move(sub.key, sub.label, j, s.subs.length)}<label><span>${sub.label}</span>${select(sub.key, true)}</label></div>`).join('')}</div>`,
    )
    .join('');

  const byName = new Map();
  for (const s of state.data.sources) byName.set(s.name, [...(byName.get(s.name) ?? []), s]);
  const sourceRows = [...byName.entries()]
    .sort(([a], [b]) => a.localeCompare(b, 'es'))
    .map(([name, feeds]) => {
      const v = p.sources[feeds[0].id] ?? 0;
      const ok = feeds.some((f) => f.ok);
      return `<label class="row"><span>${esc(name)}${ok ? '' : ' <span class="muted small">(sin datos ahora)</span>'}</span><select data-source="${feeds.map((f) => f.id).join(',')}">
        <option value="1"${v === 1 ? ' selected' : ''}>Favorito</option><option value="0"${v === 0 ? ' selected' : ''}>Normal</option><option value="-1"${v === -1 ? ' selected' : ''}>Silenciar</option></select></label>`;
    })
    .join('');

  const names = sourceNames();
  const { pos, neg } = topFeatures(p.model);
  const featChips = (list) =>
    list.map(([k]) => `<button class="feat" data-forget="${esc(k)}" title="Olvidar">${esc(featureLabel(k, names))} ✕</button>`).join('') || '<span class="muted small">Nada todavía.</span>';
  const counts = `${listOf(p.liked).length} me gusta · ${listOf(p.saved).length} guardadas · ${Object.keys(p.disliked).length} “no me interesa” · ${p.model.n} señales aprendidas`;

  const sync = state.account?.name
    ? `<p>Has entrado como <strong>${esc(state.account.name)}</strong>. Tus gustos se guardan en tu cuenta: entra con tu código en cualquier dispositivo y los tendrás allí.</p>
       <div class="actions"><button data-act="sync-now">Sincronizar ahora</button><button data-act="logout">Cerrar sesión</button></div>`
    : p.sync.code
    ? `<p>Sincronización activada. Abre este enlace en tu otro dispositivo (móvil, PC…) para unirlo:</p>
       <input class="code" readonly value="${esc(syncLink())}" aria-label="Enlace de sincronización">
       <div class="actions"><button data-act="sync-copy">Copiar enlace</button>${navigator.share ? '<button data-act="sync-share">Compartir</button>' : ''}<button data-act="sync-now">Sincronizar ahora</button><button data-act="sync-off">Desactivar en este dispositivo</button></div>
       <p class="muted small">${p.sync.lastPull ? `Última sincronización ${timeAgo(new Date(Math.max(p.sync.lastPull, p.sync.lastPush)).toISOString())}.` : ''} Cualquiera con el enlace puede ver y cambiar tus preferencias de lectura: no lo compartas.</p>`
    : `<p>Usa la web en el móvil y en el PC con los mismos gustos: lo que aprendas en uno se aplica en el otro.</p>
       <div class="actions"><button data-act="sync-on">Activar sincronización</button></div>`;

  return `<section class="settings">
    <h2>Secciones</h2><p class="muted small">Cuánto te interesa cada sección. Las subsecciones heredan el valor de su sección salvo que elijas otro. “Ocultar” la quita de la navegación. Con ↑ ↓ cambias el orden de las pestañas y subsecciones.</p>
    ${sectionRows}
    ${Object.keys(p.order ?? {}).length ? '<div class="actions"><button data-act="reset-order">Restablecer el orden</button></div>' : ''}
    ${correctionsHtml()}
    <h2>Sin spoilers</h2>
    <label class="row"><span>Tapar resultados de la NBA (marcadores, quién gana…)</span><input type="checkbox" data-spoilers${p.spoilers.nba ? ' checked' : ''}></label>
    <label class="stack"><span>Otras palabras a tapar en la NBA (una por línea)</span><textarea data-spoiler-words rows="2" placeholder="playoffs">${esc(p.spoilers.extra.join('\n'))}</textarea></label>
    <h2>Lo que he aprendido de ti</h2>
    <p class="muted small">${counts}. Pulsa una etiqueta para que la olvide.</p>
    <p class="small"><strong>Te interesa:</strong></p><div class="feats">${featChips(pos)}</div>
    <p class="small"><strong>Te interesa poco:</strong></p><div class="feats">${featChips(neg)}</div>
    <div class="actions"><button data-act="reset-learning">Borrar todo lo aprendido</button></div>
    <h2>${state.account?.name ? 'Tu cuenta' : 'Sincronizar dispositivos'}</h2>${sync}
    <h2>Idiomas</h2>
    <label class="row"><span>Español</span><input type="checkbox" data-lang="es"${p.langs.includes('es') ? ' checked' : ''}></label>
    <label class="row"><span>Inglés</span><input type="checkbox" data-lang="en"${p.langs.includes('en') ? ' checked' : ''}></label>
    <h2>Palabras clave</h2>
    <label class="stack"><span>Potenciar (una por línea)</span><textarea data-kw="boostKeywords" rows="3" placeholder="fusión nuclear&#10;Wembanyama">${esc(p.boostKeywords.join('\n'))}</textarea></label>
    <label class="stack"><span>Silenciar (una por línea)</span><textarea data-kw="muteKeywords" rows="3" placeholder="horóscopo">${esc(p.muteKeywords.join('\n'))}</textarea></label>
    <h2>Medios</h2>${sourceRows}
    <h2>Copia de seguridad</h2>
    <div class="actions">
      <button data-act="export">Exportar perfil</button>
      <label class="button">Importar perfil<input type="file" accept="application/json" data-act="import" hidden></label>
      <button data-act="onboarding">Repetir configuración inicial</button>
    </div>
    <p class="muted small">Las noticias enlazan siempre al medio original.</p>
  </section>`;
}

// These have no tab that says where you are.
const title = (view) => ({ megusta: '<h2 class="page">Me gusta</h2>', guardados: '<h2 class="page">Guardados</h2>', ajustes: '<h2 class="page">Ajustes</h2>' })[view] ?? '';

function drawTabs() {
  $tabs.innerHTML = tabsHtml();
  for (const a of document.querySelectorAll('.mast [data-view]')) {
    if (a.dataset.view === state.route.view) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
}

function render() {
  if (!state.data) return;
  applyCorrections(state.data.stories, state.profile);
  drawTabs();
  $subtabs.innerHTML = subtabsHtml();
  $subtabs.hidden = state.route.view !== 'section';
  const p = state.profile;
  const v = state.route.view;
  let html;
  if (['portada', 'foryou'].includes(v) && feedMode === 'week') html = tools() + weeklyView('all');
  else if (v === 'portada') html = tools() + frontHtml();
  else if (v === 'foryou') html = tools(sortBar()) + feedHtml(rankStories(state.data.stories, p, Date.now(), { explore: true }), 'No hay noticias que encajen con tus filtros.');
  else if (v === 'section') html = sectionView();
  else if (v === 'megusta') html = listHtml(listOf(p.liked), 'Aún no has marcado ninguna noticia con me gusta. Cada me gusta enseña a la web lo que te interesa.');
  else if (v === 'guardados') html = listHtml(listOf(p.saved), 'Aún no has guardado noticias.');
  else html = settingsHtml();
  $main.innerHTML = title(v) + html;
  observeCards();
  document.querySelector('.tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

// ---------- interactions ----------

function learn(story, signal) {
  train(state.profile.model, story, signal);
}

function rerenderCard(card, story) {
  // In "Semana", as weeklyView draws it: no reasons in the objective order.
  const entry = inWeekView()
    ? (weekOrder === 'me' ? rankWeek([story], state.profile)[0] : null) ?? { story }
    : ((state.route.view !== 'portada' && rankStories([story], state.profile)[0]) || { story });
  card.outerHTML = storyCard(entry, card.dataset.size);
}

function markOpened(link) {
  const story = findStory(link.dataset.open);
  if (story && !state.profile.read[story.id]) {
    state.profile.read[story.id] = Date.now();
    learn(story, 'open');
    persist();
    link.closest('.card')?.classList.add('read');
  }
}

// A middle click opens the story in a new tab without a 'click' event.
$main.addEventListener('auxclick', (e) => {
  const link = e.button === 1 && e.target.closest('[data-open]');
  if (link) markOpened(link);
});

$main.addEventListener('click', (e) => {
  const extract = e.target.closest('.summary.clamp');
  if (extract) {
    extract.classList.toggle('open');
    return;
  }
  const link = e.target.closest('[data-open]');
  if (link) return markOpened(link);
  const mode = e.target.closest('[data-mode]');
  if (mode) {
    feedMode = mode.dataset.mode;
    state.limit = PAGE;
    state.frozen = null;
    return render();
  }
  const worder = e.target.closest('[data-worder]');
  if (worder) {
    weekOrder = worder.dataset.worder;
    try {
      localStorage.setItem('midiario.weekorder', weekOrder);
    } catch {}
    return render();
  }
  const wfilter = e.target.closest('[data-wfilter]');
  if (wfilter) {
    weekFilter = wfilter.dataset.wfilter;
    return render();
  }
  const sort = e.target.closest('[data-sort]');
  if (sort) {
    sortMode = sort.dataset.sort;
    try {
      localStorage.setItem('midiario.sort', sortMode);
    } catch {}
    state.limit = PAGE;
    return render();
  }
  const mover = e.target.closest('[data-move]');
  if (mover) {
    if (!moveSection(state.profile, mover.dataset.move, Number(mover.dataset.dir))) return;
    persist({ prefs: true });
    render();
    // Keep the focus on the moved row's button so it can be pressed again.
    document.querySelector(`[data-move="${mover.dataset.move}"][data-dir="${mover.dataset.dir}"]:not(:disabled)`)?.focus({ preventScroll: true });
    return;
  }
  const forget = e.target.closest('[data-forget]');
  if (forget) {
    delete state.profile.model.w[forget.dataset.forget];
    persist();
    forget.remove();
    return;
  }
  const btn = e.target.closest('[data-act]');
  if (!btn || btn.tagName === 'INPUT') return;
  const act = btn.dataset.act;
  const p = state.profile;
  if (act === 'more') {
    state.limit += PAGE;
    return render();
  }
  if (act === 'export') return exportProfile();
  if (act === 'onboarding') return openOnboarding();
  if (act === 'logout') return logout();
  if (act === 'reset-learning') {
    if (confirm('¿Borrar todo lo aprendido? Se mantienen tus secciones, medios y noticias guardadas.')) {
      p.model = emptyModel();
      p.model.t = Date.now();
      persist();
      render();
    }
    return;
  }
  if (act === 'reset-order') {
    p.order = {};
    persist({ prefs: true });
    return render();
  }
  if (act.startsWith('sync-')) return syncAction(act);
  if (act === 'unreclass') {
    clearCorrection(p, btn.dataset.id);
    persist();
    return render();
  }
  if (act === 'copy-reclass') return copyCorrections();
  if (act === 'week' && btn.dataset.week) {
    state.weekly.week = btn.dataset.week;
    render();
    return window.scrollTo({ top: 0 });
  }
  if (act === 'weekly-retry') {
    state.weekly.error = false;
    return render();
  }

  const card = btn.closest('.card');
  if (act === 'menu') return card && openMenu(card, btn);
  if (card) cardAction(act, card);
});

function cardAction(act, card) {
  const p = state.profile;
  const story = findStory(card.dataset.id);
  if (!story) return;
  if (act === 'reveal') {
    state.revealed.add(story.id);
    return rerenderCard(card, story);
  }
  if (act === 'reclass') return openReclass(story);
  if (act === 'like') {
    const on = !isOn(p.liked, story.id);
    setFlag(p.liked, story, on);
    learn(story, on ? 'like' : 'unlike');
    if (on) toast('Anotado: verás más noticias así');
  } else if (act === 'save') {
    const on = !isOn(p.saved, story.id);
    setFlag(p.saved, story, on);
    if (on) learn(story, 'save');
  } else if (act === 'dislike' || act === 'hide') {
    // Both take the card away: keep what is needed to put it (and what was learned) back.
    const map = act === 'dislike' ? p.disliked : p.hidden;
    const model = structuredClone(p.model);
    map[story.id] = Date.now();
    learn(story, act);
    const learnedAt = p.model.t;
    toast(act === 'dislike' ? 'Anotado: verás menos noticias así' : 'Noticia oculta', () => {
      const p = state.profile; // a sync may have replaced the profile object meanwhile
      delete (act === 'dislike' ? p.disliked : p.hidden)[story.id];
      if (p.model.t === learnedAt) p.model = model; // unless it learned something else since
      persist();
      render();
    });
  }
  persist();
  // The front page fills the gap with the next story.
  if (state.route.view === 'portada' && feedMode === 'now' && ['dislike', 'hide'].includes(act)) return render();
  const leaves = act === 'hide' || act === 'dislike' || (state.route.view === 'megusta' && act === 'like') || (state.route.view === 'guardados' && act === 'save');
  if (leaves) (card.parentElement.tagName === 'LI' ? card.parentElement : card).remove();
  else rerenderCard(card, story);
}

// The ⋯ of a card: what its buttons do, in words, and what has no button. A sheet at the bottom of a
// phone; next to the button on a wide screen.
function openMenu(card, btn) {
  const story = findStory(card.dataset.id);
  if (!story) return;
  const p = state.profile;
  const dlg = document.getElementById('menu');
  const item = (act, name, label) => `<button value="${act}">${icon(name)}${label}</button>`;
  dlg.innerHTML = `<form method="dialog">
    <p class="small muted">${esc(story.title)}</p>
    ${isOn(p.liked, story.id) ? item('like', 'heart-full', 'Quitar me gusta') : item('like', 'heart', 'Me gusta: más noticias así')}
    ${item('dislike', 'less', 'No me interesa: menos así')}
    ${isOn(p.saved, story.id) ? item('save', 'saved', 'Quitar de Guardados') : item('save', 'save', 'Guardar para después')}
    ${item('hide', 'hide', 'Ocultar solo esta noticia')}
    ${item('reclass', 'tag', 'Cambiar de sección')}
  </form>`;
  dlg.querySelector('form').addEventListener('submit', (e) => cardAction(e.submitter.value, card));
  dlg.showModal();
  const r = btn.getBoundingClientRect();
  const { offsetWidth: w, offsetHeight: h } = dlg;
  dlg.style.setProperty('--x', `${Math.max(8, Math.min(r.right - w, innerWidth - w - 8))}px`);
  dlg.style.setProperty('--y', `${r.bottom + h + 8 > innerHeight ? Math.max(8, r.top - h - 4) : r.bottom + 4}px`);
}
document.getElementById('menu').addEventListener('click', (e) => e.target === e.currentTarget && e.currentTarget.close());

$main.addEventListener(
  'toggle',
  (e) => {
    const key = e.target.dataset?.briefing;
    if (!key) return;
    if (e.target.open) collapsed.delete(key);
    else collapsed.add(key);
    try {
      localStorage.setItem('midiario.collapsed', JSON.stringify([...collapsed]));
    } catch {}
  },
  true,
);

$main.addEventListener('change', (e) => {
  const el = e.target;
  const p = state.profile;
  if (el.dataset.section) {
    if (el.value === '') delete p.sections[el.dataset.section];
    else p.sections[el.dataset.section] = Number(el.value);
  } else if (el.dataset.source) for (const id of el.dataset.source.split(',')) p.sources[id] = Number(el.value);
  else if (el.dataset.lang) {
    const langs = [...document.querySelectorAll('[data-lang]')].filter((c) => c.checked).map((c) => c.dataset.lang);
    if (!langs.length) {
      el.checked = true;
      return toast('Deja al menos un idioma');
    }
    p.langs = langs;
  }
  else if (el.dataset.kw) p[el.dataset.kw] = el.value.split('\n').map((s) => s.trim()).filter(Boolean);
  else if ('spoilers' in el.dataset) p.spoilers.nba = el.checked;
  else if ('spoilerWords' in el.dataset) p.spoilers.extra = el.value.split('\n').map((s) => s.trim()).filter(Boolean);
  else if (el.dataset.act === 'import') return importProfile(el.files[0]);
  else return;
  persist({ prefs: true });
  drawTabs();
});

function exportProfile() {
  const blob = new Blob([JSON.stringify(state.profile, null, 2)], { type: 'application/json' });
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: 'mi-diario-perfil.json' });
  a.click();
  URL.revokeObjectURL(a.href);
}

async function importProfile(file) {
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (typeof data !== 'object' || !(data.sections || data.topics)) throw new Error();
    state.profile = { ...migrate(data), sync: state.profile.sync, onboarded: true, prefsAt: Date.now() };
    persist();
    render();
  } catch {
    alert('El archivo no es un perfil válido.');
  }
}

// ---------- impressions: stories you scroll past ----------

let observer;
const timers = new Map();

function observeCards() {
  observer?.disconnect();
  timers.forEach(clearTimeout);
  timers.clear();
  // Not on the front page: it is not chosen for the person, so passing by says little.
  if (!['foryou', 'section'].includes(state.route.view) || feedMode === 'week' || !('IntersectionObserver' in window)) return;
  observer = new IntersectionObserver(
    (entries) => {
      for (const en of entries) {
        const id = en.target.dataset.id;
        if (en.isIntersecting) timers.set(id, setTimeout(() => markSeen(id, en.target.dataset.top === '1'), 1500));
        else {
          clearTimeout(timers.get(id));
          // Left through the top of the screen: read on screen and scrolled past.
          if (en.boundingClientRect.top < 0) markPassed(id);
        }
      }
    },
    { threshold: 0.6 },
  );
  // Covered spoilers are left out: a card that cannot be read is not a story you chose to skip.
  document.querySelectorAll('.card[data-id]:not(.spoiler)').forEach((c, i) => {
    if (i < 20) c.dataset.top = '1';
    observer.observe(c);
  });
}

// Read on screen in this visit and scrolled past without opening, liking or saving it: a weak "no"
// for what it is about, once per story.
function markPassed(id) {
  const p = state.profile;
  const e = p.seen[id];
  if (!e || e.s !== SESSION || e.p || p.read[id] || isOn(p.liked, id) || isOn(p.saved, id)) return;
  const story = findStory(id);
  if (!story) return;
  e.p = 1;
  learn(story, 'pass');
  persist();
}

// Seen near the top in 3 different visits and never opened → mild "not for me" for its section/outlet.
function markSeen(id, top) {
  const p = state.profile;
  const e = (p.seen[id] ??= { n: 0 });
  e.t = Date.now();
  if (e.s !== SESSION) {
    e.n++;
    e.s = SESSION;
  }
  const story = findStory(id);
  if (top && e.n >= 3 && !e.k && story && !p.read[id] && !isOn(p.liked, id) && !isOn(p.saved, id)) {
    e.k = 1;
    learn(story, 'skip');
    persist();
  } else persist({ sync: false });
}

// ---------- sync between devices ----------

const API = (code) => `api/profile/${code}`;
const KEEPALIVE_MAX = 60_000; // browsers drop keepalive requests over 64 KB
const syncLink = () => `${location.origin}${location.pathname}#sync=${state.profile.sync.code}`;
let pushTimer;
let pushPending = false;

function newCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function scheduleSync() {
  if (!state.profile.sync.code) return;
  pushPending = true;
  clearTimeout(pushTimer);
  // Pull first: it merges what other devices sent and then pushes, so a device with an old copy
  // never overwrites the server with it.
  pushTimer = setTimeout(pull, 15000);
}

async function push({ keepalive = false } = {}) {
  const p = state.profile;
  if (!p.sync.code) return;
  clearTimeout(pushTimer);
  pushPending = false;
  const dirty = p.sync.dirty;
  const body = JSON.stringify(toRemote(p));
  try {
    keepalive &&= new TextEncoder().encode(body).length < KEEPALIVE_MAX;
    const res = await fetch(API(p.sync.code), { method: 'PUT', headers: { 'content-type': 'application/json' }, body, keepalive });
    if (!res.ok) throw new Error(res.status);
    const { sync } = state.profile;
    sync.lastPush = Date.now();
    if (sync.dirty === dirty) sync.dirty = false; // nothing new while uploading
    saveProfile(state.profile);
  } catch {
    pushPending = true;
  }
}

// Whether the last successful pull brought anything this device did not have (then it is worth
// redrawing the page; otherwise a redraw would only close what the person had open).
let pullChanged = false;

async function pull() {
  const p = state.profile;
  pullChanged = false;
  if (!p.sync.code) return false;
  try {
    const res = await fetch(API(p.sync.code), { cache: 'no-store' });
    if (res.status === 404) {
      await push();
      return false;
    }
    if (!res.ok) throw new Error(res.status);
    const remote = await res.json();
    // Merge into the current copy: the person may have changed something while this was loading.
    const local = state.profile;
    const merged = mergeProfiles(local, remote);
    pullChanged = JSON.stringify(toRemote(merged)) !== JSON.stringify(toRemote(local));
    merged.sync = { ...local.sync, lastPull: Date.now() };
    merged.seen = local.seen;
    state.profile = merged;
    saveProfile(merged);
    // Upload only when this device has changes the server lacks: a PUT on every pull would spend
    // the free KV quota (1,000 writes a day). Older profiles have no flag yet and push once.
    if (merged.sync.dirty !== false) await push();
    return true;
  } catch {
    return false;
  }
}

async function syncAction(act) {
  const p = state.profile;
  if (act === 'sync-on') {
    p.sync.code = newCode();
    persist();
    await push();
    toast('Sincronización activada');
  } else if (act === 'sync-off') {
    if (!confirm('¿Desactivar la sincronización en este dispositivo? Tus datos se quedan aquí.')) return;
    p.sync = { code: null, lastPull: 0, lastPush: 0 };
    saveProfile(p);
  } else if (act === 'sync-copy') {
    try {
      await navigator.clipboard.writeText(syncLink());
      toast('Enlace copiado');
    } catch {
      document.querySelector('input.code')?.select();
    }
    return;
  } else if (act === 'sync-share') {
    navigator.share({ title: 'Mi Diario: sincronizar', url: syncLink() }).catch(() => {});
    return;
  } else if (act === 'sync-now') {
    toast((await pull()) && !pushPending ? 'Sincronizado' : 'No se ha podido sincronizar');
  }
  render();
}

// Opening #sync=CODE on a new device joins it to that profile.
async function linkSync(code) {
  history.replaceState(null, '', location.pathname + '#/');
  state.route = { view: 'portada' };
  if (state.account?.name) {
    // With login the account already syncs every device; a device link would replace it.
    toast('Ya sincronizas con tu cuenta: no hace falta el enlace');
    return render();
  }
  if (!/^[a-f0-9]{32}$/.test(code)) return toast('Enlace de sincronización no válido');
  state.profile.sync = { code, lastPull: 0, lastPush: 0 };
  saveProfile(state.profile);
  const ok = await pull();
  if (ok) state.profile.onboarded = true;
  persist({ sync: false });
  document.getElementById('onboarding').close?.();
  toast(ok ? 'Dispositivo unido: tus gustos ya están aquí' : 'No se ha podido sincronizar');
  render();
}

// ---------- where you were, across reloads ----------

// On a phone, opening a story (in the browser over the app, or another tab) often makes the system
// throw the page away to free memory: coming back reloads it, at the top and in a new order. So
// whenever the page is hidden, it saves where the person was (the feed, its order, how many cards
// "Ver más" had opened and the card at the top of the screen); a reload within FRESH_AFTER of that
// puts it all back.
const VIEW_KEY = 'midiario.view';
const FRESH_AFTER = 30 * 60e3; // away longer than this, the feed starts afresh, from the top

function saveView() {
  if (!state.data || !inFeed()) return;
  // The first card whose bottom is below the top bar, and how far its top is from the screen's.
  const barH = document.querySelector('.top')?.offsetHeight ?? 0;
  const card = [...document.querySelectorAll('#main .card[data-id]')].find((c) => c.getBoundingClientRect().bottom > barH);
  const view = {
    t: Date.now(),
    hash: location.hash,
    feedMode,
    week: state.weekly.week,
    limit: state.limit,
    frozen: state.frozen,
    anchor: card ? { id: card.dataset.id, y: card.getBoundingClientRect().top } : null,
    scrollY: window.scrollY,
  };
  try {
    localStorage.setItem(VIEW_KEY, JSON.stringify(view));
  } catch {}
}

// The saved place, if it is recent and for this same address; consumed once.
function takeSavedView() {
  try {
    const view = JSON.parse(localStorage.getItem(VIEW_KEY) ?? 'null');
    localStorage.removeItem(VIEW_KEY);
    if (view && Date.now() - view.t < FRESH_AFTER && view.hash === location.hash) return view;
  } catch {}
  return null;
}

const savedView = takeSavedView();
if (savedView) {
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual'; // this code puts it back
  feedMode = savedView.feedMode === 'week' ? 'week' : 'now';
  state.weekly.week = savedView.week ?? null;
  state.limit = Math.max(PAGE, Number(savedView.limit) || PAGE);
  state.frozen = savedView.frozen ?? null;
}

// Back to the card that was at the top of the screen (or the same scroll, if it is gone). Weekly
// cards are drawn once their week has loaded, so it tries again for a few seconds.
// Images that load (or fail and go) above it move the card, so it is put back a few more times
// during the first seconds, until the person touches the screen.
function restoreScroll(view) {
  let touched = false;
  const stop = () => (touched = true);
  for (const ev of ['touchstart', 'wheel', 'keydown', 'pointerdown']) window.addEventListener(ev, stop, { once: true, passive: true });
  const place = () => {
    if (touched) return;
    const card = view.anchor && document.querySelector(`#main .card[data-id="${CSS.escape(view.anchor.id)}"]`);
    if (card) window.scrollTo({ top: window.scrollY + card.getBoundingClientRect().top - view.anchor.y });
    else if (feedMode !== 'week') window.scrollTo({ top: view.scrollY ?? 0 });
  };
  for (const ms of [0, 150, 400, 800, 1500, 2500, 4000]) setTimeout(place, ms);
}

window.addEventListener('pagehide', saveView);

// After a long time away the feed is drawn afresh, from the top; after a short one (reading a story
// and coming back) it stays where it was.
let hiddenAt = 0;

document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState === 'hidden') {
    hiddenAt = Date.now();
    saveView();
    if (pushPending) push({ keepalive: true });
    return;
  }
  showUpdated();
  if (Date.now() - lastCheck > 60e3) checkForUpdate();
  try {
    localStorage.removeItem(VIEW_KEY); // still here: nothing to restore
  } catch {}
  const fresh = hiddenAt && Date.now() - hiddenAt > FRESH_AFTER && inFeed();
  if (fresh) state.frozen = null;
  const pulled = state.profile.sync.code && Date.now() - state.profile.sync.lastPull > 20e3 && (await pull()) && pullChanged;
  if (fresh || pulled) render();
  if (fresh) window.scrollTo({ top: 0 });
});

// ---------- section corrections ----------

// "Esta noticia va en otra sección": pick where it belongs. Applies to this story and to similar ones.
function openReclass(story) {
  const dlg = document.getElementById('reclass');
  const current = new Set(story.sections ?? []);
  const pick = (key, label) => `<label class="pick"><input type="checkbox" name="s" value="${key}"${current.has(key) ? ' checked' : ''}><span>${esc(label)}</span></label>`;
  dlg.innerHTML = `<form method="dialog" class="onboarding">
    <h2>¿Dónde va esta noticia?</h2>
    <p class="small"><strong>${esc(story.title)}</strong></p>
    <p class="muted small">Marca sus secciones y desmarca las que sobran. Lo recordaré también para noticias parecidas (la misma historia en otros medios).</p>
    ${orderedSections(state.profile).map((s) => `<fieldset><legend>${s.label}</legend><div class="chips">${pick(s.id, `${s.label} (general)`)}${s.subs.map((sub) => pick(sub.key, sub.label)).join('')}</div></fieldset>`).join('')}
    <div class="actions"><button value="cancel" formnovalidate>Cancelar</button>${story.corrected === 'own' ? '<button value="reset">Volver a la original</button>' : ''}<button class="primary" value="ok">Guardar</button></div>
  </form>`;
  const form = dlg.querySelector('form');
  form.addEventListener('submit', (e) => {
    const choice = e.submitter?.value;
    if (choice === 'cancel') return;
    const picked = new FormData(form).getAll('s');
    // A subsection already implies its section, as the classifier does.
    const sections = picked.filter((k) => k.includes('/') || !picked.some((x) => x.startsWith(`${k}/`)));
    if (choice === 'reset') clearCorrection(state.profile, story.id);
    else setCorrection(state.profile, story, sections);
    persist();
    render();
    if (choice !== 'reset') toast(sections.length ? 'Anotado: la muevo de sección' : 'Anotado: queda solo en Para ti');
  });
  dlg.showModal();
}

function correctionsHtml() {
  const list = listCorrections(state.profile);
  if (!list.length) return '';
  const label = (keys) => (keys.length ? keys.map((k) => sectionLabel(k, { withParent: k.includes('/') })).join(', ') : 'ninguna');
  const rows = list
    .slice(0, 20)
    .map((c) => `<div class="row"><span class="small">${esc(c.ti)}<br><span class="muted">${esc(label(c.o))} → ${esc(label(c.s))}</span></span><button class="feat" data-act="unreclass" data-id="${esc(c.id)}" title="Deshacer">✕</button></div>`)
    .join('');
  return `<h2>Secciones corregidas</h2>
    <p class="muted small">Noticias que has movido de sección. También se aplican a noticias parecidas. Copia la lista y pásasela a quien mantiene la web para mejorar el clasificador para todos.</p>
    ${rows}
    <div class="actions"><button data-act="copy-reclass">Copiar la lista</button></div>`;
}

async function copyCorrections() {
  const text = listCorrections(state.profile)
    .map((c) => `- ${c.ti}\n  ${c.o.join(', ') || '—'} → ${c.s.join(', ') || '—'}`)
    .join('\n');
  try {
    await navigator.clipboard.writeText(text);
    toast('Lista copiada');
  } catch {
    toast('No se ha podido copiar');
  }
}

// ---------- onboarding ----------

function openOnboarding() {
  const dlg = document.getElementById('onboarding');
  const p = state.profile;
  const pick = (key, label) => `<label class="pick"><input type="checkbox" name="s" value="${key}"${sectionPref(p, key) >= 3 ? ' checked' : ''}><span>${esc(label)}</span></label>`;
  dlg.innerHTML = `<form method="dialog" class="onboarding">
    <h2>Bienvenido a Mi Diario</h2>
    <p>Marca lo que más te interesa. Después, cada me gusta enseñará a la web tus gustos.</p>
    ${orderedSections(p).map((s) => `<fieldset><legend>${s.label}</legend><div class="chips">${pick(s.id, `Todo ${s.label}`)}${s.subs.map((sub) => pick(sub.key, sub.label)).join('')}</div></fieldset>`).join('')}
    <fieldset><legend>Idiomas</legend><div class="chips">
      <label class="pick"><input type="checkbox" name="lang" value="es"${p.langs.includes('es') ? ' checked' : ''}><span>Español</span></label>
      <label class="pick"><input type="checkbox" name="lang" value="en"${p.langs.includes('en') ? ' checked' : ''}><span>Inglés</span></label>
    </div></fieldset>
    ${state.account?.name ? '' : '<p class="muted small">¿Ya la usas en otro dispositivo? Activa “Sincronizar” en sus Ajustes y abre aquí el enlace.</p>'}
    <button class="primary" value="ok">Empezar</button>
  </form>`;
  dlg.querySelector('form').addEventListener('submit', () => {
    // A sync pull while the dialog was open may have replaced the profile object: edit the current one.
    const p = state.profile;
    const f = new FormData(dlg.querySelector('form'));
    const picked = new Set(f.getAll('s'));
    for (const s of SECTIONS) {
      for (const key of [s.id, ...s.subs.map((x) => x.key)]) {
        if (picked.has(key)) p.sections[key] = 3;
        else if (p.sections[key] === 3) delete p.sections[key];
      }
    }
    const langs = f.getAll('lang');
    p.langs = langs.length ? langs : ['es', 'en'];
    p.onboarded = true;
    persist({ prefs: true });
    render();
  });
  dlg.showModal();
}

// ---------- boot ----------

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
state.route = parseRoute();
const boot = Promise.all([loadData(), initAccount()]);
if (location.hash.startsWith('#sync=')) boot.then(() => linkSync(location.hash.slice(6)));
// The synced profile usually lands after the first drawing: redraw with it, in its order while the
// person has not started scrolling.
else
  boot.then(([, pulled]) => pulled || pull()).then((ok) => {
    if (!ok || !pullChanged) return;
    if (window.scrollY < 200 && !savedView) state.frozen = null;
    render();
  });
