import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebUiAuth, WebUiServer, TranscriptStore } from '../dist/index.js';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const secrets = new Map();
const storage = new Map();
const owned = new Map();
let eventListener;
let agentListener;
let counter = 0;
let lastCreateOptions;
let lastSendOptions;

function descriptor(sessionId, spaceId) {
  const now = new Date().toISOString();
  return {
    sessionId,
    owner: { type: 'minitool', minitoolId: 'finch-webui' },
    placement: spaceId ? { type: 'space', spaceId } : { type: 'chat' },
    activity: 'interactive',
    state: { pinned: false, archived: false },
    createdAt: now,
    updatedAt: now,
  };
}

const spaces = [{ id: 'space-design', name: 'Design' }];
const models = [{
  modelKey: 'openai:gpt-test', providerId: 'openai', providerName: 'OpenAI', modelId: 'gpt-test',
  name: 'GPT Test', supportsThinking: true, instant: true, icon: 'model:openai',
  defaultReasoningEffort: 'high', reasoningLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
}];
const ctx = {
  minitool: { extensionPath: packageRoot, version: '0.1.0' },
  secrets: {
    async get(key) { return secrets.get(key); },
    async set(key, value) { secrets.set(key, value); },
    async delete(key) { secrets.delete(key); },
  },
  storage: {
    async get(key) { return storage.get(key); },
    async set(key, value) { storage.set(key, value); },
    async delete(key) { storage.delete(key); },
  },
  sessions: {
    async create(options) {
      lastCreateOptions = options;
      const id = `session-${++counter}`;
      const item = descriptor(id, options.space?.spaceId);
      owned.set(id, item);
      return item;
    },
    async get(id) { return owned.get(id); },
    async list() { return [...owned.values()]; },
    async send(sessionId, message, options) {
      lastSendOptions = options;
      return {
        sessionId,
        turnId: `turn-${++counter}`,
        clientMessageId: `runtime-message-${counter}`, 
        state: 'accepted',
        queued: false,
        pendingCount: 1,
      };
    },
    async listEvents() { return { events: [] }; },
    onDidReceiveEvent(listener) {
      eventListener = listener;
      return { dispose() { eventListener = undefined; } };
    },
  },
  events: {
    onAgentEvent(listener) {
      agentListener = listener;
      return { dispose() { agentListener = undefined; } };
    },
  },
  spaces: { async list() { return spaces; } },
  models: { async list() { return models; } },
  app: { async getInfo() { return { assistantName: 'Finch', locale: 'en-US' }; } },
  logger: { info() {}, warn() {}, error() {} },
};

async function waitForEventLoop() {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

async function json(url, init = {}) {
  const response = await fetch(url, init);
  return { response, body: await response.json().catch(() => undefined) };
}

const auth = new WebUiAuth(ctx.secrets);
await auth.setPassword('correct-horse-battery-staple');
const transcripts = new TranscriptStore(ctx.storage);
const server = new WebUiServer(ctx, auth, transcripts);
const snapshot = await server.start(0);
assert.equal(snapshot.running, true);
assert.ok(snapshot.url);
const base = snapshot.url;

const page = await fetch(`${base}/`);
assert.equal(page.status, 200);
assert.match(await page.text(), /id="root"/);

const unauthenticated = await json(`${base}/api/bootstrap`);
assert.equal(unauthenticated.response.status, 401);
assert.equal(unauthenticated.body.error.code, 'unauthorized');

const badLogin = await json(`${base}/api/login`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'wrong' }),
});
assert.equal(badLogin.response.status, 401);

const login = await json(`${base}/api/login`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'correct-horse-battery-staple' }),
});
assert.equal(login.response.status, 200);
const cookie = login.response.headers.get('set-cookie')?.split(';')[0];
assert.ok(cookie);
const csrf = login.body.csrfToken;
assert.ok(csrf);

const created = await json(`${base}/api/sessions`, {
  method: 'POST',
  headers: { cookie, 'content-type': 'application/json', 'x-csrf-token': csrf },
  body: JSON.stringify({
    text: 'Design review: check the responsive layout.',
    spaceId: 'space-design',
    modelKey: 'openai:gpt-test',
    reasoningEffort: 'max',
    idempotencyKey: 'new-session-0001',
  }),
});
assert.equal(created.response.status, 201);
assert.equal(created.body.session.placement, 'space');
assert.equal(created.body.session.title, 'Design review: check the responsive layout.');
assert.equal(created.body.userMessage.id, 'new-session-0001');
assert.equal(lastCreateOptions.initialMessage.text, 'Design review: check the responsive layout.');
assert.equal(lastCreateOptions.model.modelKey, 'openai:gpt-test');
assert.equal(lastCreateOptions.model.reasoningEffort, 'max');
const sessionId = created.body.session.id;

const bootstrap = await json(`${base}/api/bootstrap`, { headers: { cookie } });
assert.equal(bootstrap.response.status, 200);
assert.equal(bootstrap.body.spaces[0].name, 'Design');
assert.equal(bootstrap.body.models[0].modelKey, 'openai:gpt-test');
assert.equal(bootstrap.body.models[0].icon, 'model:openai');
assert.deepEqual(bootstrap.body.models[0].reasoningLevels, ['low', 'medium', 'high', 'xhigh', 'max']);
assert.equal(bootstrap.body.sessions[0].id, sessionId);

const streamResponse = await fetch(`${base}/api/events/stream`, { headers: { cookie } });
assert.equal(streamResponse.status, 200);
const reader = streamResponse.body.getReader();
const decoder = new TextDecoder();
const connected = await reader.read();
assert.match(decoder.decode(connected.value), /connected/);

eventListener({
  type: 'assistant.delta', sessionId, turnId: 'turn-stream', messageId: 'message-stream', delta: 'Hello', createdAt: new Date().toISOString(),
});
const streamed = await reader.read();
assert.match(decoder.decode(streamed.value), /assistant\.delta/);

// Agent activity: tool status is forwarded for owned sessions only, and never
// leaks assistant text (that already arrives through the session bridge).
agentListener({ id: 'evt-foreign', kind: 'tool_use', sessionId: 'session-999', toolTitle: 'Bash', createdAt: new Date().toISOString() });
agentListener({ id: 'evt-tool', kind: 'tool_use', sessionId, toolUseId: 'tool-1', toolTitle: 'Read', createdAt: new Date().toISOString() });
agentListener({ id: 'evt-text', kind: 'assistant_text', sessionId, text: 'must not leak', createdAt: new Date().toISOString() });
const activityFrame = decoder.decode((await reader.read()).value);
assert.match(activityFrame, /agent\.activity/);
assert.match(activityFrame, /Read/);
assert.doesNotMatch(activityFrame, /Bash|must not leak/);

agentListener({ id: 'evt-done', kind: 'tool_result', sessionId, toolUseId: 'tool-1', createdAt: new Date().toISOString() });
const doneFrame = decoder.decode((await reader.read()).value);
assert.match(doneFrame, /tool_done/);

const sent = await json(`${base}/api/sessions/${sessionId}/messages`, {
  method: 'POST',
  headers: { cookie, 'content-type': 'application/json', 'x-csrf-token': csrf },
  body: JSON.stringify({ text: 'Please review this.', modelKey: 'openai:gpt-test', reasoningEffort: 'low', idempotencyKey: 'message-0001' }),
});
assert.equal(sent.response.status, 202);
assert.equal(sent.body.userMessage.id, 'message-0001');
assert.match(sent.body.receipt.turnId, /^turn-/);
assert.equal(lastSendOptions.model.modelKey, 'openai:gpt-test');
assert.equal(lastSendOptions.model.reasoningEffort, 'low');

eventListener({
  type: 'assistant.message', sessionId, turnId: 'turn-reply', messageId: 'reply-0001', text: 'Looks good.', createdAt: new Date().toISOString(),
});
// A single turn may stream several assistant messages; each one must survive as
// its own bubble instead of being collapsed into the last one.
eventListener({
  type: 'assistant.message', sessionId, turnId: 'turn-reply', messageId: 'reply-0002', text: 'Ship it.', createdAt: new Date().toISOString(),
});
eventListener({
  type: 'turn.completed', sessionId, turnId: 'turn-reply', outputText: 'Looks good.Ship it.', messageIds: ['reply-0001', 'reply-0002'], createdAt: new Date().toISOString(),
});
await waitForEventLoop();
const history = await json(`${base}/api/sessions/${sessionId}/history`, { headers: { cookie } });
assert.equal(history.response.status, 200);
assert.equal(history.body.messages.some((message) => message.role === 'user' && message.text === 'Please review this.'), true);
assert.equal(history.body.messages.some((message) => message.role === 'assistant' && message.text === 'Looks good.'), true);
assert.equal(history.body.messages.some((message) => message.role === 'assistant' && message.text === 'Ship it.'), true);
assert.equal(history.body.messages.filter((message) => message.role === 'assistant').length, 2);

await reader.cancel();
await server.stop();
console.log('webui smoke passed');
