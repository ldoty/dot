import { test, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { ISSUER, accessToken } from '../../../platform/tests/helpers/tokens.mjs';
import { fakeTable } from '../../../platform/tests/helpers/fake-table.mjs';
import { caller } from '../../../platform/tests/helpers/http.mjs';

Object.assign(process.env, { TABLE: 'family-house-rules', GROUP: 'family_house_rules', ISSUER, CLIENT_ID: 'house-rules-client', TZ_HOME: 'America/New_York' });
const table = fakeTable();
const { handler } = await import('../api/api.mjs');
const token = () => accessToken({ clientId: 'house-rules-client', group: 'family_house_rules' });
const call = caller(handler, ['GET /jars', 'POST /jars/{kid}']);
const HTML = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8').replace('<script src="family-auth.js"></script>', '');
const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const API = 'https://api.test';
const NOON = Date.parse('2026-12-02T17:00:00Z');
const DAY = 86400000;

beforeEach(() => { table.clear(); mock.timers.enable({ apis: ['Date'], now: NOON }); });
afterEach(() => mock.timers.reset());

async function open() {
  const dom = new JSDOM(HTML, {
    runScripts: 'dangerously', url: 'https://house-rules.dot-y.co/', pretendToBeVisual: true,
    beforeParse(w) {
      w.FamilyAuth = { init: async () => ({ email: 't' }), accessToken: async () => token(), autoLogin: () => false, login() {}, logout() {} };
      w.confirm = () => true;
      w.fetch = async (url, o = {}) => {
        const json = (status, body) => ({ ok: status < 300, status, json: async () => body });
        if (url === 'config.json') return json(200, { apiUrl: API });
        const r = await call(o.method || 'GET', url.slice(API.length), o.body ? JSON.parse(o.body) : undefined, token());
        return json(r.status, r.body);
      };
    },
  });
  await wait(80);
  const d = dom.window.document;
  const el = (sel) => { const e = d.querySelector(sel); if (!e) throw new Error(`missing ${sel}`); return e; };
  return {
    d, el, close: () => dom.window.close(),
    click: async (sel) => { el(sel).click(); await wait(); },
    count: (kid) => +el(`[data-jar="${kid}"] .count`).firstChild.textContent,
    stars: (kid) => d.querySelectorAll(`[data-jar="${kid}"] svg path[fill="var(--sun)"]`).length,
    submit: async (sel) => { el(sel).dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })); await wait(); },
  };
}

test('two jars with their counts and the stars drawn in them', async () => {
  await call('GET', '/jars', undefined, token());
  mock.timers.setTime(NOON + 3 * DAY);
  const p = await open();
  assert.deepEqual([...p.d.querySelectorAll('.jar h2')].map((h) => h.textContent), ['Bastion', 'Tempi']);
  assert.equal(p.count('bastion'), 3);
  assert.equal(p.stars('bastion'), 3);
  p.close();
});

test('star now drops a star in and can’t be given twice', async () => {
  const p = await open();
  await p.click('[data-jar="tempi"] [data-act="star"]');
  assert.equal(p.count('tempi'), 1);
  assert.equal(p.stars('tempi'), 1);
  assert.ok(p.el('[data-jar="tempi"] .new-star'));
  assert.ok(p.el('[data-jar="tempi"] [data-act="star"]').disabled);
  assert.equal(p.count('bastion'), 0);
  p.close();
});

test('no star today takes a note, shown on the jar and under the calendar', async () => {
  const p = await open();
  await p.click('[data-holdopen="bastion"]');
  p.el('#note-bastion').value = 'Yelled at bedtime';
  await p.submit('[data-hold="bastion"]');
  assert.match(p.el('[data-jar="bastion"] .today').textContent, /No star today.*Yelled at bedtime/);
  assert.match(p.el('.notes').textContent, /Bastion, Dec 2.*Yelled at bedtime/);
  p.close();
});

test('remove a star, and the button is off when the jar is empty', async () => {
  await call('GET', '/jars', undefined, token());
  mock.timers.setTime(NOON + DAY);
  const p = await open();
  assert.equal(p.count('tempi'), 1);
  await p.click('[data-jar="tempi"] [data-act="remove"]');
  assert.equal(p.count('tempi'), 0);
  assert.ok(p.el('[data-jar="tempi"] [data-act="remove"]').disabled);
  p.close();
});

test('the calendar summarizes the month against the one before', async () => {
  mock.timers.setTime(Date.parse('2026-11-20T17:00:00Z'));
  await call('GET', '/jars', undefined, token()); // jars start Nov 20
  const rev = async (kid) => (await call('GET', '/jars', undefined, token())).body.jars.find((j) => j.kid === kid).rev;
  await call('POST', '/jars/tempi', { action: 'none', rev: await rev('tempi'), note: 'Lied about homework' }, token());
  mock.timers.setTime(NOON); // Dec 2: Nov 20-30 closed (Tempi 10 of 11), Dec 1 closed
  const p = await open();
  assert.equal(p.el('.cal-head h2').textContent, 'December 2026');
  assert.match(p.el('.summary').textContent, /Tempi: 1 of 1 days100% of days, up from 91% the month before/);
  await p.click('[data-month="-1"]');
  assert.equal(p.el('.cal-head h2').textContent, 'November 2026');
  assert.ok(p.el('[data-month="-1"]').disabled);
  assert.match(p.el('.notes').textContent, /Tempi, Nov 20.*Lied about homework/);
  assert.equal(p.d.querySelectorAll('.day .n').length, 1);
  p.close();
});
