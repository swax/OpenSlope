import { spawn, spawnSync } from 'node:child_process';

/** Stop only the tree created for this verification step, including npm's child test runners and Chrome. */
export function stopProcessTree(child) {
  if (!child.pid) return;
  if (process.platform === 'win32') {
    const result = spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
      windowsHide: true,
      encoding: 'utf8',
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    if (result.error || result.status !== 0) {
      const detail = result.error?.message || result.stderr?.trim() || `taskkill exited with ${result.status}`;
      return new Error(`Could not terminate process tree ${child.pid}: ${detail}`);
    }
  } else {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch (error) {
      if (error.code !== 'ESRCH') return error;
    }
  }
}

/** A timeout or Ctrl+C owns the entire spawned tree; waiting for close retains its final output. */
export function runProcess(command, args, { timeout, ...options }) {
  return new Promise(resolve => {
    const child = spawn(command, args, {
      ...options,
      windowsHide: true,
      detached: process.platform !== 'win32',
    });
    let error;
    function stop(message, code) {
      const cause = stopProcessTree(child);
      error = cause
        ? Object.assign(new Error(`${message}. ${cause.message}`, { cause }), { code: 'ECLEANUP' })
        : Object.assign(new Error(message), { code });
      if (cause) finish(null);
    }
    const cancel = () => stop('Verification interrupted', 'EINTR');
    const deadline = setTimeout(() => stop(`Verification step timed out after ${timeout}ms`, 'ETIMEDOUT'), timeout);
    deadline.unref();
    process.once('SIGINT', cancel);
    process.once('SIGTERM', cancel);
    child.once('error', value => {
      error = value;
    });
    function finish(status) {
      clearTimeout(deadline);
      process.off('SIGINT', cancel);
      process.off('SIGTERM', cancel);
      resolve({ status, error });
    }
    child.once('close', finish);
  });
}
