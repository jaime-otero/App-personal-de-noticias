import test from 'node:test';
import assert from 'node:assert/strict';
import { keepOrder } from '../web/lib/rank.js';

const entries = (ids) => ids.map((id) => ({ story: { id } }));
const ids = (list) => list.map((e) => e.story.id);

test('keepOrder leaves a list alone when there is no order yet', () => {
  assert.deepEqual(ids(keepOrder(entries(['a', 'b', 'c']), null)), ['a', 'b', 'c']);
});

test('keepOrder keeps the stories where they were first drawn, even if the ranking changed', () => {
  assert.deepEqual(ids(keepOrder(entries(['c', 'a', 'b']), ['a', 'b', 'c'])), ['a', 'b', 'c']);
});

test('keepOrder drops stories that left and puts unknown ones after, in their ranked order', () => {
  assert.deepEqual(ids(keepOrder(entries(['x', 'c', 'y', 'a']), ['a', 'b', 'c'])), ['a', 'c', 'x', 'y']);
});
