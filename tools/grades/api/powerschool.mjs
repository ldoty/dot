// Signs in to a PowerSchool parent portal and reads each student's grades from the guardian home
// page. No browser: the sign-in form posts the password as typed (the portal's signin-script.js only
// copies it into ldappassword), so fetch with a cookie jar is enough. The site sits behind Imperva
// (Incapsula): its cookies are kept like any other, and a challenge page is reported as such rather
// than read as "no grades".
//
// Parsing is plain regex over the portal's standard grades table (one <tr id="ccid_…"> per class,
// grade cells linking to scores.html?…&fg=<term>), since this Lambda is zipped from source with no
// HTML parser. Assignments come the way the portal's own scores page gets them: that page names the
// class's section and the student, and its script posts them to /ws/xte/assignment/lookup. Everything read is the school's text: it is stored and texted, never acted on.

const MAX_REDIRECTS = 5;

const fail = (kind, message) => Object.assign(new Error(message), { kind });

const decode = (s) => s
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&#39;|&#x27;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&amp;/g, '&');

/** The visible text of an HTML fragment, with <br> as a line break */
const text = (html) => decode(html.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, ''))
  .split('\n').map((l) => l.replace(/[ \t ]+/g, ' ').trim()).filter(Boolean).join('\n');

const attr = (tag, name) => decode(new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, 'i').exec(tag)?.[1] ?? '');

/** The sign-in form's fields (hidden ones included) and where it posts */
export function loginForm(html) {
  const form = /<form\b[^>]*id="LoginForm"[^>]*>([\s\S]*?)<\/form>/i.exec(html);
  if (!form) return null;
  const fields = {};
  for (const [tag] of form[1].matchAll(/<input\b[^>]*>/gi)) {
    const name = attr(tag, 'name');
    if (name) fields[name] = attr(tag, 'value');
  }
  return { action: attr(form[0], 'action') || '/guardian/home.html', fields };
}

/** What a page is: 'login' (signed out or refused), 'blocked' (bot check), 'grades' or 'other' */
export function pageKind(html) {
  if (/id="LoginForm"/i.test(html)) return 'login';
  if (/<tr[^>]*id="ccid_\d+"/i.test(html)) return 'grades';
  if (/_Incapsula_Resource|Request unsuccessful|Incapsula incident/i.test(html)) return 'blocked';
  return 'other';
}

/** The message a refused sign-in shows, if any */
export const loginError = (html) => text(/<div[^>]*class="[^"]*feedback-alert[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(html)?.[1] ?? '') || null;

/** The students a guardian account can switch between: [{ id, name }] (empty for a one-student account) */
export function parseStudents(html) {
  const out = [];
  for (const [, id, name] of html.matchAll(/<a[^>]*href="javascript:switchStudent\((\d+)\);?"[^>]*>([\s\S]*?)<\/a>/gi)) {
    if (!out.some((s) => s.id === id)) out.push({ id, name: text(name) });
  }
  return out;
}

/** The student whose page this is: the selected tab, else null */
export function selectedStudent(html) {
  const li = /<li[^>]*class="[^"]*selected[^"]*"[^>]*>\s*<a[^>]*switchStudent\((\d+)\)[^>]*>([\s\S]*?)<\/a>/i.exec(html);
  return li ? { id: li[1], name: text(li[2]) } : null;
}

/**
 * The table's term columns as the portal heads them, in order ("Q1", "Q2", "E1", "S1", …): the header
 * cells between Course and Absences. Empty if the header isn't the usual one.
 */
export function parseTerms(html) {
  const head = /<tr[^>]*>((?:(?!<\/tr>)[\s\S])*?>\s*Course\s*<\/th>[\s\S]*?)<\/tr>/i.exec(html);
  if (!head) return [];
  const names = [...head[1].matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/gi)].map(([, b]) => text(b));
  const from = names.indexOf('Course'), to = names.findIndex((n, i) => i > from && /^Absences$/i.test(n));
  return from < 0 ? [] : names.slice(from + 1, to < 0 ? undefined : to).filter((n) => /^[A-Z]{1,2}\d{1,2}$/.test(n));
}

/** "A<br>93" -> { letter: 'A', pct: 93 }; null when there's no grade ("[ i ]", "--", "Not available") */
function gradeOf(html) {
  const g = {};
  for (const part of text(html).split('\n')) {
    if (/^\d+(\.\d+)?%?$/.test(part)) g.pct = Number(part.replace('%', ''));
    else if (/^[A-Z][+-]?$|^[A-Z]{1,3}$/.test(part)) g.letter = part;
  }
  return g.letter || g.pct !== undefined ? g : null;
}

/**
 * The grades table: [{ id, period, course, teacher, room, grades: { <term>: { letter, pct } },
 * absences, tardies }]. Terms with no grade yet are left out of grades. With the header's terms, each
 * grade is read from its column (and absences and tardies after them); without, from the term each
 * grade links to.
 */
export function parseGrades(html, terms = parseTerms(html)) {
  const courses = [];
  for (const [, id, row] of html.matchAll(/<tr[^>]*id="ccid_(\d+)"[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...row.matchAll(/<td\b([^>]*)>([\s\S]*?)<\/td>/gi)];
    const at = cells.findIndex(([, a, body]) => /align="left"|text-align-start/i.test(a) || /mailto:/i.test(body));
    if (at < 0) continue;
    const courseCell = cells[at];
    const lines = text(courseCell[2]).split('\n');
    const course = lines[0].replace(/\s*Email\b.*$/, '').trim();
    const teacher = /<a[^>]*href="mailto:[^"]*"[^>]*>([\s\S]*?)<\/a>/i.exec(courseCell[2]);
    const grades = {};
    let absences = null, tardies = null;
    if (terms.length) {
      terms.forEach((term, i) => {
        const g = cells[at + 1 + i] && gradeOf(cells[at + 1 + i][2]);
        if (g) grades[term] = g;
      });
      const count = (c) => (c && /^\d+$/.test(text(c[2])) ? Number(text(c[2])) : null);
      absences = count(cells[at + 1 + terms.length]);
      tardies = count(cells[at + 2 + terms.length]);
    } else {
      for (const [, query, body] of row.matchAll(/<a[^>]*href="scores\.html\?([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi)) {
        const term = new URLSearchParams(decode(query)).get('fg');
        const g = term && gradeOf(body);
        if (g) grades[term] = g;
      }
    }
    courses.push({
      id,
      period: text(cells[0]?.[2] ?? ''),
      course,
      teacher: teacher ? text(teacher[1]).replace(/^Email\s+/i, '') : null,
      room: /Rm:\s*([^\n<]+)/.exec(text(courseCell[2]))?.[1].trim() ?? null,
      grades, absences, tardies,
    });
  }
  return courses;
}

/** Each class's scores page per term: { <ccid>: { <term>: 'scores.html?…' } } */
export function scoresLinks(html) {
  const out = {};
  for (const [, id, row] of html.matchAll(/<tr[^>]*id="ccid_(\d+)"[^>]*>([\s\S]*?)<\/tr>/gi)) {
    for (const [, query] of row.matchAll(/<a[^>]*href="scores\.html\?([^"]*)"/gi)) {
      const q = decode(query);
      const term = new URLSearchParams(q).get('fg');
      if (term) (out[id] ??= {})[term] = `scores.html?${q}`;
    }
  }
  return out;
}

/** What the scores page needs to ask for its assignments: { sectionId, studentDcid } */
export function scoresPage(html) {
  const sectionId = Number(/data-sectionid="(\d+)"/.exec(html)?.[1]);
  // The page's own script reads the student this way: the FRN is "001" + the student's dcid
  const studentDcid = Number(/studentFRN\s*=\s*'001(\d+)'/.exec(html)?.[1]);
  return sectionId && studentDcid ? { sectionId, studentDcid } : null;
}

const FLAGS = ['late', 'missing', 'exempt', 'absent', 'incomplete', 'collected'];

/**
 * One class's assignments from /ws/xte/assignment/lookup: [{ id, name, category, due, possible,
 * score, pct, entered, flags, modified }], by due date. score/pct are null until it's scored; entered
 * is what the teacher typed when it isn't a number (a score code).
 */
export function parseAssignments(list) {
  if (!Array.isArray(list)) throw new Error('assignments weren’t a list');
  return list.map((a) => {
    const sec = a._assignmentsections?.[0] ?? {};
    const sc = sec._assignmentscores?.[0] ?? {};
    const cat = (sec._assignmentcategoryassociations ?? []).find((c) => c.isprimary) ?? sec._assignmentcategoryassociations?.[0];
    const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
    return {
      id: String(a.assignmentid ?? a._id),
      name: String(sec.name ?? '').trim(),
      category: cat?._teachercategory?.name ?? null,
      due: sec.duedate ?? null,
      possible: num(sec.totalpointvalue),
      score: num(sc.scorepoints),
      pct: num(sc.scorepercent) === null ? null : Math.round(sc.scorepercent * 10) / 10,
      entered: sc.actualscorekind === 'SCORE_CODE' ? sc.actualscoreentered ?? null : null,
      flags: FLAGS.filter((f) => sc[`is${f}`] === true),
      modified: sc.whenmodified ?? null,
    };
  }).sort((x, y) => (x.due ?? '').localeCompare(y.due ?? '') || x.name.localeCompare(y.name));
}

/** A fetch that keeps cookies and follows redirects itself (so cookies set on a redirect aren't lost) */
export function session(base, fetchFn = fetch) {
  const jar = new Map();
  return async function get(path, { method = 'GET', form, json, referer } = {}) {
    let url = new URL(path, base);
    let body = form ? new URLSearchParams(form).toString() : json ? JSON.stringify(json) : undefined;
    const type = form ? 'application/x-www-form-urlencoded' : json ? 'application/json' : null;
    for (let i = 0; i <= MAX_REDIRECTS; i++) {
      if (url.origin !== new URL(base).origin) throw fail('site', `PowerSchool sent us off-site (${url.host})`);
      const r = await fetchFn(url, {
        method, body, redirect: 'manual',
        headers: {
          'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
          accept: json ? 'application/json, text/plain, */*' : 'text/html,application/xhtml+xml',
          ...(body ? { 'content-type': type } : {}),
          // The portal's JSON API refuses calls that don't look like they came from its own page
          ...(json ? { 'x-requested-with': 'XMLHttpRequest' } : {}),
          ...(referer ? { referer: new URL(referer, base).href } : {}),
          ...(jar.size ? { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } : {}),
        },
      });
      for (const c of r.headers.getSetCookie?.() ?? []) {
        const [pair] = c.split(';');
        const eq = pair.indexOf('=');
        if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
      }
      const to = r.status >= 300 && r.status < 400 && r.headers.get('location');
      if (!to) {
        if (!r.ok) {
          const why = json ? text((await r.text().catch(() => '')).replace(/<(style|script)[\s\S]*?<\/\1>/gi, '')).replace(/\s+/g, ' ').slice(0, 120) : '';
          throw fail('site', `PowerSchool ${r.status} on ${url.pathname}${why ? `: ${why}` : ''}`);
        }
        return json ? r.json() : r.text();
      }
      if (json) throw fail('site', `PowerSchool redirected ${url.pathname} (signed out?)`);
      url = new URL(to, url);
      method = 'GET';
      body = undefined;
    }
    throw fail('site', 'PowerSchool redirected too many times');
  };
}

/**
 * A grades page: { terms, courses }, each class with the assignments of every term it has a grade
 * in ({ <term>: [...] }). A term whose assignments can't be read keeps its grade and says why
 * (assignmentsError: { <term>: message }), so one bad page doesn't lose the day's check.
 */
async function readPage(get, page) {
  const terms = parseTerms(page);
  const links = scoresLinks(page);
  const courses = parseGrades(page, terms);
  for (const c of courses) {
    for (const term of Object.keys(c.grades)) {
      const href = links[c.id]?.[term];
      if (!href) continue;
      try {
        const scores = await get(`/guardian/${href}`);
        const ids = scoresPage(scores);
        if (!ids) throw new Error('no class or student on its scores page');
        const list = await get('/ws/xte/assignment/lookup', {
          method: 'POST', referer: `/guardian/${href}`,
          json: { section_ids: [ids.sectionId], student_ids: [ids.studentDcid], store_codes: [term] },
        });
        (c.assignments ??= {})[term] = parseAssignments(list);
      } catch (e) {
        (c.assignmentsError ??= {})[term] = e.message.slice(0, 200);
      }
    }
  }
  return { terms, courses };
}

/**
 * Signs in and reads every student: -> [{ id, name, terms, courses }] (readPage). Throws with kind 'login' (refused),
 * 'blocked' (bot check) or 'layout' (signed in, but no grades table where one should be).
 */
export async function scrape({ base, account, password, fetchFn = fetch }) {
  const get = session(base, fetchFn);
  const start = await get('/public/');
  if (pageKind(start) === 'blocked') throw fail('blocked', 'the site’s bot check stopped us at the sign-in page');
  const form = loginForm(start);
  if (!form) throw fail('layout', 'no sign-in form on the sign-in page');
  const home = await get(form.action, {
    method: 'POST',
    form: { ...form.fields, account, pw: password, ldappassword: password },
  });
  const kind = pageKind(home);
  if (kind === 'login') throw fail('login', `sign-in refused${loginError(home) ? `: ${loginError(home)}` : ''}`);
  if (kind === 'blocked') throw fail('blocked', 'the site’s bot check stopped the sign-in');
  if (kind !== 'grades') throw fail('layout', 'signed in, but found no grades table');

  try {
    const listed = parseStudents(home);
    if (!listed.length) return [{ id: 'only', name: selectedStudent(home)?.name || 'Student', ...await readPage(get, home) }];
    const out = [];
    const first = selectedStudent(home);
    for (const s of listed) {
      const page = first?.id === s.id ? home : await get(`/guardian/home.html?selectedStudent=${s.id}`);
      if (pageKind(page) !== 'grades') throw fail('layout', `no grades table for ${s.name}`);
      // Never file one child's grades under another's name: the page must say whose it is
      if (selectedStudent(page)?.id !== s.id) throw fail('layout', `couldn’t switch to ${s.name}`);
      out.push({ ...s, ...await readPage(get, page) });
    }
    return out;
  } finally {
    await get('/guardian/home.html?ac=logoff').catch(() => {}); // sign out; nothing to do if it fails
  }
}
