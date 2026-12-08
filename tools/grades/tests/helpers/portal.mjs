// An invented PowerSchool parent portal, laid out like the real one (cie.powerschool.com): the
// sign-in form, a grades table headed Exp / attendance days / Course / terms / Absences / Tardies with
// "Not available" cells for terms not in session, a scores page per class and term, and the JSON
// assignment lookup, which (like the real one) refuses calls without the page's headers.
// The people and classes are made up.

export const LOGIN = `<html><body>
<form action="/guardian/home.html" method="post" name="LoginForm" target="_top" id="LoginForm" autocomplete="off">
  <input type="hidden" name="serviceName" value="PS Parent Portal"/>
  <input type="hidden" name="credentialType" value="User Id and Password Credential"/>
  <input type="text" id="fieldAccount" name="account" value="" />
  <input type="password" id="fieldPassword" name="pw" value="" />
</form></body></html>`;
const REFUSED = LOGIN.replace('<form', '<div class="feedback-alert">Invalid Username or Password!</div><form');

const TERMS = ['Q1', 'Q2', 'E1', 'S1'];
const tabs = (selected) => `<ul id="students-list">
  <li${selected === '101' ? ' class="selected"' : ''}><a href="javascript:switchStudent(101);">Robin</a></li>
  <li${selected === '202' ? ' class="selected"' : ''}><a href="javascript:switchStudent(202);">Sam</a></li>
</ul>`;
const gradeCell = (id, term, body) => (body
  ? `<td><a href="scores.html?frn=004${id}&amp;begdate=08/01/2026&amp;fg=${term}&amp;schoolid=7">${body}</a></td>`
  : '<td class="notInSession">&nbsp;<span class="screen_readers_only">Not available</span></td>');
const row = (id, period, course, grades) => `<tr class="center" id="ccid_${id}">
  <td>${period}</td>${'<td><span>&nbsp;</span></td>'.repeat(5)}
  <td class="table-element-text-align-start">${course}&nbsp;<br><a href="mailto:t@school.example">Email Lee, Pat</a> - Rm: 12</td>
  ${TERMS.map((t) => gradeCell(id, t, grades[t])).join('')}
  <td><a href="attendance.html?ccid=${id}">3</a></td><td>1</td></tr>`;
const HOME = (who, rows) => `<html><body>${tabs(who)}<table class="linkDescList grid">
<tr class="center th2"><th rowspan="2">Exp</th><th colspan="5">Last Week</th><th rowspan="2">Course</th>
${TERMS.map((t) => `<th rowspan="2">${t}</th>`).join('')}<th rowspan="2">Absences</th><th rowspan="2">Tardies</th></tr>
<tr class="center th2"><th>M</th><th>T</th><th>W</th><th>H</th><th>F</th></tr>${rows}</table></body></html>`;

export const ROBIN = (pct = 93, semester = false) => HOME('101',
  row(11, '1(A)', 'Math 7', { Q1: 'A<br>95', Q2: `A<br>${pct}`, ...(semester ? { S1: 'A<br>94' } : {}) })
  + row(12, '2(A)', 'English &amp; Writing', { Q1: 'B+<br>88', Q2: '[ i ]' }));
export const SAM = HOME('202', row(21, '1(A)', 'Science', { Q1: 'A-<br>91' }));

// A class's scores page names its section ("5" + ccid here) and the student ("001" + dcid)
const DCID = { 101: 9101, 202: 9202 };
const SCORES = (ccid, who) => `<html><body><div data-sectionid="5${ccid}" data-ng-init="studentFRN = '001${DCID[who]}';
  beginningDate = '10/16/2026';"></div></body></html>`;

const scored = (points, possible) => [{ scorepoints: points, scorepercent: (points / possible) * 100, actualscorekind: 'REAL_SCORE', islate: false, ismissing: false, isexempt: false, whenmodified: '2026-12-02' }];
export const assignment = (id, name, due, possible, scores, category = 'Quiz') => ({
  assignmentid: id, _id: id,
  _assignmentsections: [{ name, duedate: due, totalpointvalue: possible, _assignmentscores: scores, _assignmentcategoryassociations: [{ isprimary: true, _teachercategory: { name: category } }] }],
});

/** The lookup's answers by "<section>|<student dcid>|<term>"; quiz and project are Robin's Math scores */
export const ASSIGNMENTS = ({ quiz = 19.5, project = null }) => {
  const q1 = [assignment(5, 'Unit 3 Test', '2026-10-01', 100, scored(91, 100), 'Test')];
  const q2 = [
    assignment(1, 'Unit 4 Quiz', '2026-12-01', 22, scored(quiz, 22)),
    assignment(2, 'Worksheet 3', '2026-11-20', 10, [{ ismissing: true, isexempt: false }], 'Classwork'),
    assignment(3, 'Project', '2026-12-10', 50, project === null ? [] : scored(project, 50), 'Project'),
  ];
  return {
    '511|9101|Q1': q1,
    '511|9101|Q2': q2,
    '511|9101|S1': [...q1, ...q2], // a semester lists its quarters' assignments again
    '512|9101|Q1': [],
    '521|9202|Q1': [assignment(7, 'Lab 1', '2026-11-30', 20, scored(18, 20), 'Lab')],
  };
};

/**
 * A fetch for the invented portal. Options: password, blocked (bot check), switches (false: the
 * student switch is ignored), robinPct, semester (Math has an S1 grade), broken ("<section>|<dcid>|<term>"
 * answers 500), quiz, project.
 */
export function portal({ password = 'secret', blocked = false, switches = true, robinPct = 93, semester = false, broken = null, ...work } = {}) {
  const calls = [];
  let current = '101';
  const html = (body, headers = {}) => new Response(body, { status: 200, headers: { 'content-type': 'text/html', ...headers } });
  const fetchFn = async (url, init) => {
    const u = new URL(url);
    calls.push({ method: init.method, path: u.pathname + u.search, cookie: init.headers.cookie, body: init.body, headers: init.headers });
    if (blocked) return html('<script src="/_Incapsula_Resource?x=1"></script>Request unsuccessful.');
    if (u.pathname === '/public/') return html(LOGIN, { 'set-cookie': 'incap_ses=abc; path=/' });
    if (init.method === 'POST' && u.pathname === '/guardian/home.html') {
      const f = new URLSearchParams(init.body);
      if (f.get('pw') !== password) return html(REFUSED);
      return new Response(null, { status: 302, headers: { location: '/guardian/home.html', 'set-cookie': 'JSESSIONID=s1; path=/; HttpOnly' } });
    }
    if (!/JSESSIONID=s1/.test(init.headers.cookie || '')) return html(LOGIN);
    if (u.pathname === '/ws/xte/assignment/lookup') {
      if (init.headers['x-requested-with'] !== 'XMLHttpRequest' || !init.headers.referer) return new Response('<html><title>HTTP Status 400 – Bad Request</title></html>', { status: 400 });
      const q = JSON.parse(init.body);
      const key = `${q.section_ids[0]}|${q.student_ids[0]}|${q.store_codes[0]}`;
      if (key === broken) return new Response('<html><style>x{}</style><h1>Server error</h1></html>', { status: 500 });
      return Response.json(ASSIGNMENTS(work)[key] ?? []);
    }
    if (u.pathname === '/guardian/scores.html') return html(SCORES(u.searchParams.get('frn').slice(3), current));
    if (u.searchParams.get('ac') === 'logoff') return html(LOGIN);
    const who = u.searchParams.get('selectedStudent');
    if (who === '202' && switches) { current = '202'; return html(SAM); }
    current = '101';
    return html(ROBIN(robinPct, semester));
  };
  return { fetchFn, calls };
}
