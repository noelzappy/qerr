// The one way the app has a page the AI wrote drawn: by the renderer, over its socket (RENDERER_SOCKET). The app never runs such a page in
// its own process in production, whatever is missing; on a development machine without a renderer the engine draws it here.
// Every caller holds its company's turn of the render queue (render-queue.ts) while it draws.
import net from 'node:net';
import { engineImport } from '../engine/root.js';
import { readMessage, writeMessage, type AiPageInput, type AiPageResult, type PageAnswer } from '../renderer/protocol.js';
import { threeSource } from '../renderer/three.js';

export type { AiPageInput, AiPageResult } from '../renderer/protocol.js';

export class RendererUnavailable extends Error {
  constructor(why: string) { super(`The page renderer is not available (${why}), so no page could be drawn. The posts keep their look's design`); }
}

export type DrawPage = (input: AiPageInput) => Promise<AiPageResult>;
// How long the app waits for one page, which the renderer stops after 20 seconds; another page may be before it (RENDER_CONCURRENCY).
const WAIT_MS = 2 * 60_000;

function overSocket(socketPath: string, input: AiPageInput, waitMs: number): Promise<AiPageResult> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(socketPath);
    let connected = false;
    const fail = (e: Error) => {
      clearTimeout(timer); socket.destroy();
      // gone after it took the page: most likely the page itself, so it counts against the page
      if (connected && !/ECONNREFUSED|ENOENT/.test(e.message)) resolve({ ok: false, jpeg: null, problems: ['the page stopped the renderer: make it simpler'] });
      else reject(new RendererUnavailable('it is not running'));
    };
    const timer = setTimeout(() => { clearTimeout(timer); socket.destroy(); reject(new RendererUnavailable('it is busy')); }, waitMs);
    socket.on('error', fail);
    socket.once('connect', () => {
      connected = true;
      try { writeMessage(socket, input); } catch (e) { clearTimeout(timer); socket.destroy(); resolve({ ok: false, jpeg: null, problems: [`the page and its pictures are too big to draw: ${(e as Error).message}`] }); return; }
      readMessage(socket).then((v) => {
        clearTimeout(timer); socket.destroy();
        const a = v as PageAnswer;
        if ('error' in a) reject(new RendererUnavailable(a.error));
        else resolve({ ok: a.ok === true, jpeg: a.jpeg ? Buffer.from(a.jpeg, 'base64') : null, problems: a.problems.map(String) });
      }, fail);
    });
  });
}

/** Whether pages can be drawn at all, asked before any money is spent on writing one. */
export async function assertPageRenderer(config: { rendererSocket?: string; isProduction: boolean }): Promise<void> {
  const at = config.rendererSocket;
  if (!at) { if (config.isProduction) throw new RendererUnavailable('RENDERER_SOCKET is not set'); return; }
  await new Promise<void>((resolve, reject) => {
    const socket = net.connect(at, () => { socket.destroy(); resolve(); });
    socket.on('error', () => reject(new RendererUnavailable('it is not running')));
  });
}

export function createPageRenderer(config: { rendererSocket?: string; isProduction: boolean }, waitMs = WAIT_MS): DrawPage {
  return async (page) => {
    const input = /\bTHREE\b/.test(page.html) ? { ...page, three: threeSource() } : page;
    if (config.rendererSocket) return overSocket(config.rendererSocket, input, waitMs);
    if (config.isProduction) throw new RendererUnavailable('RENDERER_SOCKET is not set');
    const { drawAiPage } = await engineImport<{ drawAiPage(input: AiPageInput): Promise<AiPageResult> }>('design/ai-page');
    return drawAiPage(input);
  };
}
