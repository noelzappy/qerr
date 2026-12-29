// node --test   The compose file hands every mail setting the app and the staff app read to their containers. Sign-up needs mail,
// so a setting the config reads but the compose file drops (SMTP, before this test) leaves a deployment where nobody can sign up.
import '../packages/engine/testlib/network-guard.ts'; // first: guards a focused run too
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const compose = fs.readFileSync(path.join(root, 'deploy', 'docker-compose.yml'), 'utf8');

// The lines of one service: from `  <name>:` to the next service at the same indentation.
function service(name: string): string {
  const lines = compose.split('\n');
  const start = lines.findIndex((l) => l === `  ${name}:`);
  assert.ok(start >= 0, `no service ${name} in the compose file`);
  const end = lines.findIndex((l, i) => i > start && /^ {2}\S/.test(l));
  return lines.slice(start, end < 0 ? undefined : end).join('\n');
}

// The mail variables a config schema reads (ZEPTOMAIL_*, SMTP_*, MAIL_*), from the schema's own keys.
function mailVariables(configFile: string): string[] {
  const src = fs.readFileSync(path.join(root, configFile), 'utf8');
  const names = [...src.matchAll(/^\s+((?:ZEPTOMAIL|SMTP|MAIL)_[A-Z_]+):/gm)].map((m) => m[1]!);
  return [...new Set(names)];
}

for (const [name, config] of [['app', 'apps/web/src/server/config.ts'], ['staff', 'apps/staff/src/server/config.ts']] as const) {
  test(`the ${name} container gets every mail setting its config reads`, () => {
    const wanted = mailVariables(config);
    assert.ok(wanted.includes('SMTP_HOST') && wanted.includes('ZEPTOMAIL_API_KEY'), `read the mail settings from ${config}`);
    const block = service(name);
    const missing = wanted.filter((v) => !new RegExp(`^\\s+${v}: \\$\\{${v}:-[^}]*\\}$`, 'm').test(block));
    assert.deepEqual(missing, []);
  });
  test(`the ${name} container gets a port number for SMTP even when none is set (an empty one would not parse)`, () => {
    assert.match(service(name), /^\s+SMTP_PORT: \$\{SMTP_PORT:-587\}$/m);
  });
}

// The renderer runs script the AI wrote (AGENTS.md rule 11): nothing in its container may be worth reaching, and nothing outside it reachable.
test('the renderer container has no network, no settings beyond its own two paths, a read-only disk, and only the socket\'s volume', () => {
  const block = service('renderer');
  for (const line of ['network_mode: none', 'read_only: true', 'cap_drop: [ALL]', 'security_opt: ["no-new-privileges:true"]']) assert.ok(block.includes(`    ${line}\n`), line);
  assert.match(block, /^ {4}pids_limit: \d+$/m);
  assert.match(block, /^ {4}mem_limit: \d+m/m);
  assert.ok(!/^ {4}(networks|env_file|ports|expose|privileged|cap_add|secrets|depends_on):/m.test(block));
  const list = (key: string) => new RegExp(`^ {4}${key}:\\n((?: {6}.*\\n?)+)`, 'm').exec(block)![1]!.trim().split('\n').map((l) => l.trim());
  assert.deepEqual(list('environment').map((l) => l.split(':')[0]).sort(), ['CHROME_PATH', 'HOME', 'RENDERER_SOCKET']);
  assert.deepEqual(list('volumes'), ['- renderer_socket:/run/qerr']);
  assert.ok(service('app').includes('RENDERER_SOCKET: /run/qerr/renderer.sock') && service('app').includes('- renderer_socket:/run/qerr'));
  assert.ok(!service('staff').includes('renderer_socket'));
});
