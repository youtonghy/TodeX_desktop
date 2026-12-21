import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createQuitCoordinator } from '../src/main/quitCoordinator.ts';

function makeEvent() {
  let prevented = false;
  return {
    preventDefault() { prevented = true; },
    get prevented() { return prevented; },
  };
}

test('quits immediately when no async cleanup is configured', () => {
  let flushed = 0;
  let quitCalls = 0;
  const coordinator = createQuitCoordinator({
    flush: () => { flushed += 1; },
    prepareTasks: () => [],
    quit: () => { quitCalls += 1; },
  });
  const first = makeEvent();
  coordinator.handleBeforeQuit(first);
  assert.equal(flushed, 1);
  assert.equal(first.prevented, false);
  assert.equal(quitCalls, 0);
  assert.equal(coordinator.phase, 'stopped');
});

test('holds repeated before-quit events until async stop completes, then quits once', async () => {
  let releaseStop!: () => void;
  const stopPromise = new Promise<void>((resolve) => { releaseStop = resolve; });
  let prepareCalls = 0;
  let quitCalls = 0;
  let flushed = 0;
  const scheduled: Array<() => void> = [];

  const coordinator = createQuitCoordinator({
    flush: () => { flushed += 1; },
    prepareTasks: () => {
      prepareCalls += 1;
      return [stopPromise];
    },
    quit: () => { quitCalls += 1; },
    scheduleQuit: (fn) => { scheduled.push(fn); },
  });

  const first = makeEvent();
  coordinator.handleBeforeQuit(first);
  assert.equal(first.prevented, true);
  assert.equal(coordinator.phase, 'stopping');
  assert.equal(prepareCalls, 1);
  assert.equal(quitCalls, 0);

  // Second quit while stopping must ALSO be prevented and must not restart cleanup.
  const second = makeEvent();
  coordinator.handleBeforeQuit(second);
  assert.equal(second.prevented, true);
  assert.equal(coordinator.phase, 'stopping');
  assert.equal(prepareCalls, 1);
  assert.equal(flushed, 2);

  releaseStop();
  await stopPromise;
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(coordinator.phase, 'stopped');
  assert.equal(scheduled.length, 1);
  scheduled[0]();
  assert.equal(quitCalls, 1);

  // Once stopped, the follow-up before-quit proceeds cleanly.
  const finalEvent = makeEvent();
  coordinator.handleBeforeQuit(finalEvent);
  assert.equal(finalEvent.prevented, false);
  assert.equal(prepareCalls, 1);
});
