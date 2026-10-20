'use strict';

/* Wait for child reaping, escalating only while the same child is still alive. */
async function stopChild(child, graceMs = 3000) {
  if (!child || child.exitCode !== null || child.signalCode) return;
  // A failed spawn has no process to reap.
  if (!child.pid) return;
  let onExit, onError, escalate;
  try {
    await new Promise((resolve, reject) => {
      onExit = resolve;
      onError = reject;
      child.once('exit', onExit);
      child.once('error', onError);
      escalate = setTimeout(() => {
        if (child.exitCode === null && !child.signalCode) {
          try { child.kill('SIGKILL'); } catch (error) { reject(error); }
        }
      }, graceMs);
      try { child.kill('SIGTERM'); } catch (error) { reject(error); }
    });
  } finally {
    clearTimeout(escalate);
    if (onExit) child.removeListener('exit', onExit);
    if (onError) child.removeListener('error', onError);
  }
}

module.exports = { stopChild };
