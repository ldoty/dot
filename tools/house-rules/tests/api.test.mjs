import { test, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { ISSUER, accessToken, forgedToken } from '../../../platform/tests/helpers/tokens.mjs';
import { fakeTable } from '../../../platform/tests/helpers/fake-table.mjs';
import { caller } from '../../../platform/tests/helpers/http.mjs';

Object.assign(process.env, { TABLE: 'family-house-rules', GROUP: 'family_house_rules', ISSUER, CLIENT_ID: 'house-rules-client', TZ_HOME: 'America/New_York' });
const table = fakeTable();
const { handler } = await import('../api/api.mjs');
const member = () => accessToken({ clientId: 'house-rules-client', group: 'family_house_rules' });
const callApi = caller(handler, ['GET /jars', 'POST /jars/{kid}']);
const call = (m, p, b, t = member()) => callApi(m, p, b, t);

// Noon at home on a Wednesday; tests move the clock a day at a time.
const NOON = Date.parse('2026-12-02T17:00:00Z');
const DAY = 86400000;
beforeEach(() => { table.clear(); mock.timers.enable({ apis: ['Date'], now: NOON }); });
afterEach(() => mock.timers.reset());
const later = (days) => mock.timers.setTime(NOON + days * DAY);

const jar = async (kid) => (await call('GET', '/jars')).body.jars.find((j) => j.kid === kid);
async function act(kid, action, note) {
  const { rev } = await jar(kid);
  return call('POST', `/jars/${kid}`, { action, rev, note });
}

test('refuses missing, forged, wrong-group and other-tool tokens', async () => {
  assert.equal((await call('GET', '/jars', undefined, null)).status, 401);
  assert.equal((await call('GET', '/jars', undefined, forgedToken({ clientId: 'house-rules-client', group: 'family_house_rules' }))).status, 401);
  assert.equal((await call('GET', '/jars', undefined, accessToken({ clientId: 'house-rules-client', group: 'someone_else' }))).status, 403);
  assert.equal((await call('GET', '/jars', undefined, accessToken({ clientId: 'other-tool', group: 'family_house_rules' }))).status, 401);
  assert.equal((await call('POST', '/jars/tempi', { action: 'star', rev: 1 }, null)).status, 401);
});

test('two jars, both empty on the first day', async () => {
  const r = await call('GET', '/jars');
  assert.equal(r.body.today, '2026-12-02');
  assert.deepEqual(r.body.jars.map((j) => [j.kid, j.count, j.today]), [['bastion', 0, null], ['tempi', 0, null]]);
});

test('a day with no mark earns its star when it ends', async () => {
  await jar('tempi');
  later(1);
  assert.equal((await jar('tempi')).count, 1);
  later(3);
  assert.equal((await jar('tempi')).count, 3);
});

test('star now counts today, and only once a day', async () => {
  assert.equal((await act('bastion', 'star')).body.count, 1);
  assert.equal((await act('bastion', 'star')).body.count, 1);
  later(1); // the given star is the day's star; no extra auto star on top
  assert.equal((await jar('bastion')).count, 1);
});

test('no star today blocks the auto star; clearing it brings it back', async () => {
  assert.equal((await act('tempi', 'none')).body.today, 'none');
  later(1);
  assert.equal((await jar('tempi')).count, 0);
  assert.equal((await jar('tempi')).days.at(-2).got, 'none');
  // marking and then clearing on the same day leaves the auto star in place
  await act('tempi', 'none');
  await act('tempi', 'auto');
  later(2);
  assert.equal((await jar('tempi')).count, 1);
});

test('no star today also takes back a star given today', async () => {
  await act('bastion', 'star');
  assert.equal((await act('bastion', 'none')).body.count, 0);
});

test('remove takes one out, and not from an empty jar', async () => {
  await jar('bastion');
  later(2);
  assert.equal((await act('bastion', 'remove')).body.count, 1);
  assert.equal((await act('bastion', 'remove')).body.count, 0);
  assert.equal((await act('bastion', 'remove')).status, 400);
  assert.equal((await jar('bastion')).count, 0);
});

test('jars are kept apart', async () => {
  await act('bastion', 'star');
  assert.equal((await jar('tempi')).count, 0);
});

test('a stale rev gets 409 with the current jar', async () => {
  const { rev } = await jar('tempi');
  await call('POST', '/jars/tempi', { action: 'star', rev });
  const r = await call('POST', '/jars/tempi', { action: 'none', rev });
  assert.equal(r.status, 409);
  assert.equal(r.body.jar.today, 'star');
});

test('the day turns over at midnight at home, not in UTC', async () => {
  await jar('tempi');
  mock.timers.setTime(Date.parse('2026-12-03T03:00:00Z')); // 10pm the same evening at home
  assert.equal((await call('GET', '/jars')).body.today, '2026-12-02');
  assert.equal((await jar('tempi')).count, 0);
  mock.timers.setTime(Date.parse('2026-12-03T05:30:00Z')); // 12:30am at home
  assert.equal((await jar('tempi')).count, 1);
});

test('validates input', async () => {
  const { rev } = await jar('tempi');
  assert.equal((await call('POST', '/jars/nobody', { action: 'star', rev })).status, 404);
  assert.equal((await call('POST', '/jars/tempi', { action: 'two', rev })).status, 400);
  assert.equal((await call('POST', '/jars/tempi', { action: 'star' })).status, 400);
});

test('a held-back day keeps its note for the calendar', async () => {
  const r = await act('tempi', 'none', '  Yelled at bedtime ');
  assert.equal(r.body.note, 'Yelled at bedtime');
  later(1);
  await act('tempi', 'remove'); // nothing in the jar yet
  const j = await jar('tempi');
  assert.deepEqual(j.days, [
    { day: '2026-12-02', got: 'none', note: 'Yelled at bedtime' },
    { day: '2026-12-03', got: 'pending' },
  ]);
  assert.equal(j.note, '');
});

test('giving the star or clearing the mark drops the note', async () => {
  await act('bastion', 'none', 'Hit his sister');
  assert.equal((await act('bastion', 'star')).body.note, '');
  await act('bastion', 'none', 'Hit his sister');
  assert.equal((await act('bastion', 'auto')).body.note, '');
  assert.equal((await act('bastion', 'none', 'x'.repeat(500))).body.note.length, 300);
  assert.equal((await act('bastion', 'none', 7)).status, 400);
});

test('the calendar shows which day stars were taken out', async () => {
  await jar('bastion');
  later(3);
  await act('bastion', 'remove');
  await act('bastion', 'remove');
  const j = await jar('bastion');
  assert.equal(j.count, 1);
  assert.deepEqual(j.days.at(-1), { day: '2026-12-05', got: 'pending', removed: 2 });
  assert.equal(j.days.length, 4);
});

test('edit sets the count, kept as the difference on that day', async () => {
  await jar('tempi');
  later(2); // 2 earned
  const r = await call('POST', '/jars/tempi', { action: 'edit', count: 10, rev: (await jar('tempi')).rev });
  assert.equal(r.body.count, 10);
  assert.equal(r.body.days.at(-1).adjusted, 8);
  later(3); // one more day's star lands on top of the edit
  assert.equal((await jar('tempi')).count, 11);
  assert.equal((await call('POST', '/jars/tempi', { action: 'edit', count: 0, rev: (await jar('tempi')).rev })).body.count, 0);
  later(4);
  assert.equal((await jar('tempi')).count, 1);
});

test('edit lands exactly even when the jar was floored at zero', async () => {
  await act('bastion', 'star');
  await act('bastion', 'remove');
  await act('bastion', 'none'); // earned 0, removed 1: shown as 0
  assert.equal((await jar('bastion')).count, 0);
  assert.equal((await call('POST', '/jars/bastion', { action: 'edit', count: 3, rev: (await jar('bastion')).rev })).body.count, 3);
});

test('edit validates the count', async () => {
  const { rev } = await jar('tempi');
  for (const count of [undefined, -1, 2.5, '4', 10000]) {
    assert.equal((await call('POST', '/jars/tempi', { action: 'edit', count, rev })).status, 400, String(count));
  }
});

test('spend takes stars out with what they were spent on', async () => {
  await jar('tempi');
  later(5);
  const { rev } = await jar('tempi');
  const r = await call('POST', '/jars/tempi', { action: 'spend', count: 3, note: ' Ice cream ', rev });
  assert.equal(r.body.count, 2);
  await call('POST', '/jars/tempi', { action: 'spend', count: 1, note: '$1', rev: r.body.rev });
  const j = await jar('tempi');
  assert.equal(j.count, 1);
  assert.deepEqual(j.days.at(-1).spent, [{ count: 3, note: 'Ice cream' }, { count: 1, note: '$1' }]);
  later(6);
  assert.equal((await jar('tempi')).count, 2); // spends stay spent as new stars come in
});

test('spend needs a note and enough stars', async () => {
  await jar('bastion');
  later(2);
  const { rev } = await jar('bastion');
  assert.equal((await call('POST', '/jars/bastion', { action: 'spend', count: 3, note: 'Movie pick', rev })).status, 400);
  assert.equal((await call('POST', '/jars/bastion', { action: 'spend', count: 1, note: '  ', rev })).status, 400);
  assert.equal((await call('POST', '/jars/bastion', { action: 'spend', count: 0, note: 'x', rev })).status, 400);
  assert.equal((await call('POST', '/jars/bastion', { action: 'spend', count: 2, note: 'Movie pick', rev })).body.count, 0);
});

test('taking back a star that was removed leaves no hidden debt', async () => {
  // give today's star, take it out, undo today: the jar is empty, and the next star counts
  await act('bastion', 'star');
  await act('bastion', 'remove');
  await act('bastion', 'auto');
  assert.equal((await jar('bastion')).count, 0);
  assert.equal((await act('bastion', 'star')).body.count, 1);
  // the same through "no star today"
  await act('tempi', 'star');
  await act('tempi', 'remove');
  await act('tempi', 'none');
  later(1);
  assert.equal((await jar('tempi')).count, 0);
  later(2);
  assert.equal((await jar('tempi')).count, 1);
});

test('a jar already in debt is healed by its next change', async () => {
  await jar('bastion');
  // the state the first release could leave: a removal with no star left to take
  table.put({ ...table.get('TOOL', 'JAR#bastion'), removedOn: { '2026-12-02': 1 } });
  assert.equal((await jar('bastion')).count, 0);
  const r = await act('bastion', 'star');
  assert.equal(r.body.count, 1);
  assert.equal(r.body.days.at(-1).removed, undefined); // the removal that took nothing is gone
});
