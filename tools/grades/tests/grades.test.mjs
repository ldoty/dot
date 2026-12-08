import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fakeTable } from '../../../platform/tests/helpers/fake-table.mjs';
import {
  loginForm, pageKind, parseAssignments, parseGrades, parseStudents, parseTerms, scrape, scoresLinks, selectedStudent,
} from '../api/powerschool.mjs';
import { createRun, failureMessage, message } from '../api/run.mjs';
import { portal, ROBIN, SAM, LOGIN, ASSIGNMENTS, assignment } from './helpers/portal.mjs';

// ---- Parsing ----

test('reads the term columns as the portal heads them', () => {
  assert.deepEqual(parseTerms(ROBIN()), ['Q1', 'Q2', 'E1', 'S1']);
});

test('reads each class: teacher, a grade under each term column, absences and tardies', () => {
  assert.equal(pageKind(ROBIN()), 'grades');
  assert.deepEqual(parseGrades(ROBIN()), [
    { id: '11', period: '1(A)', course: 'Math 7', teacher: 'Lee, Pat', room: '12', grades: { Q1: { letter: 'A', pct: 95 }, Q2: { letter: 'A', pct: 93 } }, absences: 3, tardies: 1 },
    { id: '12', period: '2(A)', course: 'English & Writing', teacher: 'Lee, Pat', room: '12', grades: { Q1: { letter: 'B+', pct: 88 } }, absences: 3, tardies: 1 },
  ]);
});

test('reads each class’s scores page per term, and its assignments', () => {
  assert.deepEqual(scoresLinks(ROBIN())['11'], {
    Q1: 'scores.html?frn=00411&begdate=08/01/2026&fg=Q1&schoolid=7', Q2: 'scores.html?frn=00411&begdate=08/01/2026&fg=Q2&schoolid=7',
  });
  const code = assignment(9, 'Essay', '2026-12-03', 100, [{ actualscorekind: 'SCORE_CODE', actualscoreentered: 'Exc', isexempt: true, islate: true }], 'Writing');
  assert.deepEqual(parseAssignments([...ASSIGNMENTS({})['511|9101|Q2'], code]), [
    { id: '2', name: 'Worksheet 3', category: 'Classwork', due: '2026-11-20', possible: 10, score: null, pct: null, entered: null, flags: ['missing'], modified: null },
    { id: '1', name: 'Unit 4 Quiz', category: 'Quiz', due: '2026-12-01', possible: 22, score: 19.5, pct: 88.6, entered: null, flags: [], modified: '2026-12-02' },
    { id: '9', name: 'Essay', category: 'Writing', due: '2026-12-03', possible: 100, score: null, pct: null, entered: 'Exc', flags: ['late', 'exempt'], modified: null },
    { id: '3', name: 'Project', category: 'Project', due: '2026-12-10', possible: 50, score: null, pct: null, entered: null, flags: [], modified: null },
  ]);
});

test('finds the students and whose page it is', () => {
  assert.deepEqual(parseStudents(ROBIN()), [{ id: '101', name: 'Robin' }, { id: '202', name: 'Sam' }]);
  assert.deepEqual(selectedStudent(SAM), { id: '202', name: 'Sam' });
});

test('keeps the sign-in form’s hidden fields', () => {
  assert.deepEqual(loginForm(LOGIN), {
    action: '/guardian/home.html',
    fields: { serviceName: 'PS Parent Portal', credentialType: 'User Id and Password Credential', account: '', pw: '' },
  });
  assert.equal(pageKind(LOGIN), 'login');
});

// ---- Signing in ----

const base = 'https://ps.example';
const read = (over) => scrape({ base, account: 'parent', password: 'secret', fetchFn: portal(over).fetchFn });

test('signs in, keeps cookies across the redirect, reads every student and signs out', async () => {
  const { fetchFn, calls } = portal();
  const students = await scrape({ base, account: 'parent', password: 'secret', fetchFn });
  assert.deepEqual(students.map((s) => [s.id, s.name, s.terms, s.courses.map((c) => c.course)]), [
    ['101', 'Robin', ['Q1', 'Q2', 'E1', 'S1'], ['Math 7', 'English & Writing']],
    ['202', 'Sam', ['Q1', 'Q2', 'E1', 'S1'], ['Science']],
  ]);
  const post = calls.find((c) => c.method === 'POST');
  assert.equal(post.cookie, 'incap_ses=abc');
  assert.deepEqual(Object.fromEntries(new URLSearchParams(post.body)), {
    serviceName: 'PS Parent Portal', credentialType: 'User Id and Password Credential', account: 'parent', pw: 'secret', ldappassword: 'secret',
  });
  assert.match(calls.at(-1).path, /ac=logoff/);
  // Every term with a grade has its assignments read: Math's Q1 and Q2, English's Q1
  const [robin, sam] = students;
  assert.deepEqual(Object.fromEntries(Object.entries(robin.courses[0].assignments).map(([t, l]) => [t, l.map((a) => a.name)])),
    { Q1: ['Unit 3 Test'], Q2: ['Worksheet 3', 'Unit 4 Quiz', 'Project'] });
  assert.deepEqual(Object.keys(robin.courses[1].assignments), ['Q1']);
  assert.deepEqual(sam.courses[0].assignments.Q1.map((a) => [a.name, a.score]), [['Lab 1', 18]]);
  const lookup = calls.find((c) => c.path === '/ws/xte/assignment/lookup' && JSON.parse(c.body).store_codes[0] === 'Q2');
  assert.deepEqual(JSON.parse(lookup.body), { section_ids: [511], student_ids: [9101], store_codes: ['Q2'] });
  assert.equal(lookup.headers.referer, 'https://ps.example/guardian/scores.html?frn=00411&begdate=08/01/2026&fg=Q2&schoolid=7');
});

test('a refused sign-in, a bot check and a switch that didn’t happen are errors, not empty grades', async () => {
  await assert.rejects(read({ password: 'wrong' }), { kind: 'login', message: 'sign-in refused: Invalid Username or Password!' });
  await assert.rejects(read({ blocked: true }), { kind: 'blocked' });
  // The portal ignored the switch and showed Robin again: never file Robin's grades as Sam's
  await assert.rejects(read({ switches: false }), { kind: 'layout', message: 'couldn’t switch to Sam' });
});

test('never follows a redirect off the school’s site', async () => {
  const fetchFn = async () => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/' } });
  await assert.rejects(scrape({ base, account: 'a', password: 'b', fetchFn }), /off-site/);
});

test('a term whose assignments can’t be read keeps its grade and says so; the rest still come', async () => {
  const [robin, sam] = await read({ broken: '511|9101|Q2' });
  assert.deepEqual(Object.keys(robin.courses[0].assignments), ['Q1']);
  assert.deepEqual(robin.courses[0].assignmentsError, { Q2: 'PowerSchool 500 on /ws/xte/assignment/lookup: Server error' });
  assert.equal(robin.courses[0].grades.Q2.pct, 93);
  assert.equal(sam.courses[0].assignments.Q1.length, 1);
  assert.match(message([robin, sam], new Map(), 'today'), /\nCouldn’t read assignments for Math 7 \(Q2\)$/);
});

// ---- The daily run ----

const LUKE = 'luke-sub';
let table, texts, now;
beforeEach(() => {
  table = fakeTable();
  texts = [];
  now = new Date('2026-12-07T21:00:00Z');
});
const run = (over = {}) => createRun({
  table: 'grades', timeZone: 'America/New_York', now: () => now, recipients: [LUKE],
  scrape: () => read(over),
  contact: async () => ({ phone: '+18645550100' }),
  sendText: async (phone, body) => { texts.push({ phone, body }); },
  limit: async () => ({ ok: true }),
  ...over.deps,
})();

test('the first check keeps everything and says so; after that, the text is only the new grades', async () => {
  await run();
  assert.equal(texts[0].body, 'Dot-y grades: first check for Robin (2 grades), Sam (1 grades). From now on, texts list only new grades.');
  // The grades table as the page shows it, and each term's assignments in their own rows
  const latest = table.get('LATEST', '101');
  assert.deepEqual(latest.terms, ['Q1', 'Q2', 'E1', 'S1']);
  assert.equal(latest.courses[0].assignments, undefined, 'assignments aren’t kept on the class');
  assert.equal(latest.courses[0].absences, 3);
  assert.deepEqual(table.get('ASSIGN#101', '11#Q2').assignments.map((a) => a.name), ['Worksheet 3', 'Unit 4 Quiz', 'Project']);
  assert.equal(table.get('ASSIGN#101', '11#Q1').course, 'Math 7');
  assert.equal(table.get('GRADES#101', '2026-12-07').courses.length, 2);
  assert.deepEqual(table.get('STATUS', 'LAST'), { pk: 'STATUS', sk: 'LAST', at: now.toISOString(), ok: true, error: null });

  now = new Date('2026-12-08T21:00:00Z');
  await run();
  assert.equal(texts[1].body, 'Dot-y grades, Tue, Dec 8: no new grades today.');

  now = new Date('2026-12-09T21:00:00Z');
  await run({ robinPct: 95.5, quiz: 21, project: 45 });
  assert.equal(texts[2].body, 'Dot-y new grades, Wed, Dec 9\n'
    + 'Robin\n'
    + 'Math 7: Unit 4 Quiz 21/22 (95.5%) (was 19.5/22)\n'
    + 'Math 7: Project 45/50 (90%)');
  assert.equal(table.get('GRADES#101', '2026-12-07').courses[0].grades.Q2.pct, 93, 'each day’s grades are kept');
});

test('a grade listed under two terms (a semester repeats its quarters) is new once', async () => {
  await run({ semester: true });
  now = new Date('2026-12-08T21:00:00Z');
  await run({ semester: true, project: 45 });
  assert.equal(texts[1].body, 'Dot-y new grades, Tue, Dec 8\nRobin\nMath 7: Project 45/50 (90%)');
});

test('a check from before assignments had their own rows counts as a first check, not a flood of “new”', async () => {
  table.put({ pk: 'LATEST', sk: '101', name: 'Robin', courses: [{ id: '11', course: 'Math 7', grades: {}, assignments: [] }], at: '2026-12-06T21:00:00.000Z' });
  await run();
  assert.match(texts[0].body, /^Dot-y grades: first check for Robin \(2 grades\)/);
});

test('a failed check is texted too, keeps the last good grades, and never touches notes', async () => {
  const note = { pk: 'NOTE#101', sk: '0abc123def456', id: '0abc123def456', classId: '11', assignmentId: null, text: 'Ask about the retake', by: LUKE, at: '2026-12-01T12:00:00.000Z' };
  table.put(note);
  await run();
  const good = table.get('LATEST', '101').at;
  now = new Date('2026-12-08T21:00:00Z');
  await run({ password: 'changed' });
  assert.equal(texts[1].body, 'Dot-y grades, Tue, Dec 8: couldn’t check PowerSchool today (sign-in refused: Invalid Username or Password!).');
  assert.deepEqual(table.get('NOTE#101', note.sk), note);
  assert.equal(table.get('LATEST', '101').at, good);
  assert.equal(table.get('STATUS', 'LAST').ok, false);
  assert.equal(table.get('STATUS', 'LAST').error, texts[1].body, 'the page shows the same plain reason');
});

test('no verified phone or the daily limit: recorded, not sent', async () => {
  const r = await run({ deps: { contact: async () => ({ phone: null }) } });
  assert.deepEqual(r.sent, [{ to: LUKE, error: 'no verified phone' }]);
  const r2 = await run({ deps: { limit: async () => ({ ok: false }) } });
  assert.match(r2.sent[0].error, /limit/);
  assert.equal(texts.length, 0);
});

test('a failure text names PowerSchool’s problems, never our internals', () => {
  assert.equal(failureMessage('today', Object.assign(new Error('the site’s bot check stopped the sign-in'), { kind: 'blocked' })),
    'Dot-y grades, today: couldn’t check PowerSchool today (the site’s bot check stopped the sign-in).');
  assert.equal(failureMessage('today', new Error('User: arn:aws:sts::123:assumed-role/x is not authorized to perform: ssm:GetParameter')),
    'Dot-y grades, today: couldn’t check PowerSchool today (something went wrong on our side; the details are in the run log).');
});

test('a long day’s text stays under Twilio’s limit', () => {
  const courses = Array.from({ length: 12 }, (_, i) => ({ id: `${i}`, course: `Class ${i}`, grades: { Q2: { pct: 90 } },
    assignments: { Q2: Array.from({ length: 30 }, (_, j) => ({ id: `${i}-${j}`, name: `A long assignment name number ${j}`, due: '2026-12-01', possible: 10, score: 9, pct: 90, entered: null, flags: [] })) } }));
  const text = message([{ id: '1', name: 'Kit', courses }], new Map([['1', new Map()]]), 'today');
  assert.ok(text.length <= 1500, text.length);
  assert.match(text, /and 345 more/);
});

test('the Lambda packages hold every file their handlers import', () => {
  const infra = (f) => readFileSync(new URL(`../infra/${f}`, import.meta.url), 'utf8');
  const packed = (tf) => [...tf.matchAll(/filename = "([\w.-]+\.mjs)"/g)].map((m) => m[1]);
  const files = (f) => [...readFileSync(new URL(`../api/${f}`, import.meta.url), 'utf8').matchAll(/from '\.\/([\w.-]+\.mjs)'|import\('\.\/([\w.-]+\.mjs)'\)/g)].map((m) => m[1] || m[2]);
  for (const [tf, entry] of [['run.tf', 'run.mjs'], ['api.tf', 'api.mjs']]) {
    for (const f of [entry, ...files(entry)]) assert.ok(packed(infra(tf)).includes(f), `${tf} is missing ${f}`);
  }
  assert.match(infra('run.tf'), /handler\s+= "run\.handler"/);
  assert.ok(files('run.mjs').includes('powerschool.mjs'));
});
