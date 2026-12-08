// Grades API, for grades.dot-y.co. Routes (all require a family_grades access token):
//   GET    /grades                                  -> { lastCheck, students: [{ id, name, terms, at, courses, missing }] }
//          each course as the daily check kept it, plus counts for the class: notes, and missing work
//          by bucket { none, followUp, addressed }; missing: the student's missing work, for review
//   GET    /students/{student}/classes/{class}      -> { student, class, terms, assignments: { <term>: [...] }, notes, addressed }
//   POST   /students/{student}/notes                { classId, assignmentId?, text } -> note
//   PUT    /students/{student}/notes/{note}         { text } -> note        (its author only)
//   DELETE /students/{student}/notes/{note}                                 (its author only)
//   PUT    /students/{student}/assignments/{assignment}/addressed   { classId } -> { by, at }   (anyone)
//   DELETE /students/{student}/assignments/{assignment}/addressed                               (anyone)
//
// Missing work falls in one of three buckets, so it can be reviewed at a glance:
//   none       missing, and nobody has written a note on it yet
//   followUp   missing, with a note, not yet marked addressed
//   addressed  missing, and someone ticked "Addressed" (it's handled, not necessarily turned in)
//
// The grades themselves are read-only here: only the daily check (run.mjs) writes them, from
// PowerSchool. People write notes, on a class or on one of its assignments; everyone in the group
// sees every note, and only the person who wrote one can change or delete it.
//
// The token is re-verified here (signature, issuer, client, expiry, group); API Gateway's
// authorizer is not trusted on its own.
//
// Rows read: LATEST / <student>, ASSIGN#<student> / <ccid>#<term>, STATUS / LAST (run.mjs)
// Rows written: NOTE#<student> / <note id>   { id, classId, assignmentId, text, by, at, editedAt }
//   note ids sort by when they were written
//               ADDR#<student> / <assignment id>   { classId, assignmentId, by, at }  a missing assignment marked addressed
import { randomBytes } from 'node:crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { makePeople } from './people.mjs';
import { verifyAccessToken } from './verify-token.mjs';

const { TABLE, GROUP, ISSUER, CLIENT_ID, PEOPLE_TABLE } = process.env;
const db = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const people = makePeople({ db, table: PEOPLE_TABLE });
const NOTE_MAX = 2000;
const ID = { student: /^[A-Za-z0-9]{1,20}$/, class: /^\d{1,15}$/, note: /^[a-z0-9]{10,30}$/, assignment: /^\d{1,15}$/ };

/** A missing assignment's bucket (see above); null when it isn't missing */
export function bucket(a, noted, addressed) {
  if (!a.flags?.includes('missing')) return null;
  if (addressed) return 'addressed';
  return noted ? 'followUp' : 'none';
}

const json = (statusCode, body) => ({
  statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

const get = async (pk, sk) => (await db.send(new GetCommand({ TableName: TABLE, Key: { pk, sk } }))).Item;
async function query(pk, prefix) {
  const items = [];
  let ExclusiveStartKey;
  do {
    const r = await db.send(new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: prefix ? 'pk = :pk AND begins_with(sk, :p)' : 'pk = :pk',
      ExpressionAttributeValues: prefix ? { ':pk': pk, ':p': prefix } : { ':pk': pk },
      ExclusiveStartKey,
    }));
    items.push(...r.Items);
    ExclusiveStartKey = r.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return items;
}

/** A note as the page sees it: who wrote it by name, and whether it's the caller's to change */
const noteOut = (n, names, me) => ({
  id: n.id, classId: n.classId, assignmentId: n.assignmentId ?? null, text: n.text,
  by: names.get(n.by) ?? 'Someone in the family', mine: n.by === me, at: n.at, editedAt: n.editedAt ?? null,
});

/**
 * A class's missing assignments over all its terms, each once (a semester's list repeats its
 * quarters'), with the first term in the portal's order that lists it, for a link to it
 */
function missingIn(byTerm, terms) {
  const order = (t) => (terms.indexOf(t) < 0 ? 99 : terms.indexOf(t));
  const seen = new Map();
  for (const [term, list] of [...byTerm].sort((x, y) => order(x[0]) - order(y[0]))) {
    for (const a of list) if (a.flags?.includes('missing') && !seen.has(a.id)) seen.set(a.id, { a, term });
  }
  return [...seen.values()];
}

/** Time-ordered and unguessable: base36 milliseconds, then random */
const newNoteId = () => Date.now().toString(36).padStart(9, '0') + randomBytes(6).toString('hex');

function cleanText(t) {
  return typeof t === 'string' ? t.replace(/\r\n/g, '\n').trim().slice(0, NOTE_MAX) : '';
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
  const me = claims.username;

  let body = {};
  if (event.body) {
    try {
      body = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString() : event.body);
    } catch {
      return json(400, { error: 'bad json' });
    }
    if (!body || typeof body !== 'object') return json(400, { error: 'bad json' });
  }
  const p = event.pathParameters ?? {};
  for (const k of ['student', 'class', 'note', 'assignment']) {
    if (p[k] !== undefined && !ID[k].test(p[k])) return json(400, { error: `bad ${k}` });
  }

  switch (event.routeKey) {
    case 'GET /grades': {
      const [latest, status] = await Promise.all([query('LATEST'), get('STATUS', 'LAST')]);
      const students = [];
      for (const s of latest.sort((a, b) => a.name.localeCompare(b.name))) {
        const [assign, notes, addr] = await Promise.all([query(`ASSIGN#${s.sk}`), query(`NOTE#${s.sk}`), query(`ADDR#${s.sk}`)]);
        const byClass = new Map(); // ccid -> [[term, assignments]]
        for (const r of assign) {
          const ccid = r.sk.split('#')[0];
          byClass.set(ccid, [...(byClass.get(ccid) ?? []), [r.term, r.assignments ?? []]]);
        }
        const noted = new Set(notes.filter((n) => n.assignmentId).map((n) => n.assignmentId));
        const done = new Set(addr.map((r) => r.sk));
        const missing = [];
        const courses = (s.courses ?? []).map((c) => {
          const counts = { none: 0, followUp: 0, addressed: 0 };
          for (const { a, term } of missingIn(byClass.get(c.id) ?? [], s.terms ?? [])) {
            const b = bucket(a, noted.has(a.id), done.has(a.id));
            counts[b]++;
            missing.push({ classId: c.id, course: c.course, term, id: a.id, name: a.name, due: a.due, bucket: b });
          }
          return {
            id: c.id, period: c.period, course: c.course, teacher: c.teacher, room: c.room,
            grades: c.grades ?? {}, absences: c.absences ?? null, tardies: c.tardies ?? null,
            missing: counts, notes: notes.filter((n) => n.classId === c.id).length,
          };
        });
        missing.sort((a, b) => (a.due ?? '').localeCompare(b.due ?? '') || a.course.localeCompare(b.course));
        students.push({ id: s.sk, name: s.name, terms: s.terms ?? [], at: s.at, courses, missing });
      }
      return json(200, { lastCheck: status ? { at: status.at, ok: status.ok, error: status.error ?? null } : null, students });
    }

    case 'GET /students/{student}/classes/{class}': {
      const s = await get('LATEST', p.student);
      const c = s?.courses?.find((x) => x.id === p.class);
      if (!c) return json(404, { error: 'no such class' });
      const [assign, notes, names, addr] = await Promise.all([
        query(`ASSIGN#${p.student}`, `${p.class}#`), query(`NOTE#${p.student}`), people.names(), query(`ADDR#${p.student}`),
      ]);
      // Older checks kept some assignments on the class; the ASSIGN rows are the record now
      const course = Object.fromEntries(Object.entries(c).filter(([k]) => k !== 'assignments'));
      return json(200, {
        student: { id: s.sk, name: s.name }, class: course, terms: s.terms ?? [], at: s.at,
        assignments: Object.fromEntries(assign.map((r) => [r.term, r.assignments ?? []])),
        notes: notes.filter((n) => n.classId === p.class).map((n) => noteOut(n, names, me)),
        addressed: Object.fromEntries(addr.filter((r) => r.classId === p.class)
          .map((r) => [r.sk, { by: names.get(r.by) ?? 'Someone in the family', at: r.at }])),
      });
    }

    case 'POST /students/{student}/notes': {
      const s = await get('LATEST', p.student);
      const classId = typeof body.classId === 'string' ? body.classId : '';
      if (!s?.courses?.some((c) => c.id === classId)) return json(404, { error: 'no such class' });
      const assignmentId = body.assignmentId === undefined || body.assignmentId === null ? null : String(body.assignmentId);
      if (assignmentId !== null && !/^\d{1,15}$/.test(assignmentId)) return json(400, { error: 'bad assignment' });
      const text = cleanText(body.text);
      if (!text) return json(400, { error: 'write something first' });
      const note = { pk: `NOTE#${p.student}`, sk: newNoteId(), classId, assignmentId, text, by: me, at: new Date().toISOString() };
      note.id = note.sk;
      await db.send(new PutCommand({ TableName: TABLE, Item: note, ConditionExpression: 'attribute_not_exists(pk)' }));
      return json(200, noteOut(note, await people.names(), me));
    }

    case 'PUT /students/{student}/notes/{note}':
    case 'DELETE /students/{student}/notes/{note}': {
      const note = await get(`NOTE#${p.student}`, p.note);
      if (!note) return json(404, { error: 'no such note' });
      if (note.by !== me) return json(403, { error: 'only the person who wrote a note can change it' });
      if (event.routeKey.startsWith('DELETE')) {
        await db.send(new DeleteCommand({ TableName: TABLE, Key: { pk: note.pk, sk: note.sk } }));
        return json(200, { id: note.id });
      }
      const text = cleanText(body.text);
      if (!text) return json(400, { error: 'write something first' });
      const next = { ...note, text, editedAt: new Date().toISOString() };
      await db.send(new PutCommand({ TableName: TABLE, Item: next }));
      return json(200, noteOut(next, await people.names(), me));
    }

    case 'PUT /students/{student}/assignments/{assignment}/addressed': {
      const classId = typeof body.classId === 'string' ? body.classId : '';
      if (!ID.class.test(classId)) return json(400, { error: 'bad class' });
      // Only an assignment the check has seen in that class, so a mark can't point at nothing
      const rows = await query(`ASSIGN#${p.student}`, `${classId}#`);
      if (!rows.some((r) => (r.assignments ?? []).some((a) => a.id === p.assignment))) return json(404, { error: 'no such assignment' });
      const row = { pk: `ADDR#${p.student}`, sk: p.assignment, classId, assignmentId: p.assignment, by: me, at: new Date().toISOString() };
      await db.send(new PutCommand({ TableName: TABLE, Item: row }));
      return json(200, { by: (await people.names()).get(me) ?? 'Someone in the family', at: row.at });
    }

    case 'DELETE /students/{student}/assignments/{assignment}/addressed':
      await db.send(new DeleteCommand({ TableName: TABLE, Key: { pk: `ADDR#${p.student}`, sk: p.assignment } }));
      return json(200, { id: p.assignment });

    default:
      return json(404, { error: 'no route' });
  }
};
