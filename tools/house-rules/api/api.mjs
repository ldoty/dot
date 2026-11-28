// House rules API: a star jar per kid. Routes (all require a family_house_rules access token):
//   GET  /jars              -> { today, jars: [{ kid, name, count, today, note, days, rev }] }
//   POST /jars/{kid}        { action, note?, count?, rev } -> the jar (409 with the current jar if rev is stale)
// Actions: "star" (give today's star now), "none" (no star today: blocks the auto star; `note` says
// why, for the calendar), "auto" (clear today's mark: the star comes on its own when the day ends),
// "remove" (take one out, e.g. spent at the Star Shop; counted on the day it happened),
// "edit" (set the jar to `count`: a correction, kept as the difference on the day it was made),
// "spend" (take `count` out for what `note` says, e.g. at the Star Shop; the note is required).
// `days` is every day since the jar started, oldest first: { day, got, note?, removed?, adjusted?, spent? },
// spent being [{ count, note }] for that day; where got
// is "star", "none" or (today, unmarked) "pending". It's what the calendar shows.
// Every member is an admin; there is no view-only access yet.
//
// Stars are derived, not written by a sweep: every day from the jar's start up to yesterday counts
// one star unless it was marked "none", and today counts only once "star" is given. So the limit of
// one a day holds by construction, and a missed cron can't cost anyone a star.
// The token is re-verified here (signature, issuer, client, expiry, group); API Gateway's
// authorizer is not trusted on its own.
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import { verifyAccessToken } from './verify-token.mjs';

const { TABLE, GROUP, ISSUER, CLIENT_ID, TZ_HOME = 'America/New_York' } = process.env;
const PK = 'TOOL';
export const KIDS = [{ kid: 'bastion', name: 'Bastion' }, { kid: 'tempi', name: 'Tempi' }];
const ACTIONS = ['star', 'none', 'auto', 'remove', 'edit', 'spend'];
const COUNT_MAX = 9999;
const NOTE_MAX = 300;
const db = DynamoDBDocumentClient.from(new DynamoDBClient({}));

const json = (statusCode, body) => ({
  statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

// The calendar day at home, as YYYY-MM-DD (en-CA formats that way).
export function localDay(date, timeZone = TZ_HOME) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}
function addDays(day, n) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// Stars earned so far: closed days not marked "none", plus today if given.
export function earned(jar, today) {
  let n = jar.days[today] === 'star' ? 1 : 0;
  for (let d = jar.start; d < today; d = addDays(d, 1)) if (jar.days[d] !== 'none') n++;
  return n;
}
const sum = (o = {}) => Object.values(o).reduce((a, b) => a + b, 0);
// Before the floor at zero: earned, less removed, plus edits (adjustOn is missing on early rows).
const spent = (jar) => Object.values(jar.spentOn || {}).reduce((a, list) => a + list.reduce((b, x) => b + x.count, 0), 0);
const raw = (jar, today) => earned(jar, today) - sum(jar.removedOn) + sum(jar.adjustOn) - spent(jar);
// In the jar now; never below zero (taking back today's star after one was removed can't go negative).
const inJar = (jar, today) => Math.max(0, raw(jar, today));

// Taking stars out can't take the jar below empty. If a change would (today's star given, taken out,
// then taken back) the part that took out nothing is cancelled: first from today's removals and
// spends, then as an edit. Otherwise that hidden debt would swallow the next star given (a jar at -1
// shows 0, and Star now only brings it to 0). Rows the first release left in debt heal on their next change.
function heal(jar, today) {
  let debt = -raw(jar, today);
  if (debt <= 0) return;
  const took = Math.min(debt, jar.removedOn[today] || 0);
  if (took) { jar.removedOn[today] -= took; if (!jar.removedOn[today]) delete jar.removedOn[today]; debt -= took; }
  const spends = jar.spentOn[today] || [];
  while (debt > 0 && spends.length) {
    const last = spends[spends.length - 1], back = Math.min(debt, last.count);
    last.count -= back; debt -= back;
    if (!last.count) spends.pop();
  }
  if (jar.spentOn[today] && !spends.length) delete jar.spentOn[today];
  if (debt > 0) jar.adjustOn[today] = (jar.adjustOn[today] || 0) + debt;
}

function view(jar, today) {
  const days = [];
  for (let day = jar.start; day <= today; day = addDays(day, 1)) {
    const got = day === today ? jar.days[day] || 'pending' : jar.days[day] === 'none' ? 'none' : 'star';
    const d = { day, got };
    if (got === 'none' && jar.notes[day]) d.note = jar.notes[day];
    if (jar.removedOn[day]) d.removed = jar.removedOn[day];
    if (jar.adjustOn?.[day]) d.adjusted = jar.adjustOn[day];
    if (jar.spentOn?.[day]) d.spent = jar.spentOn[day];
    days.push(d);
  }
  return {
    kid: jar.kid, name: jar.name, count: inJar(jar, today),
    today: jar.days[today] || null, note: jar.notes[today] || '', days, rev: jar.rev,
  };
}

const key = (kid) => ({ pk: PK, sk: `JAR#${kid}` });

// A jar starts the first day anyone opens the page, so nobody gets stars for days before it.
async function load(kid, today) {
  const r = await db.send(new GetCommand({ TableName: TABLE, Key: key(kid) }));
  if (r.Item) return r.Item;
  const { name } = KIDS.find((k) => k.kid === kid);
  const jar = { ...key(kid), kid, name, start: today, days: {}, notes: {}, removedOn: {}, adjustOn: {}, spentOn: {}, rev: 1, createdAt: new Date().toISOString() };
  try {
    await db.send(new PutCommand({ TableName: TABLE, Item: jar, ConditionExpression: 'attribute_not_exists(pk)' }));
    return jar;
  } catch (e) {
    if (e.name !== 'ConditionalCheckFailedException') throw e;
    return (await db.send(new GetCommand({ TableName: TABLE, Key: key(kid) }))).Item; // another device made it first
  }
}

export const handler = async (event) => {
  let claims;
  try {
    claims = await verifyAccessToken(event.headers, { issuer: ISSUER, clientId: CLIENT_ID, group: GROUP });
  } catch (e) {
    if (!e.status) throw e;
    console.warn('denied', e.message);
    return json(e.status, { error: e.status === 403 ? 'forbidden' : 'unauthorized' });
  }

  let body = {};
  if (event.body) {
    try {
      body = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString() : event.body);
    } catch {
      return json(400, { error: 'bad json' });
    }
  }
  const today = localDay(new Date());

  switch (event.routeKey) {
    case 'GET /jars': {
      const jars = [];
      for (const { kid } of KIDS) jars.push(view(await load(kid, today), today));
      return json(200, { today, jars });
    }
    case 'POST /jars/{kid}': {
      const kid = event.pathParameters?.kid;
      if (!KIDS.some((k) => k.kid === kid)) return json(404, { error: 'no such jar' });
      if (!ACTIONS.includes(body.action)) return json(400, { error: `action must be one of ${ACTIONS.join(', ')}` });
      if (!Number.isInteger(body.rev)) return json(400, { error: 'rev required' });
      const jar = await load(kid, today);
      if (jar.rev !== body.rev) return json(409, { error: 'changed elsewhere', jar: view(jar, today) });

      if (body.note !== undefined && typeof body.note !== 'string') return json(400, { error: 'note must be text' });
      const next = {
        ...jar, days: { ...jar.days }, notes: { ...jar.notes }, removedOn: { ...jar.removedOn }, adjustOn: { ...jar.adjustOn }, spentOn: { ...jar.spentOn },
        rev: jar.rev + 1, updatedAt: new Date().toISOString(), updatedBy: claims.username,
      };
      next.spentOn[today] = next.spentOn[today] && next.spentOn[today].map((x) => ({ ...x }));
      if (!next.spentOn[today]) delete next.spentOn[today];
      heal(next, today); // old debt first, so this change starts from a true count
      if (body.action === 'spend') {
        const have = inJar(jar, today), note = typeof body.note === 'string' ? body.note.trim().slice(0, NOTE_MAX) : '';
        if (!Number.isInteger(body.count) || body.count < 1) return json(400, { error: 'count must be a whole number, at least 1' });
        if (body.count > have) return json(400, { error: `only ${have} in the jar` });
        if (!note) return json(400, { error: 'say what the stars were spent on' });
        next.spentOn[today] = [...(next.spentOn[today] || []), { count: body.count, note }];
      } else if (body.action === 'edit') {
        if (!Number.isInteger(body.count) || body.count < 0 || body.count > COUNT_MAX) return json(400, { error: `count must be a whole number from 0 to ${COUNT_MAX}` });
        // Relative to the unfloored total, so the jar lands exactly on the count asked for.
        const delta = body.count - raw(next, today);
        if (!delta) return json(200, view(jar, today));
        const kept = (next.adjustOn[today] || 0) + delta;
        if (kept) next.adjustOn[today] = kept; else delete next.adjustOn[today];
      } else if (body.action === 'remove') {
        if (inJar(jar, today) <= 0) return json(400, { error: 'the jar is empty' });
        next.removedOn[today] = (next.removedOn[today] || 0) + 1;
      } else {
        // A note belongs to a held-back day only; giving the star or clearing the mark drops it.
        if (body.action === 'auto') delete next.days[today];
        else next.days[today] = body.action;
        const note = body.action === 'none' ? (body.note || '').trim().slice(0, NOTE_MAX) : '';
        if (note) next.notes[today] = note; else delete next.notes[today];
        heal(next, today); // taking back today's star can't leave the jar owing one
      }
      try {
        await db.send(new PutCommand({
          TableName: TABLE, Item: next,
          ConditionExpression: 'rev = :rev', ExpressionAttributeValues: { ':rev': jar.rev },
        }));
      } catch (e) {
        if (e.name !== 'ConditionalCheckFailedException') throw e;
        return json(409, { error: 'changed elsewhere', jar: view(await load(kid, today), today) });
      }
      return json(200, view(next, today));
    }
    default:
      return json(404, { error: 'no route' });
  }
};
