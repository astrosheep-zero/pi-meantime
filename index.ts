import { AgentSession, createCodemodeExtension, type ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { captureCodemodeExecute } from './src/codemode.ts';
import { install } from './src/extension.ts';
import { captureSession } from './src/host.ts';
import { loadConfig } from './src/config.ts';

/** Load through Pi's extension module mapping, not native ESM resolution into
 * this checkout's development SDK. The session bridge must use the host class. */
export default function meantime(pi: ExtensionAPI) {
  install(pi, { config: loadConfig(), codemodeExecute: captureCodemodeExecute(pi, createCodemodeExtension),
    connect: host => captureSession(host, AgentSession) });
}
