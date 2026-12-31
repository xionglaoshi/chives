'use strict';

// The child owns the schedule. The core answers after sharing its existing
// caches, settings and notification store with the requested operation.
const interval = Number(process.argv[3]);
const delay = Number(process.argv[4]);
if (!process.send || !Number.isSafeInteger(interval) || interval < 1 ||
    !Number.isSafeInteger(delay) || delay < 0) process.exit(64);

let timer;
function wake() {
  timer = undefined;
  process.send('tick');
}

process.on('message', message => {
  if (message === 'wake' && timer) {
    clearTimeout(timer);
    wake();
  }
  if (message === 'complete') timer = setTimeout(wake, interval);
  if (message?.complete === true) {
    const delay = Number.isSafeInteger(message.delay) && message.delay > 0 ? message.delay : interval;
    timer = setTimeout(wake, delay);
  }
});
process.on('disconnect', () => process.exit(0));
process.send('ready');
timer = setTimeout(wake, delay);
