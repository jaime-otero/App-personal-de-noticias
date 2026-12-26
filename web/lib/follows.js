// Topics the person follows ("Cuba", "fusión nuclear"). profile.follows: key → { q, t, seen } where
// `seen` is the edition they last looked at, or { t, x: 1 } once removed, so that a removal on one
// device wins over the older copy of another when syncing.

import { normalize } from './tokens.js';
import { matcher, searchStories } from './search.js';

export const MAX_FOLLOWS = 30;

export const followKey = (q) => normalize(q).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
export const isFollowed = (profile, q) => {
  const f = profile.follows?.[followKey(q)];
  return !!f && !f.x;
};

// The topics followed, in the order they were added.
export const listFollows = (profile) =>
  Object.entries(profile.follows ?? {})
    .filter(([, f]) => !f.x)
    .sort((a, b) => a[1].t - b[1].t)
    .map(([key, f]) => ({ key, ...f }));

// Returns false when there is nothing to follow or the list is full.
export function setFollow(profile, q, on, now = Date.now()) {
  const key = followKey(q);
  if (!key || !matcher(q)) return false;
  profile.follows ??= {};
  if (!on) profile.follows[key] = { t: now, x: 1 };
  else {
    if (!isFollowed(profile, q) && listFollows(profile).length >= MAX_FOLLOWS) return false;
    const text = q.trim().replace(/\s+/g, ' ').slice(0, 60);
    profile.follows[key] = { q: text[0].toUpperCase() + text.slice(1), t: now, seen: now };
  }
  return true;
}

// The stories of a topic and which of them came out after the edition seen last.
export function followed(follow, stories, seen = follow.seen) {
  const list = searchStories(stories, follow.q).sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? ''));
  return { stories: list, fresh: new Set(list.filter((s) => Date.parse(s.publishedAt) > seen).map((s) => s.id)) };
}

// The newest change of each topic wins; `seen` only moves forward.
export function mergeFollows(a = {}, b = {}) {
  const out = { ...a };
  for (const [key, f] of Object.entries(b)) {
    const mine = out[key];
    const win = !mine || f.t > mine.t ? f : mine;
    out[key] = win.x ? win : { ...win, seen: Math.max(mine?.seen ?? 0, f.seen ?? 0) };
  }
  return out;
}

export function pruneFollows(profile, now = Date.now()) {
  for (const [key, f] of Object.entries(profile.follows ?? {})) if (f.x && f.t < now - 30 * 864e5) delete profile.follows[key];
}
