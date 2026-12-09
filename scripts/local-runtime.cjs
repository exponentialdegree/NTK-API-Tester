'use strict';
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '..');

/** Refuse any collision without killing or reusing its owner. */
function requireFreePort(port) {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', () => reject(new Error(`Loopback port ${port} is occupied; stop its owner and retry.`)));
    probe.listen({ host: '127.0.0.1', port, exclusive: true }, () => probe.close(resolve));
  });
}
/** Poll the real health contract until ready or the bounded deadline expires. */
async function waitForHealth(url, timeout = 60000, cancelled = () => false) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (cancelled()) throw new Error('Application startup was cancelled.');
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (response.ok && (await response.json()).status === 'ok') return;
    } catch { /* listener may not exist yet */ }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error('Backend health readiness deadline expired.');
}
function applicationProcess(kind, env, port, mode) {
  const binary = path.join(root, 'node_modules', kind === 'backend' ? 'tsx/dist/loader.mjs' : 'vite/bin/vite.js');
  if (!fs.existsSync(binary)) throw new Error('Dependencies are missing. Run npm ci from the project folder.');
  const args = kind === 'backend'
    ? ['--import', require('node:url').pathToFileURL(binary).href, path.join(root, 'packages/server/src/index.ts')]
    : [binary, '--host', '127.0.0.1', '--port', String(port), '--strictPort', ...(mode ? ['--mode', mode] : [])];
  return spawn(process.execPath, args, {
    cwd: path.join(root, 'packages', kind === 'backend' ? 'server' : 'client'),
    env: { ...process.env, ...env }, stdio: 'inherit', windowsHide: true,
  });
}
/** Terminate only the child tree created by this launcher. */
function stopOwnedProcess(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  } else child.kill('SIGTERM');
}
module.exports = { root, requireFreePort, waitForHealth, applicationProcess, stopOwnedProcess };
