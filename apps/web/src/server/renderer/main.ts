// Starts the renderer (server.ts): `node dist/server/renderer/main.js`, with RENDERER_SOCKET and CHROME_PATH and nothing else.
import { engineImport } from '../engine/root.js';
import { serveRenderer } from './server.js';
import type { AiPageInput, AiPageResult } from './protocol.js';

const socketPath = process.env.RENDERER_SOCKET;
if (!socketPath) { console.error('RENDERER_SOCKET is required: the path of the socket the app reaches the renderer on'); process.exit(1); }
const { drawAiPage } = await engineImport<{ drawAiPage(input: AiPageInput): Promise<AiPageResult> }>('design/ai-page');
const server = await serveRenderer(socketPath, drawAiPage);
console.log(JSON.stringify({ level: 'info', event: 'renderer.listening' }));
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => { server.close(); process.exit(0); });
