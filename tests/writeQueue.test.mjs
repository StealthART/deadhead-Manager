import test from 'node:test';
import assert from 'node:assert/strict';
import {createWriteQueue} from '../writeQueue.mjs';

test('failed write remains visibly unsaved and retry persists the latest value', async () => {
  const sent = [];
  const states = [];
  let fail = true;
  const queue = createWriteQueue(async (id, value) => {
    sent.push([id, value]);
    if (fail) {
      fail = false;
      throw new Error('offline');
    }
  }, (id, state) => states.push([id, state.status]));

  await queue.enqueue('task-1', { title: 'first edit' });
  assert.equal(queue.states()[0].status, 'error');
  assert.deepEqual(sent, [['task-1', { title: 'first edit' }]]);

  await queue.enqueue('task-1', { title: 'latest edit' });
  assert.equal(queue.states()[0].status, 'saved');
  assert.deepEqual(sent.at(-1), ['task-1', { title: 'latest edit' }]);
  assert.deepEqual(states.map(([, status]) => status), ['saving', 'error', 'saving', 'saved']);
});

test('retryAll retries failed writes, including deletions', async () => {
  const sent = [];
  let online = false;
  const queue = createWriteQueue(async (id, value) => {
    sent.push([id, value]);
    if (!online) throw new Error('offline');
  });
  await queue.enqueue('task-1', null);
  assert.equal(queue.states()[0].status, 'error');

  online = true;
  await queue.retryAll();
  assert.equal(queue.states()[0].status, 'saved');
  assert.deepEqual(sent, [['task-1', null], ['task-1', null]]);
});
