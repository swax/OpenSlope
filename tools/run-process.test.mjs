import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { runProcess } from './run-process.mjs';

test('verification preserves the exit code and reports spawn failures', async () => {
  assert.equal(
    (
      await runProcess(process.execPath, ['-e', 'process.exit(7)'], {
        timeout: 5000,
        stdio: 'ignore',
      })
    ).status,
    7,
  );
  assert.equal(
    (
      await runProcess('openslope-command-that-does-not-exist', [], {
        timeout: 5000,
        stdio: 'ignore',
      })
    ).error.code,
    'ENOENT',
  );
});

test('a timed-out verification step terminates its descendants', async () => {
  // Only the grandchild holds the connection. Its lifetime shows whether it survived tree cleanup,
  // even when Windows takes several seconds to complete taskkill.
  let peer;
  let disconnected;
  const server = createServer(socket => {
    peer = socket;
    disconnected = new Promise(resolve => socket.once('close', () => resolve(true)));
    socket.on('error', error => {
      if (error.code !== 'ECONNRESET') throw error;
    });
    socket.resume();
  });
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const descendant = `require('node:net').connect(${server.address().port}, '127.0.0.1')`;
    // On Windows libuv otherwise puts the child in the parent's kill-on-close job, which would
    // also disconnect it if a broken implementation terminated only the immediate process.
    const parent = `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(descendant)}], {stdio:'ignore', windowsHide:true, detached:process.platform==='win32'})`;
    const result = await runProcess(process.execPath, ['-e', parent], {
      timeout: 2000,
      stdio: 'ignore',
    });
    assert.equal(result.error?.code, 'ETIMEDOUT', result.error?.message);
    assert.ok(peer, 'the descendant must connect before the timeout');
    assert.ok(
      await Promise.race([disconnected, delay(3000, false, { ref: false })]),
      'the descendant survived process-tree cleanup',
    );
  } finally {
    peer?.destroy();
    server.close();
  }
});
