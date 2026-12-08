# Grades

grades.dot-y.co, for members of `family_grades` (Luke, Amber, Amanda): the kids' PowerSchool grades
(cie.powerschool.com), laid out like PowerSchool, with the family's notes. Grades come in once a day
from a check that also texts Luke and Amanda the grades that are new.

- **The page** (`web/index.html`, `api/api.mjs`): PowerSchool's grades table (a row per class: Exp,
  course and teacher, a column per term as the portal heads them, absences, tardies), with how many
  assignments are missing and how many notes each class has. A class (or one of its grades) opens
  that term's assignments: due date, category, score, Missing / Late / Exempt…, newest first, with
  tabs for its other terms. Notes go on the class or on any assignment; everyone in the group sees
  them all, and only the person who wrote a note can change or delete it.
- **Missing work, for quick review**: every missing assignment is in one of three buckets, shown as
  badges on its class in the table and as the colour of its row in the class: **no note** (red:
  nobody has looked at it), **follow up** (yellow: it has a note), **addressed** (blue: someone ticked
  “Addressed” under its notes; handled, which isn't the same as good, so not green). Anyone in the
  group can tick or untick it. `bucket()` in `api/api.mjs` decides; the page mirrors it.
- **The daily check** (`api/run.mjs`, `infra/run.tf`): at 21:00 UTC (4 pm Eastern in winter, 5 in
  summer) it signs in with the parent login (`api/powerschool.mjs`: plain fetch with a cookie jar;
  the portal posts the password as typed), reads every student on the account and every term a class
  has a grade in, keeps it all, and texts the grades new since the last check (scored, or rescored:
  `Unit 4 Quiz 21/22 (95.5%) (was 19.5/22)`). A quiet day is one line, “no new grades today”. A
  student's first check (or the first after assignments got their own rows) lists none and says so.
  A failed check (refused sign-in, the site's Imperva bot check, a page it can't read) is texted
  too, with a short reason; anything on our side says only that, and the detail is in the `RUN` row
  and the logs. The page shows the last check's time, and says when it failed.

Assignments come the way the portal's own scores page gets them: that page names the class's
section and the student (`studentFRN` is `001` + the student's dcid), and the browser posts them to
`/ws/xte/assignment/lookup`, which refuses calls without `X-Requested-With` and a `Referer`. One
term's assignments failing doesn't fail the check: that class keeps its grade, and the text says
which class and term couldn't be read.

## Setup

The parent login is a SecureString set by hand, never in OpenTofu state:

```sh
aws ssm put-parameter --profile ldoty --type SecureString --name /family/grades/powerschool \
  --value '{"account":"…","password":"…"}'
node tools/grades/scripts/dry-run.mjs     # signs in from this Mac, prints what it read; saves and texts nothing
cd tools/grades/infra && tofu init && tofu plan && tofu apply
cd ../../../platform/core && tofu apply   # the home page tile
aws lambda invoke --profile ldoty --function-name family-grades-run /dev/stdout   # a check now (texts)
```

Who gets the text is `var.recipients` in `infra/run.tf` (Cognito subs; Luke and Amanda), at their
verified phone. It counts toward the daily limit on what Dot-y sends unasked.

## Rows

| pk | sk | What |
|---|---|---|
| `LATEST` | `<student id>` | The last good check, as the page shows it: `{ name, terms, courses, at }` |
| `GRADES#<student id>` | `<YYYY-MM-DD>` | That day's, the same shape (a rerun replaces the day's) |
| `ASSIGN#<student id>` | `<ccid>#<term>` | A class's assignments for a term, latest only: `{ course, term, assignments, at }` |
| `STATUS` | `LAST` | The last check: `{ at, ok, error }` (the error is the text's plain reason) |
| `RUN` | `<at>` | Each check: `ok`, `error`, the `text`, who it was `sent` to; expires after 90 days |
| `NOTE#<student id>` | `<note id>` | `{ id, classId, assignmentId, text, by (sub), at, editedAt }`; ids sort by time |
| `ADDR#<student id>` | `<assignment id>` | A missing assignment marked addressed: `{ classId, assignmentId, by, at }` |

`terms` is the portal's columns in order (`Q1 Q2 E1 S1 Q3 Q4 E2 C1 S2 F1`). `courses` is `[{ id (ccid),
period, course, teacher, room, grades: { <term>: { letter, pct } }, absences, tardies, assignmentsError:
{ <term>: message } }]`. An assignment is `{ id, name, category, due, possible, score, pct, entered (a
score code), flags (late, missing, exempt, absent, incomplete, collected), modified }`.

The check's role can get, put and query the table and never deletes; the API's role writes only
notes and addressed marks. Names on notes come from `platform/family` (`PERSON` rows), read when the page asks.

## If it breaks

- **Bot check from AWS**: Imperva could start challenging Lambda's addresses (it lets them through
  today). The text says so; the fallback is running the check from the home server.
- **Layout**: the parser reads PowerSchool's standard guardian page (`tr#ccid_…` under a header of
  terms, `scores.html?…fg=<term>`). If the school's page changes, `dry-run.mjs --html` with
  `OUT=<a scratch folder>` saves the pages (the kids' records: keep them out of the repo) to fix the
  parser against; `tests/helpers/portal.mjs` mirrors the real layout.
