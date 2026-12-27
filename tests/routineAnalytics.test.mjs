import test from 'node:test';
import assert from 'node:assert/strict';
import { getWeekStart, summarizeRoutineWeek } from '../routineAnalytics.mjs';

test('week starts on Monday', () => {
  assert.equal(getWeekStart('2026-12-27'), '2026-12-21');
  assert.equal(getWeekStart('2026-12-21'), '2026-12-21');
});
test('summarizes completed, missed, and still-due-today occurrences', () => {
  const tasks = [
    { title: 'Read', due: '2026-12-21', doneOn: '2026-12-21', habit: {} },
    { title: 'Read', due: '2026-12-22', doneOn: '', habit: {} },
    { title: 'Read', due: '2026-12-27', doneOn: '', habit: {} },
    { title: 'Not a routine', due: '2026-12-23', doneOn: '', habit: null },
    { title: 'Future', due: '2026-12-28', doneOn: '', habit: {} }
  ];
  const result = summarizeRoutineWeek(tasks, '2026-12-21', '2026-12-27');
  assert.equal(result.scheduled, 3);
  assert.equal(result.completed, 1);
  assert.equal(result.missed, 1);
  assert.deepEqual(result.missedTasks.map(task => task.due), ['2026-12-22']);
  assert.equal(result.groups[0].scheduled, 3);
  assert.equal(result.groups[0].completed, 1);
  assert.equal(result.groups[0].missed, 1);
});
test('keeps different lists separate when routine names match', () => {
  const result = summarizeRoutineWeek([
    { title: 'Exercise', list: 'home', due: '2026-12-27', habit: {} },
    { title: 'Exercise', list: 'work', due: '2026-12-27', habit: {} }
  ], '2026-12-21', '2026-12-27');
  assert.equal(result.groups.length, 2);
});
