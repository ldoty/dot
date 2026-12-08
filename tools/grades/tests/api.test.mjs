import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ISSUER, accessToken, forgedToken } from '../../../platform/tests/helpers/tokens.mjs';
import { fakeTable } from '../../../platform/tests/helpers/fake-table.mjs';
import { caller } from '../../../platform/tests/helpers/http.mjs';
import { AMBER, LUKE, seed } from './helpers/seed.mjs';
import { ROUTES } from './helpers/routes.mjs';

Object.assign(process.env, { TABLE: 'family-grades', GROUP: 'family_grades', ISSUER, CLIENT_ID: 'grades-client', PEOPLE_TABLE: 'family-people' });
const table = fakeTable();
const { handler } = await import('../api/api.mjs');

const callApi = caller(handler, ROUTES);
const as = (username) => accessToken({ clientId: 'grades-client', group: 'family_grades', username });
const call = (m, p, b, t = as(LUKE)) => callApi(m, p, b, t);

beforeEach(() => { table.clear(); seed(table); });

test('the routes in infra/api.tf are the ones the handler serves', async () => {
  assert.deepEqual([...ROUTES].sort(), [
    'DELETE /students/{student}/assignments/{assignment}/addressed', 'DELETE /students/{student}/notes/{note}',
    'GET /grades', 'GET /students/{student}/classes/{class}', 'POST /students/{student}/notes',
    'PUT /students/{student}/assignments/{assignment}/addressed', 'PUT /students/{student}/notes/{note}',
  ]);
  for (const r of ROUTES) {
    const res = await handler({ routeKey: r, headers: { authorization: `Bearer ${as(LUKE)}` }, pathParameters: { student: '101', class: '11', note: 'aaaaaaaaaaaa', assignment: '3' }, body: '{}' });
    assert.notEqual(JSON.parse(res.body).error, 'no route', r);
  }
});

test('refuses missing, forged, wrong-group and other-tool tokens', async () => {
  assert.equal((await call('GET', '/grades', undefined, null)).status, 401);
  assert.equal((await call('GET', '/grades', undefined, forgedToken({ clientId: 'grades-client', group: 'family_grades' }))).status, 401);
  assert.equal((await call('GET', '/grades', undefined, accessToken({ clientId: 'grades-client', group: 'someone_else' }))).status, 403);
  assert.equal((await call('GET', '/grades', undefined, accessToken({ clientId: 'other-tool', group: 'family_grades' }))).status, 401);
});

test('the grades table: each class with its grades by term, attendance, missing work and note counts', async () => {
  await call('POST', '/students/101/notes', { classId: '11', text: 'Talked to Mr. Lee' });
  const { status, body } = await call('GET', '/grades');
  assert.equal(status, 200);
  assert.deepEqual(body.lastCheck, { at: '2026-12-07T21:00:00.000Z', ok: true, error: null });
  const [s] = body.students;
  assert.deepEqual([s.id, s.name, s.terms], ['101', 'Robin', ['Q1', 'Q2', 'E1', 'S1']]);
  assert.deepEqual(s.courses[0], {
    id: '11', period: '1(A)', course: 'Math 7', teacher: 'Lee, Pat', room: '12', grades: { Q1: { pct: 95 }, Q2: { pct: 93 } },
    // the worksheet is listed under Q2 and S1: missing once, with no note on it yet
    absences: 3, tardies: 1, missing: { none: 1, followUp: 0, addressed: 0 }, notes: 1,
  });
  assert.deepEqual([s.courses[1].missing, s.courses[1].notes], [{ none: 0, followUp: 0, addressed: 0 }, 0]);
  assert.deepEqual(s.missing, [{ classId: '11', course: 'Math 7', term: 'Q2', id: '3', name: 'Worksheet', due: '2026-11-20', bucket: 'none' }]);
});

test('a class: its assignments by term and its notes, by name', async () => {
  await call('POST', '/students/101/notes', { classId: '11', text: 'Retake on Friday' }, as(AMBER));
  await call('POST', '/students/101/notes', { classId: '11', assignmentId: '3', text: 'Turned in late, ask' });
  await call('POST', '/students/101/notes', { classId: '12', text: 'Not this class' });
  const { status, body } = await call('GET', '/students/101/classes/11');
  assert.equal(status, 200);
  assert.deepEqual([body.student, body.class.course, body.terms], [{ id: '101', name: 'Robin' }, 'Math 7', ['Q1', 'Q2', 'E1', 'S1']]);
  assert.deepEqual(Object.fromEntries(Object.entries(body.assignments).map(([t, l]) => [t, l.map((a) => a.name)])),
    { Q1: ['Unit 3 Test'], Q2: ['Quiz 4', 'Worksheet'], S1: ['Unit 3 Test', 'Quiz 4', 'Worksheet'] });
  assert.deepEqual(body.notes.map((n) => [n.text, n.by, n.mine, n.assignmentId]), [
    ['Retake on Friday', 'Amber', false, null],
    ['Turned in late, ask', 'Luke', true, '3'],
  ]);
  assert.equal((await call('GET', '/students/101/classes/99')).status, 404);
  assert.equal((await call('GET', '/students/202/classes/11')).status, 404);
});

test('only the person who wrote a note can change or delete it', async () => {
  const mine = (await call('POST', '/students/101/notes', { classId: '11', text: ' First thought ' })).body;
  assert.equal(mine.text, 'First thought');
  assert.match(mine.id, /^[a-z0-9]{21}$/);
  assert.equal((await call('PUT', `/students/101/notes/${mine.id}`, { text: 'Not yours' }, as(AMBER))).status, 403);
  assert.equal((await call('DELETE', `/students/101/notes/${mine.id}`, undefined, as(AMBER))).status, 403);
  const edited = await call('PUT', `/students/101/notes/${mine.id}`, { text: 'Second thought' });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.text, 'Second thought');
  assert.ok(edited.body.editedAt);
  assert.equal((await call('DELETE', `/students/101/notes/${mine.id}`)).status, 200);
  assert.deepEqual((await call('GET', '/students/101/classes/11')).body.notes, []);
  assert.equal((await call('DELETE', `/students/101/notes/${mine.id}`)).status, 404);
});

test('notes are checked: a real class, a sensible assignment, some text, not too much', async () => {
  assert.equal((await call('POST', '/students/101/notes', { classId: '99', text: 'x' })).status, 404);
  assert.equal((await call('POST', '/students/202/notes', { classId: '11', text: 'x' })).status, 404);
  assert.equal((await call('POST', '/students/101/notes', { classId: '11', assignmentId: 'x"y', text: 'x' })).status, 400);
  assert.equal((await call('POST', '/students/101/notes', { classId: '11', text: '   ' })).status, 400);
  assert.equal((await call('POST', '/students/101/notes', { classId: '11', text: 'x'.repeat(5000) })).body.text.length, 2000);
  assert.equal((await call('GET', '/students/bad%20id/classes/11')).status, 400);
  assert.equal((await call('PUT', '/students/101/notes/NOT-AN-ID', { text: 'x' })).status, 400);
});

test('missing work moves from no note, to follow up (a note on it), to addressed (ticked), and back', async () => {
  const bucketNow = async () => (await call('GET', '/grades')).body.students[0].missing[0].bucket;
  assert.equal(await bucketNow(), 'none');
  await call('POST', '/students/101/notes', { classId: '11', text: 'A note on the class isn’t one on the worksheet' });
  assert.equal(await bucketNow(), 'none');
  const note = (await call('POST', '/students/101/notes', { classId: '11', assignmentId: '3', text: 'Emailed the teacher' })).body;
  assert.equal(await bucketNow(), 'followUp');

  // Anyone in the family can tick it, not just whoever wrote the note
  const mark = await call('PUT', '/students/101/assignments/3/addressed', { classId: '11' }, as(AMBER));
  assert.equal(mark.status, 200);
  assert.equal(mark.body.by, 'Amber');
  assert.equal(await bucketNow(), 'addressed');
  assert.deepEqual((await call('GET', '/grades')).body.students[0].courses[0].missing, { none: 0, followUp: 0, addressed: 1 });
  assert.deepEqual(Object.keys((await call('GET', '/students/101/classes/11')).body.addressed), ['3']);
  assert.deepEqual((await call('GET', '/students/101/classes/12')).body.addressed, {});

  assert.equal((await call('DELETE', '/students/101/assignments/3/addressed')).status, 200);
  assert.equal(await bucketNow(), 'followUp');
  await call('DELETE', `/students/101/notes/${note.id}`);
  assert.equal(await bucketNow(), 'none');
});

test('only an assignment the check has seen in that class can be marked', async () => {
  assert.equal((await call('PUT', '/students/101/assignments/99/addressed', { classId: '11' })).status, 404);
  assert.equal((await call('PUT', '/students/101/assignments/3/addressed', { classId: '12' })).status, 404);
  assert.equal((await call('PUT', '/students/101/assignments/3/addressed', { classId: 'x' })).status, 400);
  assert.equal((await call('PUT', '/students/101/assignments/abc/addressed', { classId: '11' })).status, 400);
});

test('the grades are read-only here: nothing in the API writes them', () => {
  const src = readFileSync(new URL('../api/api.mjs', import.meta.url), 'utf8');
  const writes = [...src.matchAll(/new (?:Put|Delete|Update)Command\(\{[^}]*?(?:Item: (\w+)|Key: \{ pk: (\w+)\.pk)/g)].map((m) => m[1] || m[2]);
  assert.deepEqual(writes, ['note', 'note', 'next', 'row']);
});
