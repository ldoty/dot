// The daily grades check. EventBridge runs it once a day (infra/run.tf; one at a time): sign in to
// PowerSchool (powerschool.mjs), keep the day's grades and every graded term's assignments, and text
// whoever RECIPIENTS names the grades that are new since the last check (scored, or rescored). A day
// with none says so in a line, and a failed check is texted too, so silence never passes for "nothing new".
// Everything else (each class's grades by term, missing work, attendance, notes) is on the page.
//
// Notes are people's own rows (NOTE#…, written by api.mjs from the page); this run never writes or
// deletes them (its role can only get, put and query, and it puts only its own rows).
//
// Texts go through the Dot-y number's registered campaign (no links, ever), only to a verified phone,
// counted toward the daily limit on what Dot-y sends unasked (platform/api/send-limit.mjs).
//
// Rows (pk / sk):
//   LATEST / <student id>             { name, terms, courses, at }  the last good check, as the page shows it
//     terms: the portal's columns in order ("Q1", "Q2", "E1", "S1", …)
//     courses: [{ id (ccid), period, course, teacher, room, grades: { <term>: { letter, pct } },
//                 absences, tardies, assignmentsError: { <term>: message } }]
//   GRADES#<student id> / <date>      the same, one per day (a rerun replaces that day's)
//   ASSIGN#<student id> / <ccid>#<term>  { course, term, assignments, at }  the term's assignments, latest only:
//     [{ id, name, category, due, possible, score, pct, entered, flags, modified }]
//   RUN / <at>                        { ok, error, students, text, sent, expires (90 days) }
//   STATUS / LAST                     { at, ok, error }  the last run, for the page
//   NOTE#<student id> / <note id>     people's notes (api.mjs)
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { LIMIT_REACHED, makeSendLimit } from './send-limit.mjs';

const db = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const NAME_MAX = 18;
const MAX_LISTED = 15; // grades named per student before "and N more"
const MAX_TEXT = 1500; // Twilio's limit is 1600

const dayIn = (t, timeZone) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(t);
const short = (s) => (s.length > NAME_MAX ? `${s.slice(0, NAME_MAX - 1)}…` : s);

/** "19.5/22 (88.6%)" ("19.5/22" brief), or what the teacher entered; null when there's no grade (or it's exempt) */
export function scoreOf(a, brief = false) {
  if (a.flags?.includes('exempt')) return null;
  if (a.entered) return a.entered;
  if (a.score === null || a.score === undefined) return null;
  const pts = a.possible !== null && a.possible !== undefined ? `${a.score}/${a.possible}` : `${a.score}`;
  return a.pct !== null && a.pct !== undefined && !brief ? `${pts} (${a.pct}%)` : pts;
}

/** A class's assignments over all its terms, each once (a semester's list repeats its quarters') */
function assignmentsOf(course) {
  const seen = new Map();
  for (const list of Object.values(course.assignments ?? {})) for (const a of list) if (!seen.has(a.id)) seen.set(a.id, a);
  return [...seen.values()];
}

/**
 * The grades new since the last check: [{ course, name, score, was }], scored or rescored. before:
 * Map ccid -> Map assignment id -> assignment, as last kept.
 */
export function newGrades(student, before) {
  const out = [];
  for (const c of student.courses) {
    const was = before.get(c.id) ?? new Map();
    for (const a of assignmentsOf(c)) {
      const now = scoreOf(a);
      if (!now) continue;
      const then = was.has(a.id) ? scoreOf(was.get(a.id)) : null;
      if (now !== then) out.push({ course: c.course, name: a.name, score: now, was: then && scoreOf(was.get(a.id), true) });
    }
  }
  return out;
}

/**
 * The day's text: only new grades. previous: Map student id -> (Map ccid -> Map assignment id ->
 * assignment), absent for a student never checked before (their first check lists nothing).
 */
export function message(students, previous, dateLabel) {
  const blocks = [], firsts = [], unread = [];
  for (const s of students) {
    for (const c of s.courses) if (c.assignmentsError) unread.push(`${short(c.course)} (${Object.keys(c.assignmentsError).join(', ')})`);
    if (!previous.has(s.id)) {
      firsts.push(`${s.name} (${s.courses.reduce((n, c) => n + assignmentsOf(c).filter((a) => scoreOf(a)).length, 0)} grades)`);
      continue;
    }
    const fresh = newGrades(s, previous.get(s.id));
    if (!fresh.length) continue;
    const lines = fresh.slice(0, MAX_LISTED).map((g) => `${short(g.course)}: ${g.name} ${g.score}${g.was ? ` (was ${g.was})` : ''}`);
    if (fresh.length > MAX_LISTED) lines.push(`and ${fresh.length - MAX_LISTED} more`);
    blocks.push(students.length > 1 ? [s.name, ...lines].join('\n') : lines.join('\n'));
  }
  const lines = [];
  if (blocks.length) lines.push(`Dot-y new grades, ${dateLabel}`, blocks.join('\n\n'));
  if (firsts.length) lines.push(`Dot-y grades: first check for ${firsts.join(', ')}. From now on, texts list only new grades.`);
  if (!blocks.length && !firsts.length) lines.push(`Dot-y grades, ${dateLabel}: no new grades today.`);
  if (unread.length) lines.push(`Couldn’t read assignments for ${unread.join(', ')}`);
  const out = lines.join('\n');
  return out.length > MAX_TEXT ? `${out.slice(0, MAX_TEXT - 1)}…` : out;
}

/** A failure the text can name (PowerSchool's sign-in, bot check or pages), or just that it was ours */
export const failureMessage = (dateLabel, e) => `Dot-y grades, ${dateLabel}: couldn’t check PowerSchool today (${
  e.kind ? e.message : 'something went wrong on our side; the details are in the run log'}).`;

/**
 * deps: table, now(), timeZone, scrape() -> [{ id, name, terms, courses }], recipients (subs),
 *       contact(sub) -> { phone } (verified only), sendText(phone, body), limit(sub) -> { ok }
 */
export function createRun(deps) {
  const { table, timeZone } = deps;
  const get = async (pk, sk) => (await db.send(new GetCommand({ TableName: table, Key: { pk, sk } }))).Item;
  const put = (Item) => db.send(new PutCommand({ TableName: table, Item }));
  async function query(pk) {
    const items = [];
    let ExclusiveStartKey;
    do {
      const r = await db.send(new QueryCommand({ TableName: table, KeyConditionExpression: 'pk = :pk', ExpressionAttributeValues: { ':pk': pk }, ExclusiveStartKey }));
      items.push(...r.Items);
      ExclusiveStartKey = r.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return items;
  }

  /**
   * What was last kept for a student: Map ccid -> Map assignment id -> assignment; null if never
   * checked. Checks from before assignments had their own rows count as none: they kept only one
   * term, so comparing would call every other term's grades new.
   */
  async function kept(id) {
    const rows = await query(`ASSIGN#${id}`);
    if (!rows.length) return null;
    const out = new Map();
    for (const r of rows) {
      const ccid = r.sk.split('#')[0];
      const m = out.get(ccid) ?? new Map();
      for (const a of r.assignments ?? []) if (!m.has(a.id)) m.set(a.id, a);
      out.set(ccid, m);
    }
    return out;
  }

  return async () => {
    const t = deps.now();
    const at = t.toISOString();
    const day = dayIn(t, timeZone);
    const dateLabel = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', month: 'short', day: 'numeric' }).format(t);
    let students = null, error = null, text;
    try {
      students = await deps.scrape();
      const previous = new Map();
      for (const s of students) {
        const k = await kept(s.id);
        if (k) previous.set(s.id, k);
      }
      text = message(students, previous, dateLabel);
      for (const s of students) {
        for (const c of s.courses) {
          for (const [term, assignments] of Object.entries(c.assignments ?? {})) {
            await put({ pk: `ASSIGN#${s.id}`, sk: `${c.id}#${term}`, course: c.course, term, assignments, at });
          }
        }
        const courses = s.courses.map(({ assignments, ...c }) => c); // assignments live in their own rows
        const row = { name: s.name, terms: s.terms ?? [], courses, at };
        await put({ pk: `GRADES#${s.id}`, sk: day, ...row });
        await put({ pk: 'LATEST', sk: s.id, ...row });
      }
    } catch (e) {
      error = e.message.slice(0, 300);
      text = failureMessage(dateLabel, e);
      console.warn('grades check failed', JSON.stringify({ kind: e.kind, error }));
    }

    const sent = [];
    for (const sub of deps.recipients) {
      let sendError = null;
      try {
        const { phone } = await deps.contact(sub);
        if (!phone) throw new Error('no verified phone');
        if (!(await deps.limit(sub)).ok) throw new Error(LIMIT_REACHED);
        await deps.sendText(phone, text);
      } catch (e) {
        sendError = e.message.slice(0, 200);
        console.warn('grades text not sent', JSON.stringify({ sub, error: sendError }));
      }
      sent.push({ to: sub, error: sendError });
    }

    const run = {
      pk: 'RUN', sk: at, ok: !error, error, text, sent,
      students: students?.map((s) => ({ id: s.id, name: s.name, courses: s.courses.length })) ?? null,
      expires: Math.floor(t.getTime() / 1000) + 90 * 86_400,
    };
    await put(run);
    // For the page: when grades were last checked, and whether it worked
    await put({ pk: 'STATUS', sk: 'LAST', at, ok: run.ok, error: run.ok ? null : text });
    console.log('grades', JSON.stringify({ ok: run.ok, students: run.students, sent }));
    return run;
  };
}

// ---- Lambda wiring ----

async function contact(sub) {
  const { CognitoIdentityProviderClient, AdminGetUserCommand } = await import('@aws-sdk/client-cognito-identity-provider');
  const u = await new CognitoIdentityProviderClient({}).send(new AdminGetUserCommand({ UserPoolId: process.env.USER_POOL_ID, Username: sub }));
  const a = (n) => u.UserAttributes?.find((x) => x.Name === n)?.Value;
  return { phone: a('phone_number_verified') === 'true' ? a('phone_number') : null };
}

async function secret(name) {
  const { SSMClient, GetParameterCommand } = await import('@aws-sdk/client-ssm');
  return (await new SSMClient({}).send(new GetParameterCommand({ Name: name, WithDecryption: true }))).Parameter.Value;
}

let twilio;
async function sendTextLive(phone, body) {
  const { twilioConfig, sendText } = await import('./twilio.mjs');
  twilio ??= twilioConfig(() => secret(process.env.TWILIO_PARAM));
  return sendText(await twilio(), phone, body);
}

/** The parent login, a SecureString set by hand: { "account": "…", "password": "…" } */
async function scrapeLive() {
  const { scrape } = await import('./powerschool.mjs');
  const { account, password } = JSON.parse(await secret(process.env.LOGIN_PARAM));
  if (!account || !password) throw new Error('the PowerSchool login setting needs account and password');
  return scrape({ base: process.env.BASE_URL, account, password });
}

export const handler = createRun({
  table: process.env.TABLE, now: () => new Date(), timeZone: process.env.TIME_ZONE || 'America/New_York',
  scrape: scrapeLive, recipients: (process.env.RECIPIENTS || '').split(',').filter(Boolean),
  contact, sendText: sendTextLive,
  limit: makeSendLimit({ db, table: process.env.SENDS_TABLE, timeZone: process.env.TIME_ZONE }),
});
