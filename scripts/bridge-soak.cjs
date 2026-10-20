#!/usr/bin/env node
'use strict';
// Cross-platform equivalent of BRIDGE_LONGRUN_SECONDS=300 node --test ... .
const { spawn } = require('node:child_process');
const path = require('node:path');
const seconds = process.argv[2] || process.env.BRIDGE_LONGRUN_SECONDS || '300';
if (!/^\d+$/.test(seconds) || Number(seconds) < 1 || Number(seconds) > 86400) {
  console.error('Soak duration must be an integer from 1 to 86400 seconds');
  process.exitCode = 2;
} else {
  const child = spawn(process.execPath, ['--test', 'test/integration/bridge-longrun.test.js'], {
    cwd: path.resolve(__dirname, '..'), stdio: 'inherit',
    env: { ...process.env, BRIDGE_LONGRUN_SECONDS: seconds },
  });
  const forward = signal => child.kill(signal);
  const interrupt = () => forward('SIGINT');
  const terminate = () => forward('SIGTERM');
  process.on('SIGINT', interrupt); process.on('SIGTERM', terminate);
  child.on('error', error => { console.error(error.message); process.exitCode = 1; });
  child.on('exit', (code, signal) => {
    process.removeListener('SIGINT', interrupt); process.removeListener('SIGTERM', terminate);
    process.exitCode = code ?? (signal ? 1 : 0);
  });
}
