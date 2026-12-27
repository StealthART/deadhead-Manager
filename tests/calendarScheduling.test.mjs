import test from 'node:test';
import assert from 'node:assert/strict';
import {snapDropTime} from '../calendarScheduling.mjs';

test('snaps drop positions to the nearest 15-minute interval', () => {
  assert.equal(snapDropTime(9, 0), '09:00');
  assert.equal(snapDropTime(9, 16), '09:15');
  assert.equal(snapDropTime(9, 35), '09:30');
  assert.equal(snapDropTime(9, 63), '09:45');
});

test('supports custom hour-cell dimensions and clamps invalid positions', () => {
  assert.equal(snapDropTime(14, 25, 100), '14:15');
  assert.equal(snapDropTime(14, -20, 100), '14:00');
  assert.equal(snapDropTime(14, 150, 100), '14:45');
});

test('clamps hours to the supported local-day range', () => {
  assert.equal(snapDropTime(-1, 0), '00:00');
  assert.equal(snapDropTime(28, 0), '23:00');
});
