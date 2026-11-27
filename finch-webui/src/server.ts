import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type * as finch from 'finch';
import { readCookie, type BrowserSession, WebUiAuth } from './auth.js';
import { isLoopbackHost, matchRoute, readJsonBody, sendError, sendJson, sendText, writeSseEvent, writeSseHeaders } from './http.js';
import { TranscriptStore, type TranscriptMessage } from './store.js';

const SESSION_COOKIE = 'finch_webui_session';
const DEFAULT_TITLE = 'New chat';
const KEEP_ALIVE_MS = 25_000;

export interface WebUiSessionView {
  readonly id: string;
  readonly title: string;
  readonly placement: 'chat' | 'space';
  readonly spaceId?: string;
  readonly spaceName?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface WebUiModelView {
  readonly modelKey: string;
  readonly providerId: string;
  readonly name: string;
  readonly providerName: string;
  readonly supportsThinking: boolean;
  readonly instant?: boolean;
  readonly icon?: string;
  readonly defaultReasoningEffort?: finch.SessionReasoningEffort;
  readonly reasoningLevels?: readonly finch.SessionReasoningEffort[];
}

export interface WebUiServerSnapshot {
  readonly running: boolean;
  readonly port?: number;
  readonly url?: string;
  readonly browserSessions: number;
}

interface RequestContext {
  browser?: BrowserSession;
}

type Handler = (
  req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  context: RequestContext,
) => Promise<void>;

interface Route {
  readonly method: string;
  readonly pattern: string;
  readonly auth: boolean;
  readonly csrf?: boolean;
  readonly handler: Handler;
}

interface ModelSelection {
  readonly modelKey: string;
  readonly reasoningEffort?: finch.SessionReasoningEffort;
}

const REASONING_EFFORTS = new Set<finch.SessionReasoningEffort>(['off', 'low', 'medium', 'high', 'xhigh', 'max']);

function messageText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function titleFromFirstMessage(value: string): string {
  const title = value.replace(/\s+/g, ' ');
  if (!title) return DEFAULT_TITLE;
  return title.length > 48 ? `${title.slice(0, 47)}…` : title;
}

function validPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1024 && port <= 65535;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error';
}

/** HTTP + SSE bridge restricted to a password-protected loopback browser UI. */
export class WebUiServer {
  private server?: http.Server;
  private port?: number;
  private readonly streams = new Map<ServerResponse, NodeJS.Timeout>();
  private sessionEvents?: finch.Disposable;
  private agentEvents?: finch.Disposable;
  /** Sessions this bridge owns; agent activity is only surfaced for them. */
  private readonly ownedSessions = new Set<string>();
  private transcriptChain: Promise<void> = Promise.resolve();
  private readonly routes: Route[];

  constructor(
    private readonly ctx: finch.MiniToolContext,
    private readonly auth: WebUiAuth,
    private readonly transcripts: TranscriptStore,
  ) {
    this.routes = [
      { method: 'GET', pattern: '/healthz', auth: false, handler: this.getHealth },
      { method: 'POST', pattern: '/api/login', auth: false, handler: this.postLogin },
      { method: 'POST', pattern: '/api/logout', auth: true, csrf: true, handler: this.postLogout },
      { method: 'GET', pattern: '/api/bootstrap', auth: true, handler: this.getBootstrap },
      { method: 'POST', pattern: '/api/sessions', auth: true, csrf: true, handler: this.postSessions },
      { method: 'GET', pattern: '/api/sessions/:id/history', auth: true, handler: this.getHistory },
      { method: 'POST', pattern: '/api/sessions/:id/messages', auth: true, csrf: true, handler: this.postMessage },
      { method: 'GET', pattern: '/api/events/stream', auth: true, handler: this.getEventStream },
    ];
  }

  snapshot(): WebUiServerSnapshot {
    return {
      running: !!this.server && !!this.port,
      port: this.port,
      url: this.port ? this.urlFor(this.port) : undefined,
      browserSessions: this.auth.activeSessionCount(),
    };
  }

  async start(port: number): Promise<WebUiServerSnapshot> {
    if (this.server) return this.snapshot();
    if (port !== 0 && !validPort(port)) throw new Error('invalid port');
    if (!(await this.auth.hasPassword())) throw new Error('access password is not configured');
    await this.transcripts.load();

    const server = http.createServer((req, res) => {
      void this.handle(req, res).catch((error: unknown) => {
        this.ctx.logger.error(`[webui] request failed: ${errorMessage(error)}`);
        if (!res.headersSent) sendError(res, { code: 'internal_error', message: 'Request failed.' });
        else res.end();
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.once('listening', resolve);
      server.listen(port, '127.0.0.1');
    });
    const address = server.address();
    if (!address || typeof address === 'string') {
      server.close();
      throw new Error('server did not expose a TCP port');
    }
    this.server = server;
    this.port = address.port;
    this.sessionEvents = this.ctx.sessions.onDidReceiveEvent((event) => {
      this.handleSessionEvent(event);
    });
    // Optional: only available with the agentEvents permission. Tool activity is
    // what turns "thinking" into "running Read / Bash", so it is used for the
    // status line and never for message content.
    this.agentEvents = this.ctx.events?.onAgentEvent((event) => {
      this.handleAgentEvent(event);
    });
    this.ctx.logger.info(`[webui] listening at ${this.urlFor(address.port)}`);
    return this.snapshot();
  }

  async stop(): Promise<void> {
    this.sessionEvents?.dispose();
    this.sessionEvents = undefined;
    this.agentEvents?.dispose();
    this.agentEvents = undefined;
    this.ownedSessions.clear();
    for (const response of [...this.streams.keys()]) this.removeStream(response);
    const server = this.server;
    this.server = undefined;
    this.port = undefined;
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  async restart(port: number): Promise<WebUiServerSnapshot> {
    const previousPort = this.port;
    await this.stop();
    try {
      return await this.start(port);
    } catch (error) {
      if (previousPort) await this.start(previousPort).catch(() => undefined);
      throw error;
    }
  }

  resetBrowserSessions(): void {
    this.auth.clearSessions();
  }

  private urlFor(port: number): string {
    return `http://127.0.0.1:${port}`;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const port = this.port;
    if (!port || !isLoopbackHost(req.headers.host, port)) {
      sendError(res, { code: 'forbidden', message: 'This bridge only accepts loopback requests.' });
      return;
    }
    const url = new URL(req.url ?? '/', 'http://webui.invalid');
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname.startsWith('/assets/'))) {
      if (await this.serveStatic(url.pathname, res)) return;
    }

    const method = (req.method ?? 'GET').toUpperCase();
    for (const route of this.routes) {
      if (route.method !== method) continue;
      const params = matchRoute(route.pattern, url.pathname);
      if (!params) continue;
      const context: RequestContext = {};
      if (route.auth) {
        const browser = this.authenticate(req);
        if (!browser) {
          sendError(res, { code: 'unauthorized', message: 'Sign in to the WebUI first.' });
          return;
        }
        const csrfHeader = req.headers['x-csrf-token'];
        const csrfToken = Array.isArray(csrfHeader) ? csrfHeader[0] : csrfHeader;
        if (route.csrf && !this.auth.validateCsrf(browser, csrfToken)) {
          sendError(res, { code: 'forbidden', message: 'Invalid request token.' });
          return;
        }
        context.browser = browser;
      }
      await route.handler(req, res, params, context);
      return;
    }
    sendError(res, { code: 'not_found', message: `No route for ${method} ${url.pathname}.` });
  }

  private authenticate(req: IncomingMessage): BrowserSession | undefined {
    return this.auth.getSession(readCookie(req.headers.cookie, SESSION_COOKIE));
  }

  private async serveStatic(pathname: string, res: ServerResponse): Promise<boolean> {
    const asset = pathname === '/'
      ? { file: 'index.html', type: 'text/html; charset=utf-8' }
      : pathname === '/assets/app.js'
        ? { file: 'app.js', type: 'application/javascript; charset=utf-8' }
        : pathname === '/assets/app.css'
          ? { file: 'app.css', type: 'text/css; charset=utf-8' }
          : undefined;
    if (!asset) return false;
    try {
      const assetPath = path.join(this.ctx.minitool.extensionPath, 'dist', 'web', asset.file);
      sendText(res, 200, await fs.readFile(assetPath, 'utf8'), asset.type);
    } catch {
      sendError(res, { code: 'internal_error', message: 'WebUI assets are unavailable.' });
    }
    return true;
  }

  private getHealth: Handler = async (_req, res) => {
    sendJson(res, 200, { ok: true, service: 'finch-webui', version: this.ctx.minitool.version });
  };

  private postLogin: Handler = async (req, res) => {
    const body = (await readJsonBody(req)) as { password?: unknown } | undefined;
    const client = req.socket.remoteAddress ?? 'loopback';
    if (this.auth.isRateLimited(client)) {
      sendError(res, { code: 'rate_limited', message: 'Too many attempts. Try again shortly.' });
      return;
    }
    if (typeof body?.password !== 'string' || !(await this.auth.verifyPassword(body.password))) {
      this.auth.recordFailedLogin(client);
      sendError(res, { code: 'unauthorized', message: 'Invalid access password.' });
      return;
    }
    this.auth.recordSuccessfulLogin(client);
    const session = this.auth.createSession();
    sendJson(res, 200, {
      csrfToken: session.csrfToken,
      expiresAt: new Date(session.expiresAt).toISOString(),
    }, {
      'set-cookie': `${SESSION_COOKIE}=${session.id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor((session.expiresAt - Date.now()) / 1000)}`,
    });
  };

  private postLogout: Handler = async (_req, res) => {
    this.auth.clearSessions();
    sendJson(res, 200, { ok: true }, {
      'set-cookie': `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`,
    });
  };

  private getBootstrap: Handler = async (_req, res, _params, context) => {
    const [app, spaces, descriptors, models] = await Promise.all([
      this.ctx.app.getInfo(),
      this.ctx.spaces.list(),
      this.ctx.sessions.list({ includeArchived: false }),
      this.ctx.models.list(),
    ]);
    sendJson(res, 200, {
      appName: app.assistantName || 'Finch',
      locale: app.locale,
      csrfToken: context.browser!.csrfToken,
      endpoint: this.port ? this.urlFor(this.port) : undefined,
      spaces: spaces.map((space) => ({ id: space.id, name: space.name, alias: space.alias })),
      sessions: this.toSessionViews(descriptors, spaces),
      models: models.map((model): WebUiModelView => ({
        modelKey: model.modelKey,
        providerId: model.providerId,
        name: model.name,
        providerName: model.providerName,
        supportsThinking: model.supportsThinking,
        instant: model.instant,
        icon: model.icon,
        defaultReasoningEffort: model.defaultReasoningEffort,
        reasoningLevels: model.reasoningLevels,
      })),
    });
  };

  private postSessions: Handler = async (req, res) => {
    const body = (await readJsonBody(req)) as {
      text?: unknown;
      spaceId?: unknown;
      modelKey?: unknown;
      reasoningEffort?: unknown;
      idempotencyKey?: unknown;
    } | undefined;
    const text = messageText(body?.text);
    if (!text || text.length > 100_000) {
      sendError(res, { code: 'invalid_request', message: 'Message text is required and must be under 100,000 characters.' });
      return;
    }
    const spaceId = typeof body?.spaceId === 'string' && body.spaceId ? body.spaceId : undefined;
    const spaces = await this.ctx.spaces.list();
    const space = spaceId ? spaces.find((candidate) => candidate.id === spaceId) : undefined;
    if (spaceId && !space) {
      sendError(res, { code: 'invalid_request', message: 'The selected Space no longer exists.' });
      return;
    }
    const model = await this.resolveModelSelection(body?.modelKey, body?.reasoningEffort);
    if (model === null) {
      sendError(res, { code: 'invalid_request', message: 'The selected model or reasoning level is no longer available.' });
      return;
    }
    const requestedId = typeof body?.idempotencyKey === 'string' ? body.idempotencyKey : '';
    const idempotencyKey = /^[A-Za-z0-9_-]{8,128}$/.test(requestedId) ? requestedId : crypto.randomUUID();
    const title = titleFromFirstMessage(text);
    const created = await this.ctx.sessions.create({
      title,
      ...(space ? { space: { spaceId: space.id } } : {}),
      ...(model ? { model } : {}),
      initialMessage: { text, idempotencyKey },
    });
    const createdAt = created.createdAt;
    await this.transcripts.register(created.sessionId, title, createdAt);
    await this.transcripts.appendUser(created.sessionId, idempotencyKey, text, createdAt);
    const view = this.toSessionViews([created], spaces)[0];
    this.broadcast('session', { type: 'session.created', session: view });
    this.broadcast('session', {
      type: 'user.message',
      event: { sessionId: created.sessionId, messageId: idempotencyKey, text, createdAt },
    });
    sendJson(res, 201, {
      session: view,
      userMessage: { id: idempotencyKey, role: 'user', text, createdAt, messageId: idempotencyKey },
    });
  };

  private getHistory: Handler = async (_req, res, params) => {
    if (!(await this.ctx.sessions.get(params.id))) {
      sendError(res, { code: 'not_found', message: 'No such WebUI session.' });
      return;
    }
    const messages = await this.hydrateHistory(params.id);
    sendJson(res, 200, { messages });
  };

  private postMessage: Handler = async (req, res, params) => {
    if (!(await this.ctx.sessions.get(params.id))) {
      sendError(res, { code: 'not_found', message: 'No such WebUI session.' });
      return;
    }
    const body = (await readJsonBody(req)) as {
      text?: unknown;
      modelKey?: unknown;
      reasoningEffort?: unknown;
      idempotencyKey?: unknown;
    } | undefined;
    const text = messageText(body?.text);
    if (!text || text.length > 100_000) {
      sendError(res, { code: 'invalid_request', message: 'Message text is required and must be under 100,000 characters.' });
      return;
    }
    const model = await this.resolveModelSelection(body?.modelKey, body?.reasoningEffort);
    if (model === null) {
      sendError(res, { code: 'invalid_request', message: 'The selected model or reasoning level is no longer available.' });
      return;
    }
    const requestedId = typeof body?.idempotencyKey === 'string' ? body.idempotencyKey : '';
    const idempotencyKey = /^[A-Za-z0-9_-]{8,128}$/.test(requestedId) ? requestedId : crypto.randomUUID();
    const receipt = await this.ctx.sessions.send(
      params.id,
      { text, idempotencyKey },
      model ? { model } : undefined,
    );
    if (receipt.state === 'rejected') {
      sendJson(res, 429, {
        error: { code: 'queue_full', message: 'This session is busy. Try again shortly.' },
        retryAfterMs: receipt.retryAfterMs,
      });
      return;
    }
    const createdAt = new Date().toISOString();
    await this.transcripts.appendUser(params.id, idempotencyKey, text, createdAt);
    this.broadcast('session', {
      type: 'user.message',
      event: { sessionId: params.id, messageId: idempotencyKey, text, createdAt, turnId: receipt.turnId },
    });
    sendJson(res, 202, {
      receipt,
      userMessage: { id: idempotencyKey, role: 'user', text, createdAt, messageId: idempotencyKey },
    });
  };

  private async resolveModelSelection(modelValue: unknown, reasoningValue: unknown): Promise<ModelSelection | null | undefined> {
    const modelKey = typeof modelValue === 'string' ? modelValue.trim() : '';
    const reasoningEffort = typeof reasoningValue === 'string' ? reasoningValue.trim() : '';
    if (!modelKey) return reasoningEffort ? null : undefined;
    const model = (await this.ctx.models.list()).find((candidate) => candidate.modelKey === modelKey);
    if (!model) return null;
    if (!reasoningEffort) return { modelKey };
    if (!REASONING_EFFORTS.has(reasoningEffort as finch.SessionReasoningEffort)) return null;
    if (!model.supportsThinking) return null;
    if (model.reasoningLevels && !model.reasoningLevels.includes(reasoningEffort as finch.SessionReasoningEffort)) return null;
    return { modelKey, reasoningEffort: reasoningEffort as finch.SessionReasoningEffort };
  }

  private getEventStream: Handler = async (req, res) => {
    writeSseHeaders(res);
    const heartbeat = setInterval(() => {
      if (!res.writableEnded) res.write(': keepalive\n\n');
    }, KEEP_ALIVE_MS);
    heartbeat.unref();
    this.streams.set(res, heartbeat);
    req.on('close', () => this.removeStream(res));
  };

  private async hydrateHistory(sessionId: string): Promise<TranscriptMessage[]> {
    await this.transcriptChain;
    const current = this.transcripts.messages(sessionId);
    if (current.length) return current;
    let after = 0;
    for (let pageCount = 0; pageCount < 10; pageCount += 1) {
      const page = await this.ctx.sessions.listEvents({ sessionId, after, limit: 200 });
      for (const event of page.events) {
        if (event.type === 'assistant.message') {
          await this.transcripts.finalizeAssistant(sessionId, event.turnId, event.messageId, event.text, event.createdAt);
        } else if (event.type === 'turn.completed' && !this.transcripts.hasAssistantTurn(sessionId, event.turnId)) {
          await this.transcripts.finalizeAssistant(
            sessionId,
            event.turnId,
            `turn:${event.turnId}`,
            event.outputText,
            event.createdAt,
          );
        }
      }
      if (page.nextCursor === undefined) break;
      after = page.nextCursor;
    }
    await this.transcripts.flush();
    return this.transcripts.messages(sessionId);
  }

  private toSessionViews(
    descriptors: readonly finch.MinitoolSessionDescriptor[],
    spaces: readonly finch.SpaceSummary[],
  ): WebUiSessionView[] {
    const names = new Map(spaces.map((space) => [space.id, space.name]));
    return descriptors
      .filter((session) => session.placement.type === 'chat' || session.placement.type === 'space')
      .map((session): WebUiSessionView => {
        this.ownedSessions.add(session.sessionId);
        const spaceId = session.placement.type === 'space' ? session.placement.spaceId : undefined;
        return {
          id: session.sessionId,
          title: this.transcripts.title(session.sessionId) ?? `${DEFAULT_TITLE} · ${session.sessionId.slice(0, 6)}`,
          placement: session.placement.type === 'space' ? 'space' : 'chat',
          spaceId,
          spaceName: spaceId ? names.get(spaceId) : undefined,
          createdAt: session.createdAt,
          updatedAt: session.updatedAt,
        };
      })
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  }

  /**
   * Turns Agent runtime events into a compact status line. Only sessions owned
   * by this bridge are forwarded, and only the tool/thinking shape — never
   * assistant text, which already arrives through the session bridge.
   */
  private handleAgentEvent(event: finch.AgentEvent): void {
    const sessionId = typeof event.sessionId === 'string' ? event.sessionId : undefined;
    if (!sessionId || !this.ownedSessions.has(sessionId)) return;
    const activity = this.toActivity(event);
    if (!activity) return;
    this.broadcast('session', {
      type: 'agent.activity',
      event: { sessionId, ...activity, createdAt: event.createdAt },
    });
  }

  private toActivity(event: finch.AgentEvent): Record<string, unknown> | undefined {
    switch (event.kind) {
      case 'tool_use':
        return {
          phase: 'tool',
          toolUseId: typeof event.toolUseId === 'string' ? event.toolUseId : undefined,
          label: event.toolTitle ?? event.toolName ?? 'tool',
        };
      case 'tool_result':
        return {
          phase: 'tool_done',
          toolUseId: typeof event.toolUseId === 'string' ? event.toolUseId : undefined,
          isError: event.isToolError === true,
        };
      case 'thinking':
        return { phase: 'thinking' };
      default:
        return undefined;
    }
  }

  private handleSessionEvent(event: finch.SessionBridgeEvent): void {
    // Transcript writes stay strictly ordered: a later event (say turn.completed)
    // must observe the assistant messages of the same turn, even when the bridge
    // delivers them in the same tick.
    this.transcriptChain = this.transcriptChain
      .then(() => this.applyTranscriptEvent(event))
      .catch((error: unknown) => this.ctx.logger.warn(`[webui] session event failed: ${errorMessage(error)}`));
    this.broadcast('session', { type: event.type, event: this.clientEvent(event) });
  }

  private async applyTranscriptEvent(event: finch.SessionBridgeEvent): Promise<void> {
    switch (event.type) {
      case 'assistant.message':
        await this.transcripts.finalizeAssistant(event.sessionId, event.turnId, event.messageId, event.text, event.createdAt);
        break;
      case 'turn.completed':
        if (!this.transcripts.hasAssistantTurn(event.sessionId, event.turnId)) {
          await this.transcripts.finalizeAssistant(
            event.sessionId,
            event.turnId,
            `turn:${event.turnId}`,
            event.outputText,
            event.createdAt,
          );
        }
        break;
      case 'turn.failed':
        await this.transcripts.appendNotice(event.sessionId, event.turnId, `The response stopped: ${event.code}`, event.createdAt);
        break;
      case 'turn.waiting':
        await this.transcripts.appendNotice(
          event.sessionId,
          event.turnId,
          'This turn needs attention in Finch Desktop before it can continue.',
          event.createdAt,
        );
        break;
      default:
        break;
    }
  }

  private clientEvent(event: finch.SessionBridgeEvent): Record<string, unknown> {
    switch (event.type) {
      case 'assistant.delta':
        return {
          sessionId: event.sessionId,
          turnId: event.turnId,
          messageId: event.messageId,
          delta: event.delta,
          createdAt: event.createdAt,
        };
      case 'assistant.message':
        return {
          sessionId: event.sessionId,
          turnId: event.turnId,
          messageId: event.messageId,
          text: event.text,
          createdAt: event.createdAt,
        };
      case 'turn.started':
        return { sessionId: event.sessionId, turnId: event.turnId, createdAt: event.createdAt };
      case 'turn.completed':
        return { sessionId: event.sessionId, turnId: event.turnId, outputText: event.outputText, createdAt: event.createdAt };
      case 'turn.failed':
        return { sessionId: event.sessionId, turnId: event.turnId, code: event.code, createdAt: event.createdAt };
      case 'turn.waiting':
        return { sessionId: event.sessionId, turnId: event.turnId, reason: event.reason, createdAt: event.createdAt };
      case 'turn.wait_resolved':
        return { sessionId: event.sessionId, turnId: event.turnId, requestId: event.requestId, createdAt: event.createdAt };
    }
  }

  private broadcast(event: string, payload: unknown): void {
    for (const response of [...this.streams.keys()]) {
      if (response.writableEnded || response.destroyed) {
        this.removeStream(response);
        continue;
      }
      try {
        writeSseEvent(response, event, payload);
      } catch {
        this.removeStream(response);
      }
    }
  }

  private removeStream(response: ServerResponse): void {
    const heartbeat = this.streams.get(response);
    if (!heartbeat) return;
    clearInterval(heartbeat);
    this.streams.delete(response);
    if (!response.writableEnded) response.end();
  }
}
