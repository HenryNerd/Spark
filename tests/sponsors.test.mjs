import test from 'node:test';
import assert from 'node:assert/strict';
import { validSponsors, sponsorSlide } from '../src/sponsor-state.mjs';
import { EventDatabase } from '../database.mjs';

const image = '/api/sponsors/12345678-1234-1234-1234-123456789abc.png';
const sponsors = [{ id: 'one', name: 'Northstar Robotics', tagline: 'Building bright futures', image }, { id: 'two', name: 'Community Bank', image }];

test('sponsor slides advance, wrap, and handle empty or single sponsor lists', () => {
  assert.equal(sponsorSlide(sponsors, 1000, 1000).index, 0);
  assert.equal(sponsorSlide(sponsors, 8999, 1000).index, 0);
  assert.deepEqual(sponsorSlide(sponsors, 9000, 1000), { turn: 1, index: 1, previousIndex: 0 });
  assert.deepEqual(sponsorSlide(sponsors, 17000, 1000), { turn: 2, index: 0, previousIndex: 1 });
  assert.equal(sponsorSlide(sponsors, 6000, 1000, 5).index, 1);
  assert.equal(sponsorSlide(sponsors, 9000, 1000, -1).index, 1);
  assert.equal(sponsorSlide([], 9000, 1000).index, 0);
  assert.equal(sponsorSlide([sponsors[0]], 17000, 1000).index, 0);
  assert.equal(sponsorSlide(sponsors, 0, 1000).index, 0);
});

test('sponsors validate names, optional taglines, unique IDs, and server image URLs', () => {
  assert.equal(validSponsors(undefined), true);
  assert.equal(validSponsors(sponsors), true);
  for (const invalid of [null, {}, [null], [sponsors[0], sponsors[0]], [{ ...sponsors[0], name: ' ' }], [{ ...sponsors[0], tagline: 123 }], [{ ...sponsors[0], image: 'https://example.com/image.png' }]]) {
    assert.equal(validSponsors(invalid), false);
  }
});

test('sponsor metadata, ordering, and slideshow settings persist atomically with event state', () => {
  const store = new EventDatabase(':memory:');
  try {
    const state = { schema: 3, event: { name: 'Sponsor Event' }, fields: [], teams: [], matches: [], awards: [], sounds: {}, sponsors,
      audience: { mode: 'sponsors', sponsorSeconds: 10, sponsorStartedAt: 1000 } };
    store.write({ state, clientId: 'desk', baseRevision: 0 });
    assert.deepEqual(store.read().state, state);
    assert.equal(store.db.prepare("SELECT json_extract(data, '$.name') AS name FROM sponsors WHERE id = 'one'").get().name, sponsors[0].name);
    const changed = { ...state, sponsors: [...sponsors].reverse() };
    store.write({ state: changed, clientId: 'desk', baseRevision: 1 });
    assert.equal(store.read().state.sponsors[0].id, 'two');
    assert.throws(() => store.write({ state: { ...state, sponsors: [{ ...sponsors[0], name: '' }] }, clientId: 'desk', baseRevision: 2 }));
    assert.deepEqual(store.read().state, changed);
  } finally { store.close(); }
});
