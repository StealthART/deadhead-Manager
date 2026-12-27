import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizePomodoroSettings, pomodoroDurationSeconds, nextPomodoroPhase } from '../pomodoro.mjs';

test('uses the standard 25/5/15 defaults', () => {
  assert.deepEqual(normalizePomodoroSettings(), { work: 25, shortBreak: 5, longBreak: 15, longBreakEvery: 4 });
});
test('clamps invalid and out-of-range settings', () => {
  assert.deepEqual(normalizePomodoroSettings({ work: 0, shortBreak: 999, longBreak: 'bad', longBreakEvery: 99 }), { work: 1, shortBreak: 180, longBreak: 15, longBreakEvery: 12 });
});
test('selects durations for each phase', () => {
  const settings = { work: 40, shortBreak: 7, longBreak: 20 };
  assert.equal(pomodoroDurationSeconds('work', settings), 2400);
  assert.equal(pomodoroDurationSeconds('break', settings), 420);
  assert.equal(pomodoroDurationSeconds('longBreak', settings), 1200);
});
test('schedules a long break after the configured number of work sessions', () => {
  assert.equal(nextPomodoroPhase(3, { longBreakEvery: 4 }), 'break');
  assert.equal(nextPomodoroPhase(4, { longBreakEvery: 4 }), 'longBreak');
  assert.equal(nextPomodoroPhase(8, { longBreakEvery: 4 }), 'longBreak');
});
