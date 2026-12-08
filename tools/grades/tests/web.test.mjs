import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { ISSUER, accessToken } from '../../../platform/tests/helpers/tokens.mjs';
import { fakeTable } from '../../../platform/tests/helpers/fake-table.mjs';
import { caller } from '../../../platform/tests/helpers/http.mjs';
import { AMBER, LUKE, seed } from './helpers/seed.mjs';
import { ROUTES } from './helpers/routes.mjs';

Object.assign(process.env, { TABLE: 'family-grades', GROUP: 'family_grades', ISSUER, CLIENT_ID: 'grades-client', PEOPLE_TABLE: 'family-people' });
const table = fakeTable();
const { handler } = await import('../api/api.mjs');
const call = caller(handler, ROUTES);
const HTML = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8').replace('<script src="family-auth.js"></script>', '');
const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const API = 'https://api.test';
beforeEach(() => { table.clear(); seed(table); });

async function open({ hash = '', who = LUKE, group = 'family_grades' } = {}) {
  const token = () => accessToken({ clientId: 'grades-client', group, username: who });
  const dom = new JSDOM(HTML, {
    runScripts: 'dangerously', url: `https://grades.dot-y.co/${hash}`, pretendToBeVisual: true,
    beforeParse(w) {
      w.FamilyAuth = { init: async () => ({ email: 't' }), accessToken: async () => token(), autoLogin: () => false, login() {}, logout() {} };
      w.confirm = () => true;
      w.scrollTo = () => {};
      w.fetch = async (url, o = {}) => {
        const json = (status, body) => ({ ok: status < 300, status, json: async () => body });
        if (url === 'config.json') return json(200, { apiUrl: API });
        const r = await call(o.method || 'GET', url.slice(API.length), o.body ? JSON.parse(o.body) : undefined, token());
        return json(r.status, r.body);
      };
    },
  });
  await wait(80);
  const w = dom.window, d = w.document;
  const all = (sel) => [...d.querySelectorAll(sel)];
  const el = (sel) => { const e = d.querySelector(sel); if (!e) throw new Error(`missing ${sel}`); return e; };
  return {
    w, d, el, all, close: () => w.close(),
    text: (sel) => el(sel).textContent.replace(/\s+/g, ' ').trim(),
    go: async (h) => { w.location.hash = h; await wait(80); },
    click: async (sel) => { el(sel).click(); await wait(60); },
    write: async (form, text) => {
      el(`[data-form="${form}"] textarea`).value = text;
      el(`[data-form="${form}"]`).dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
      await wait(60);
    },
  };
}

test('the grades table, as PowerSchool lays it out', async () => {
  const p = await open();
  assert.deepEqual(p.all('.grid thead th').map((t) => t.textContent), ['Exp', 'Course', 'Q1', 'Q2', 'E1', 'S1', 'Abs', 'Tardy']);
  const rows = p.all('.grid tbody tr').map((r) => [...r.children].map((c) => c.textContent.replace(/\s+/g, ' ').trim()));
  assert.deepEqual(rows, [
    ['1(A)', 'Math 7Lee, Pat · Rm 121 missing, no note', '95', '93', '–', '–', '3', '1'],
    ['2(A)', 'EnglishKim, Jo · Rm 4', '68', '–', '–', '–', '3', '0'],
  ]);
  // Columns nobody has a grade in yet hide on a phone; a low grade stands out
  assert.ok(p.el('.grid thead th:nth-child(5)').classList.contains('empty'));
  assert.ok(p.el('.grid tbody tr:nth-child(2) td.g a').classList.contains('low'));
  assert.match(p.text('#checked'), /^From PowerSchool, checked every afternoon\. Last checked Mon, Dec 7, 4:00 PM\.$/);
  assert.equal(p.el('.grid tbody tr td.g a').getAttribute('href'), '#/101/11/Q1');
  p.close();
});

test('a class opens on its latest graded term; the term buttons switch, like PowerSchool’s grade links', async () => {
  const p = await open();
  await p.click('.grid td.course a');
  assert.equal(p.text('.head h2'), 'Math 7');
  assert.deepEqual(p.all('.terms a').map((a) => a.textContent), ['Q195', 'Q293', 'S1–']);
  assert.equal(p.text('.terms a.on b'), 'Q2');
  assert.deepEqual(p.all('.asg:not(.headrow) .name').map((n) => n.textContent), ['Quiz 4', 'Worksheet'], 'newest first');
  assert.ok(p.all('.asg')[2].classList.contains('b-none'));
  assert.match(p.all('.asg')[2].textContent, /Missing, no note/);
  await p.click('.terms a:first-child');
  assert.deepEqual(p.all('.asg:not(.headrow) .name').map((n) => n.textContent), ['Unit 3 Test']);
  await p.click('.back');
  assert.ok(p.el('.grid'));
  p.close();
});

test('notes: on the class and on an assignment, shown by name; yours to edit and delete', async () => {
  await call('POST', '/students/101/notes', { classId: '11', text: 'Amber’s note' }, accessToken({ clientId: 'grades-client', group: 'family_grades', username: AMBER }));
  const p = await open({ hash: '#/101/11' });
  assert.deepEqual(p.all('.side .notes li').map((li) => li.firstChild.textContent), ['Amber’s note']);
  assert.equal(p.all('.side .notes li [data-edit]').length, 0, 'not yours to change');

  await p.write('class', 'Talked to Mr. Lee about the retake');
  assert.deepEqual(p.all('.side .notes li').map((li) => li.firstChild.textContent), ['Amber’s note', 'Talked to Mr. Lee about the retake']);
  assert.match(p.text('.side .notes li:last-child .meta'), /^Luke · /);

  await p.click('.asg [data-add="3"]');
  await p.write('a-3', 'Says it was turned in');
  assert.equal(p.text('[data-assignment="3"] .notes li').startsWith('Says it was turned in'), true);

  await p.click('[data-assignment="3"] [data-edit]');
  await p.write(`e-${p.el('[data-assignment="3"] [data-form^="e-"]').dataset.form.slice(2)}`, 'Turned in Monday');
  assert.match(p.text('[data-assignment="3"] .notes li'), /^Turned in MondayLuke · .* · edited/);

  await p.click('[data-assignment="3"] [data-del]');
  assert.equal(p.all('[data-assignment="3"] .notes li').length, 0);

  // The class row back home counts its notes
  await p.go('#/101');
  assert.match(p.text('.grid tbody tr:first-child td.course'), /2 notes/);
  p.close();
});

test('missing work at a glance: red with no note, yellow to follow up, blue once addressed', async () => {
  const p = await open();
  const bucketItems = () => p.all('.bucket').map((b) => [b.className.replace('bucket ', ''), b.querySelector('h3').textContent, b.querySelectorAll('li').length]);
  assert.deepEqual(bucketItems(), [['b-none', 'Missing, no note1', 1], ['b-followUp', 'Missing, follow up0', 0], ['b-addressed', 'Missing, addressed0', 0]]);
  assert.equal(p.text('.bucket.b-none li'), 'WorksheetMath 7 · due 11/20');
  assert.equal(p.el('.bucket.b-none li a').getAttribute('href'), '#/101/11/Q2');

  // A note on it: follow up, and the box to tick it off appears
  await p.click('.bucket.b-none li a');
  const row = () => p.el('[data-assignment="3"]');
  assert.ok(row().classList.contains('b-none'));
  assert.equal(p.all('[data-assignment="3"] input[data-addr]').length, 0, 'nothing to tick until there’s a note');
  await p.click('[data-assignment="3"] [data-add="3"]');
  await p.write('a-3', 'Emailed Mr. Lee');
  assert.ok(row().classList.contains('b-followUp'));
  assert.match(row().textContent, /Missing, follow up/);

  // Ticked: addressed, by whom
  const box = p.el('[data-assignment="3"] input[data-addr]');
  box.checked = true;
  box.dispatchEvent(new p.w.Event('change', { bubbles: true }));
  await p.go('#/101/11/Q2'); await new Promise((r) => setTimeout(r, 60));
  assert.ok(row().classList.contains('b-addressed'));
  assert.match(p.text('[data-assignment="3"] .check'), /^Addressed Luke · /);

  // Back home, the buckets and the class's badges have caught up
  await p.go('#/101');
  assert.deepEqual(bucketItems().map((b) => b[2]), [0, 0, 1]);
  assert.match(p.text('.grid tbody tr:first-child td.course'), /1 missing, addressed/);

  // Unticked: back to follow up
  await p.go('#/101/11/Q2');
  const again = p.el('[data-assignment="3"] input[data-addr]');
  again.checked = false;
  again.dispatchEvent(new p.w.Event('change', { bubbles: true }));
  await new Promise((r) => setTimeout(r, 80));
  assert.ok(row().classList.contains('b-followUp'));
  p.close();
});

test('someone without access is told so', async () => {
  const p = await open({ group: 'someone_else' });
  assert.match(p.text('#main'), /doesn’t have access to Grades/);
  p.close();
});

test('a failed last check says so, over the grades from the check before', async () => {
  table.put({ pk: 'STATUS', sk: 'LAST', at: '2026-12-08T21:00:00.000Z', ok: false, error: 'couldn’t check PowerSchool today (sign-in refused).' });
  const p = await open();
  assert.match(p.text('#checked'), /The last check, .* didn’t work: couldn’t check PowerSchool today \(sign-in refused\)\. These are the grades from the check before\./);
  p.close();
});

test('school text is shown as text, never as markup', async () => {
  const latest = table.get('LATEST', '101');
  latest.courses[0].course = '<img src=x onerror=alert(1)>Math';
  table.put(latest);
  const p = await open();
  assert.equal(p.all('.grid img').length, 0);
  assert.match(p.text('.grid td.course a'), /^<img src=x onerror=alert\(1\)>Math$/);
  p.close();
});
