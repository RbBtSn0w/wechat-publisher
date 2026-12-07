import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { ChildProcess, spawn } from 'node:child_process';

const repository = path.resolve(__dirname, '../..');

export async function withDraftEndpoint(
  responder: (route: string, body: string, response: http.ServerResponse) => void,
  check: (root: string, calls: string[]) => Promise<void>,
  tokenResponse?: (response: http.ServerResponse) => void,
  coverResponse?: (response: http.ServerResponse) => void,
) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-receipt-')));
  const calls: string[] = [];
  const server = http.createServer(async (request, response) => {
    const route = (request.url || '').split('?')[0].replace('/cgi-bin/', '');
    calls.push(route);
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    response.setHeader('Content-Type', 'application/json');
    if (route === 'token' && tokenResponse) tokenResponse(response);
    else if (route === 'token') response.end(JSON.stringify({ access_token: 'ephemeral-test-token', expires_in: 1800 }));
    else if (route === 'material/add_material' && coverResponse) coverResponse(response);
    else if (route === 'material/add_material') response.end(JSON.stringify({ media_id: 'synthetic-cover' }));
    else responder(route, Buffer.concat(chunks).toString(), response);
  });
  try {
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing loopback port');
    fs.writeFileSync(path.join(root, 'wechat.config.yml'), [
      'appId: synthetic-account', 'appSecret: ephemeral-test-secret', 'assetsDir: .',
      'maxRetries: 0', 'baseUrl: http://127.0.0.1:' + address.port,
    ].join('\n'));
    await check(root, calls);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    fs.rmSync(root, { recursive: true, force: true });
  }
}

export function runCli(root: string, args: string[], input = '', brokenStdout = false, onSpawn?: (child: ChildProcess) => void) {
  // A read-only inherited descriptor exercises a real stdout failure after a confirmed write.
  const fd = brokenStdout ? fs.openSync(path.join(root, 'wechat.config.yml'), 'r') : undefined;
  const child = spawn(process.execPath, ['-r', require.resolve('ts-node/register/transpile-only'),
    path.join(repository, 'bin/wechat-pub.ts'), ...args], {
    cwd: root, stdio: ['pipe', fd ?? 'pipe', 'pipe'],
    env: {
      PATH: process.env.PATH,
      TS_NODE_PROJECT: path.join(repository, 'tsconfig.json'),
      XDG_CACHE_HOME: path.join(root, '.xdg-cache'),
      XDG_STATE_HOME: path.join(root, '.xdg-state'),
    },
  });
  onSpawn?.(child);
  if (fd !== undefined) fs.closeSync(fd);
  let stdout = '', stderr = '';
  child.stdout?.on('data', chunk => { stdout += chunk; });
  child.stderr!.on('data', chunk => { stderr += chunk; });
  child.stdin!.end(input);
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', code => resolve({ code, stdout, stderr }));
  });
}
