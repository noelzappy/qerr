// What the app and the renderer say to each other over the renderer's Unix socket: one page per connection. A message is its length (four
// bytes, big endian) and that many bytes of JSON. The app sends the page (AiPageInput); the renderer answers with the result, its picture in
// base64, or with { error } when the message was not a page.
import type { Socket } from 'node:net';

// @qerr/engine's AiPageInput and AiPageResult (lib/design/ai-page.ts), written out here because the engine is loaded by name (engine/root.ts).
export interface AiPageLogo { src: string; width: number; height: number; wordmarkFrom: number }
export interface AiPageInput {
  html: string; fontCss: string; logo: AiPageLogo; pictures: Record<string, string>; three?: string;
  words: { must: string[]; may: string[]; steps?: string[] }; targets: { large: number; body: number }; maxUpscale?: number; timeoutMs?: number;
}
export interface AiPageResult { ok: boolean; jpeg: Buffer | null; problems: string[] }
export type PageAnswer = { ok: boolean; jpeg: string | null; problems: string[] } | { error: string };

export const MAX_MESSAGE_BYTES = 40 * 1024 * 1024;

export function writeMessage(socket: Socket, value: unknown): void {
  const body = Buffer.from(JSON.stringify(value)), head = Buffer.alloc(4);
  if (body.length > MAX_MESSAGE_BYTES) throw new Error(`the message is ${body.length} bytes: at most ${MAX_MESSAGE_BYTES}`);
  head.writeUInt32BE(body.length);
  socket.write(head);
  socket.write(body);
}

/** The one message of a connection. Rejects when it is too long, is not JSON, or the connection ends before it does. */
export function readMessage(socket: Socket): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    let got = 0, want = -1;
    const stop = (e: Error | null, v?: unknown) => { socket.off('data', onData); socket.off('end', onEnd); socket.off('close', onEnd); socket.off('error', stop); if (e) reject(e); else resolve(v); };
    const onEnd = () => stop(new Error('the connection ended before the message did'));
    const onData = (d: Buffer) => {
      parts.push(d); got += d.length;
      if (want < 0 && got >= 4) {
        want = Buffer.concat(parts).readUInt32BE(0);
        if (want > MAX_MESSAGE_BYTES) return stop(new Error(`the message is ${want} bytes: at most ${MAX_MESSAGE_BYTES}`));
      }
      if (want >= 0 && got >= want + 4) {
        let v: unknown;
        try { v = JSON.parse(Buffer.concat(parts).toString('utf8', 4, want + 4)); } catch { return stop(new Error('the message is not JSON')); }
        stop(null, v);
      }
    };
    socket.on('data', onData); socket.on('end', onEnd); socket.on('close', onEnd); socket.on('error', stop);
  });
}
