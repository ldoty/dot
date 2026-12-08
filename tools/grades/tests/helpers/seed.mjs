// What the daily check keeps (run.mjs) for one invented student, for the API and page tests
export const LUKE = 'luke-sub', AMBER = 'amber-sub';

export function seed(table) {
  table.put({ pk: 'PERSON', sk: LUKE, name: 'Luke' });
  table.put({ pk: 'PERSON', sk: AMBER, name: 'Amber' });
  table.put({ pk: 'STATUS', sk: 'LAST', at: '2026-12-07T21:00:00.000Z', ok: true, error: null });
  table.put({
    pk: 'LATEST', sk: '101', name: 'Robin', terms: ['Q1', 'Q2', 'E1', 'S1'], at: '2026-12-07T21:00:00.000Z',
    courses: [
      { id: '11', period: '1(A)', course: 'Math 7', teacher: 'Lee, Pat', room: '12', grades: { Q1: { pct: 95 }, Q2: { pct: 93 } }, absences: 3, tardies: 1 },
      { id: '12', period: '2(A)', course: 'English', teacher: 'Kim, Jo', room: '4', grades: { Q1: { pct: 68 } }, absences: 3, tardies: 0 },
    ],
  });
  const a = (id, name, due, flags = []) => ({ id, name, category: 'Quiz', due, possible: 10, score: flags.length ? null : 9, pct: flags.length ? null : 90, entered: null, flags, modified: null });
  table.put({ pk: 'ASSIGN#101', sk: '11#Q1', course: 'Math 7', term: 'Q1', assignments: [a('1', 'Unit 3 Test', '2026-10-01')] });
  table.put({ pk: 'ASSIGN#101', sk: '11#Q2', course: 'Math 7', term: 'Q2', assignments: [a('2', 'Quiz 4', '2026-12-01'), a('3', 'Worksheet', '2026-11-20', ['missing'])] });
  table.put({ pk: 'ASSIGN#101', sk: '11#S1', course: 'Math 7', term: 'S1', assignments: [a('1', 'Unit 3 Test', '2026-10-01'), a('2', 'Quiz 4', '2026-12-01'), a('3', 'Worksheet', '2026-11-20', ['missing'])] });
}
