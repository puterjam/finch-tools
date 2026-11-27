import type * as finch from 'finch';

const STORAGE_KEY = 'webui.transcripts.v1';
const MAX_SESSIONS = 120;
const MAX_MESSAGES_PER_SESSION = 300;

export type TranscriptRole = 'user' | 'assistant' | 'notice';

export interface TranscriptMessage {
  readonly id: string;
  readonly role: TranscriptRole;
  text: string;
  readonly createdAt: string;
  readonly turnId?: string;
  readonly messageId?: string;
}

interface StoredConversation {
  readonly sessionId: string;
  title: string;
  readonly createdAt: string;
  updatedAt: string;
  messages: TranscriptMessage[];
}

interface StoredState {
  readonly version: 1;
  conversations: Record<string, StoredConversation>;
}

function emptyState(): StoredState {
  return { version: 1, conversations: {} };
}

function cloneMessage(message: TranscriptMessage): TranscriptMessage {
  return { ...message };
}

/** Persists only messages sent from this WebUI plus final assistant replies. */
export class TranscriptStore {
  private state: StoredState = emptyState();
  private loaded = false;
  private writeChain = Promise.resolve();

  constructor(private readonly storage: finch.Storage) {}

  async load(): Promise<void> {
    if (this.loaded) return;
    const saved = await this.storage.get<StoredState>(STORAGE_KEY);
    if (saved?.version === 1 && saved.conversations && typeof saved.conversations === 'object') {
      this.state = saved;
    }
    this.loaded = true;
    this.prune();
  }

  async register(sessionId: string, title: string, createdAt: string): Promise<void> {
    await this.load();
    const existing = this.state.conversations[sessionId];
    if (existing) {
      existing.title = title || existing.title;
      existing.updatedAt = new Date().toISOString();
    } else {
      this.state.conversations[sessionId] = {
        sessionId,
        title,
        createdAt,
        updatedAt: createdAt,
        messages: [],
      };
    }
    this.prune();
    this.persist();
  }

  title(sessionId: string): string | undefined {
    return this.state.conversations[sessionId]?.title;
  }

  messages(sessionId: string): TranscriptMessage[] {
    return (this.state.conversations[sessionId]?.messages ?? []).map(cloneMessage);
  }

  hasAssistantTurn(sessionId: string, turnId: string): boolean {
    return this.state.conversations[sessionId]?.messages.some((message) => message.role === 'assistant' && message.turnId === turnId) ?? false;
  }

  async appendUser(sessionId: string, id: string, text: string, createdAt: string): Promise<void> {
    await this.load();
    const conversation = this.ensure(sessionId, createdAt);
    if (conversation.messages.some((message) => message.id === id)) return;
    conversation.messages.push({ id, role: 'user', text, createdAt, messageId: id });
    this.touch(conversation, createdAt);
    this.persist();
  }

  async finalizeAssistant(
    sessionId: string,
    turnId: string,
    messageId: string,
    text: string,
    createdAt: string,
  ): Promise<void> {
    await this.load();
    const conversation = this.ensure(sessionId, createdAt);
    // A single turn can stream several assistant messages; each one keeps its own
    // bubble, so only an exact messageId match may be overwritten. The
    // `turn:<turnId>` entry is just a fallback created by turn.completed.
    const index = conversation.messages.findIndex(
      (message) => message.role === 'assistant'
        && (message.messageId === messageId || message.id === `turn:${turnId}`),
    );
    if (index >= 0) {
      const existing = conversation.messages[index];
      conversation.messages[index] = { ...existing, id: messageId, messageId, text };
    } else {
      conversation.messages.push({ id: messageId, role: 'assistant', text, createdAt, turnId, messageId });
    }
    this.touch(conversation, createdAt);
    this.persist();
  }

  async appendNotice(sessionId: string, turnId: string, text: string, createdAt: string): Promise<void> {
    await this.load();
    const conversation = this.ensure(sessionId, createdAt);
    const id = `notice:${turnId}`;
    const existing = conversation.messages.find((message) => message.id === id);
    if (existing) existing.text = text;
    else conversation.messages.push({ id, role: 'notice', text, createdAt, turnId });
    this.touch(conversation, createdAt);
    this.persist();
  }

  async flush(): Promise<void> {
    await this.writeChain;
  }

  private ensure(sessionId: string, createdAt: string): StoredConversation {
    const existing = this.state.conversations[sessionId];
    if (existing) return existing;
    const created: StoredConversation = {
      sessionId,
      title: 'New chat',
      createdAt,
      updatedAt: createdAt,
      messages: [],
    };
    this.state.conversations[sessionId] = created;
    return created;
  }

  private touch(conversation: StoredConversation, at: string): void {
    conversation.updatedAt = at;
    if (conversation.messages.length > MAX_MESSAGES_PER_SESSION) {
      conversation.messages.splice(0, conversation.messages.length - MAX_MESSAGES_PER_SESSION);
    }
    this.prune();
  }

  private prune(): void {
    const conversations = Object.values(this.state.conversations).sort(
      (left, right) => right.updatedAt.localeCompare(left.updatedAt),
    );
    for (const expired of conversations.slice(MAX_SESSIONS)) {
      delete this.state.conversations[expired.sessionId];
    }
  }

  private persist(): void {
    const snapshot: StoredState = JSON.parse(JSON.stringify(this.state)) as StoredState;
    this.writeChain = this.writeChain
      .catch(() => undefined)
      .then(() => this.storage.set(STORAGE_KEY, snapshot));
  }
}
