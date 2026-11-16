/** Exercise the installed package entry, not an inline call to install().
 * PI_TEST_HOST_MODULES selects another stock host's node_modules directory. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const hostModule = name => process.env.PI_TEST_HOST_MODULES
  ? pathToFileURL(join(process.env.PI_TEST_HOST_MODULES, '@earendil-works', name, 'dist/index.js')).href
  : `@earendil-works/${name}`;
const sdk = await import(hostModule('pi-coding-agent'));
const { runToolCall } = await import(hostModule('pi-agent-core'));
const root = mkdtempSync(join(tmpdir(), 'meantime-package-entry-'));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = root;
writeFileSync(join(root, 'settings.json'), JSON.stringify({ meantime: { autoDetachMs: 0, explicitDetachMs: 0 } }));
let session;
try {
  const settingsManager = sdk.SettingsManager.inMemory({ packages: [fileURLToPath(new URL('..', import.meta.url))], meantime: { autoDetachMs: 0, explicitDetachMs: 0 } });
  const loader = new sdk.DefaultResourceLoader({ cwd: root, agentDir: root, settingsManager,
    noSkills: true, noPromptTemplates: true, noThemes: true });
  await loader.reload();
  assert.deepEqual(loader.getExtensions().errors, []);
  ({ session } = await sdk.createAgentSession({ cwd: root, agentDir: root, settingsManager,
    resourceLoader: loader, sessionManager: sdk.SessionManager.inMemory(root) }));
  const errors = [];
  const persist = session.sendCustomMessage.bind(session);
  session.sendCustomMessage = message => persist(message, { triggerTurn: false });
  await session.bindExtensions({ mode: 'rpc', onError: error => errors.push(error) });
  assert.deepEqual(errors, [], 'package must bind to the running host, not its development SDK');
  const bash = session.getAllTools().find(t => t.name === 'bash');
  assert.deepEqual(bash.parameters.properties.__meantime__.enum, ['auto', 'foreground', 'background']);
  session.setActiveToolsByName(['bash', 'meantime']);
  let serial = 0;
  async function call(name, args) {
    const toolCall = { type: 'toolCall', name, id: `entry-${++serial}`, arguments: args };
    const assistant = { role: 'assistant', content: [toolCall], stopReason: 'toolUse', timestamp: Date.now() };
    session.agent.state.messages.push(assistant);
    const outcome = await runToolCall(toolCall, { tools: session.agent.state.tools, assistantMessage: assistant,
      context: { messages: session.agent.state.messages, tools: session.agent.state.tools },
      beforeToolCall: session.agent.beforeToolCall, afterToolCall: session.agent.afterToolCall });
    assert.equal(outcome.isError, false, JSON.stringify(outcome.result));
    return outcome.result;
  }
  const foreground = await call('bash', { command: 'printf ENTRY_FOREGROUND', __meantime__: 'foreground' });
  assert.match(JSON.stringify(foreground.content), /ENTRY_FOREGROUND/);
  const background = await call('bash', { command: 'sleep 0.1; printf ENTRY_BACKGROUND', __meantime__: 'background' });
  assert.equal(background.structuredContent.result_available, false);
  const collected = await call('meantime', { action: 'wait', ids: [background.structuredContent.task.id], timeout: 5 });
  assert.equal(collected.structuredContent.result_available, true);
  assert.match(JSON.stringify(collected.content), /ENTRY_BACKGROUND/);
  console.log('PACKAGE_ENTRY_PASS: host-bound schema, foreground call and background collection');
} finally {
  if (session) { await session.extensionRunner.emit({ type: 'session_shutdown', reason: 'quit' }); session.dispose(); }
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  rmSync(root, { recursive: true, force: true });
}
