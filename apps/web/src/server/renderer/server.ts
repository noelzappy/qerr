// The renderer: draws the pages the AI writes, one at a time, and answers over a Unix socket. It runs in a container of its own with no
// network, no keys, no database and no storage (deploy/docker-compose.yml, service `renderer`), because a page's script is not trusted.
import fs from 'node:fs';
import net from 'node:net';
import { readMessage, writeMessage, type AiPageInput, type AiPageResult, type PageAnswer } from './protocol.js';

const text = (v: unknown): v is string => typeof v === 'string';
const texts = (v: unknown): v is string[] => Array.isArray(v) && v.every(text);
const number = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function isPage(v: unknown): v is AiPageInput {
  const p = v as AiPageInput | null;
  return !!p && typeof p === 'object' && text(p.html) && text(p.fontCss) && !!p.logo && text(p.logo.src) && number(p.logo.width) && number(p.logo.height) && number(p.logo.wordmarkFrom)
    && !!p.pictures && typeof p.pictures === 'object' && Object.entries(p.pictures).every(([k, s]) => /^[a-z][a-z0-9]{0,20}$/.test(k) && text(s) && s.startsWith('data:image/'))
    && !!p.words && texts(p.words.must) && texts(p.words.may) && (p.words.steps === undefined || texts(p.words.steps)) && !!p.targets && number(p.targets.large) && number(p.targets.body)
    && (p.three === undefined || text(p.three)) && (p.maxUpscale === undefined || number(p.maxUpscale)) && (p.timeoutMs === undefined || (number(p.timeoutMs) && p.timeoutMs <= 60_000));
}

/** Listens on `socketPath` (a socket left by a process that is gone is replaced). `draw` is the engine's drawAiPage. */
export async function serveRenderer(socketPath: string, draw: (input: AiPageInput) => Promise<AiPageResult>): Promise<net.Server> {
  let last: Promise<unknown> = Promise.resolve();
  const server = net.createServer((socket) => {
    socket.on('error', () => {});
    const answer = (a: PageAnswer) => { if (!socket.destroyed) { writeMessage(socket, a); socket.end(); } };
    readMessage(socket).then((v) => {
      if (!isPage(v)) return answer({ error: 'the message is not a page' });
      const turn = last.then(async () => {
        if (socket.destroyed) return; // the app stopped waiting
        const r = await draw(v);
        answer({ ok: r.ok, jpeg: r.jpeg ? r.jpeg.toString('base64') : null, problems: r.problems });
      }).catch((e) => answer({ error: `the renderer failed: ${String((e as Error).message).slice(0, 200)}` }));
      last = turn;
      return turn;
    }, (e) => answer({ error: String((e as Error).message).slice(0, 200) })).catch(() => socket.destroy());
  });
  fs.rmSync(socketPath, { force: true });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(socketPath, resolve); });
  return server;
}
