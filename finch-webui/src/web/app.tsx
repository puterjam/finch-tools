import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { AiOutlineOpenAI } from 'react-icons/ai';
import { SiAnthropic, SiDeepseek, SiGoogle, SiMetaai, SiMistralai, SiMoonshotai, SiQwen } from 'react-icons/si';
import {
  Bot,
  BrainCircuit,
  Check,
  ChevronDown,
  ChevronRight,
  CirclePlus,
  Globe2,
  LoaderCircle,
  LockKeyhole,
  MessageCircle,
  SendHorizontal,
  Sparkles,
  Zap,
} from 'lucide-react';

type Locale = 'en' | 'zh';
type Role = 'user' | 'assistant' | 'notice';
type ReasoningEffort = 'off' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

interface Space { id: string; name: string; alias?: string }
interface Model {
  modelKey: string;
  providerId: string;
  name: string;
  providerName: string;
  supportsThinking: boolean;
  instant?: boolean;
  icon?: string;
  defaultReasoningEffort?: ReasoningEffort;
  reasoningLevels?: ReasoningEffort[];
}
interface Session {
  id: string;
  title: string;
  placement: 'chat' | 'space';
  spaceId?: string;
  spaceName?: string;
  createdAt: string;
  updatedAt: string;
}
interface Message {
  id: string;
  role: Role;
  text: string;
  createdAt: string;
  turnId?: string;
  messageId?: string;
  streaming?: boolean;
  thinking?: boolean;
  pendingMessageId?: string;
}
interface DraftTarget { spaceId?: string }
interface Bootstrap {
  appName: string;
  locale: string;
  csrfToken: string;
  endpoint?: string;
  spaces: Space[];
  models: Model[];
  sessions: Session[];
}
interface StreamEnvelope { type: string; event?: Record<string, unknown>; session?: Session }
interface SessionCreateResponse { session: Session; userMessage: Message }
interface SessionMessageResponse { receipt: { turnId: string }; userMessage: Message }

const text = {
  en: {
    signIn: 'Sign in to Finch WebUI', password: 'Access password', signInButton: 'Sign in', signingIn: 'Signing in…',
    secure: 'This local bridge is protected by the password you set in Finch.', chats: 'Chats', spaces: 'Spaces',
    newChat: 'New chat', newConversation: 'New conversation', firstMessageTitle: 'Your first message becomes the conversation title.',
    location: 'Location', plainChat: 'Normal chat', model: 'Model', defaultModel: 'Finch default', defaultChoice: 'Default', reasoningStrength: 'Reasoning strength', smallModel: 'Small model',
    noChats: 'No conversations yet', startChat: 'Start a chat', selectConversation: 'Choose a conversation',
    selectHint: 'Create a normal chat or choose a Space from the left.', typeMessage: 'Message Finch…', send: 'Send',
    sending: 'Sending…', reconnecting: 'Reconnecting…', connected: 'Live', thinking: 'Finch is thinking…', runningTool: 'Running {tool}…',
    needsAttention: 'This turn needs attention in Finch Desktop before it can continue.', stopped: 'The response stopped: {code}',
    createInSpace: 'New in {space}', error: 'Something went wrong.', webui: 'WebUI',
  },
  zh: {
    signIn: '登录 Finch WebUI', password: '访问密码', signInButton: '登录', signingIn: '正在登录…',
    secure: '此本机桥接受你在 Finch 中设置的访问密码保护。', chats: '普通 Chat', spaces: '空间',
    newChat: '新建会话', newConversation: '新建会话', firstMessageTitle: '首条消息会自动裁剪为会话标题。',
    location: '位置', plainChat: '普通 Chat', model: '模型', defaultModel: '使用 Finch 默认模型', defaultChoice: '默认', reasoningStrength: '推理强度', smallModel: '小模型',
    noChats: '还没有会话', startChat: '开始聊天', selectConversation: '选择一个会话',
    selectHint: '从左侧创建普通 Chat，或选择一个 Space。', typeMessage: '向 Finch 发送消息…', send: '发送',
    sending: '正在发送…', reconnecting: '正在重连…', connected: '实时连接', thinking: 'Finch 正在思考…', runningTool: '正在执行 {tool}…',
    needsAttention: '这轮会话需要回到 Finch 桌面端处理后才能继续。', stopped: '回复已停止：{code}',
    createInSpace: '在 {space} 中新建', error: '操作失败，请重试。', webui: 'WebUI',
  },
} as const;

type Labels = (typeof text)[Locale];

const DEFAULT_REASONING_LEVELS: ReasoningEffort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
const reasoningText: Record<Locale, Record<ReasoningEffort, string>> = {
  en: { off: 'Off', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Maximum' },
  zh: { off: '关闭', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高' },
};

function reasoningLabel(value: ReasoningEffort | undefined, locale: Locale): string {
  return value ? reasoningText[locale][value] : '—';
}

function availableReasoning(model: Model | undefined): ReasoningEffort[] {
  if (!model?.supportsThinking) return [];
  const levels = model.reasoningLevels ?? DEFAULT_REASONING_LEVELS;
  return levels.length ? levels : DEFAULT_REASONING_LEVELS;
}

function providerToken(model: Model): string {
  return `${model.icon ?? ''} ${model.providerId} ${model.providerName} ${model.modelKey}`.toLowerCase();
}

function providerClass(model: Model): string {
  const token = providerToken(model);
  if (token.includes('openai') || token.includes('codex')) return 'openai';
  if (token.includes('deepseek')) return 'deepseek';
  if (token.includes('anthropic') || token.includes('claude')) return 'anthropic';
  if (token.includes('moonshot') || token.includes('kimi')) return 'moonshot';
  if (token.includes('qwen')) return 'qwen';
  if (token.includes('mistral')) return 'mistral';
  if (token.includes('google') || token.includes('gemini')) return 'google';
  if (token.includes('meta') || token.includes('llama')) return 'meta';
  return 'fallback';
}

function ModelIcon({ model, size = 18 }: { model?: Model; size?: number }) {
  if (!model) return <span className="model-icon fallback"><Bot size={size} /></span>;
  const kind = providerClass(model);
  const icon = kind === 'openai' ? <AiOutlineOpenAI size={size} />
    : kind === 'deepseek' ? <SiDeepseek size={size} />
      : kind === 'anthropic' ? <SiAnthropic size={size} />
        : kind === 'moonshot' ? <SiMoonshotai size={size} />
          : kind === 'qwen' ? <SiQwen size={size} />
            : kind === 'mistral' ? <SiMistralai size={size} />
              : kind === 'google' ? <SiGoogle size={size} />
                : kind === 'meta' ? <SiMetaai size={size} />
                  : <Bot size={size} />;
  return <span className={`model-icon ${kind}`}>{icon}</span>;
}

function groupModels(models: Model[]): Array<[string, Model[]]> {
  const groups = new Map<string, Model[]>();
  for (const model of models) {
    const group = groups.get(model.providerName) ?? [];
    group.push(model);
    groups.set(model.providerName, group);
  }
  return [...groups.entries()];
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function localeFrom(value: string | undefined): Locale {
  return value?.toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

function format(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_match, key: string) => values[key] ?? '');
}

async function request<T>(path: string, init: RequestInit = {}, csrf?: string): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body) headers.set('content-type', 'application/json');
  if (csrf) headers.set('x-csrf-token', csrf);
  const response = await fetch(path, { ...init, headers, credentials: 'same-origin' });
  const payload = await response.json().catch(() => undefined) as { error?: { message?: string } } | T | undefined;
  if (!response.ok) {
    const error = payload as { error?: { message?: string } } | undefined;
    throw new HttpError(response.status, error?.error?.message ?? 'Request failed.');
  }
  return payload as T;
}

function formatTime(value: string, locale: Locale): string {
  const time = new Date(value);
  if (Number.isNaN(time.getTime())) return '';
  return new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-US', {
    hour: '2-digit', minute: '2-digit', month: 'numeric', day: 'numeric',
  }).format(time);
}

function isThinking(message: Message): boolean {
  return message.role === 'assistant' && message.thinking === true;
}

/**
 * Position is decided by insertion order, never by comparing client and server
 * clocks: history keeps its own chronological order and everything local (a
 * pending bubble, a notice, a streamed message) lands after it.
 */
function mergeMessages(history: Message[], current: Message[]): Message[] {
  const merged = [...history];
  for (const incoming of current) {
    const index = merged.findIndex((message) => message.id === incoming.id
      || (incoming.turnId && message.turnId === incoming.turnId && message.role === incoming.role && !!message.messageId && message.messageId === incoming.messageId));
    if (index >= 0) merged[index] = { ...merged[index], ...incoming, createdAt: merged[index].createdAt };
    else merged.push(incoming);
  }
  return merged;
}

/** Stamp that sorts after every message already on screen. */
function nextStamp(messages: Message[]): string {
  const latest = messages.reduce((current, message) => {
    const parsed = Date.parse(message.createdAt);
    return Number.isNaN(parsed) ? current : Math.max(current, parsed);
  }, 0);
  return new Date(Math.max(Date.now(), latest + 1)).toISOString();
}

function findThinkingIndex(messages: Message[], turnId?: string, pendingMessageId?: string): number {
  if (turnId) {
    const matchingTurn = messages.findIndex((message) => isThinking(message) && message.turnId === turnId);
    if (matchingTurn >= 0) return matchingTurn;
  }
  if (pendingMessageId) {
    const matchingMessage = messages.findIndex((message) => isThinking(message) && message.pendingMessageId === pendingMessageId);
    if (matchingMessage >= 0) return matchingMessage;
  }
  return messages.findIndex((message) => isThinking(message) && !message.turnId);
}

function assignThinkingTurn(messages: Message[], turnId: string, pendingMessageId?: string): Message[] {
  const index = findThinkingIndex(messages, turnId, pendingMessageId);
  if (index < 0) return messages;
  const next = [...messages];
  next[index] = { ...next[index], turnId };
  return next;
}

function applyAssistantDelta(messages: Message[], turnId: string, messageId: string, delta: string, createdAt: string): Message[] {
  const streamedIndex = messages.findIndex((message) => message.role === 'assistant' && !message.thinking && message.messageId === messageId);
  if (streamedIndex >= 0) {
    const next = [...messages];
    next[streamedIndex] = { ...next[streamedIndex], text: next[streamedIndex].text + delta, streaming: true };
    return next;
  }
  const thinkingIndex = findThinkingIndex(messages, turnId);
  if (thinkingIndex >= 0) {
    const next = [...messages];
    next[thinkingIndex] = {
      ...next[thinkingIndex], id: messageId, messageId, text: delta, turnId, streaming: true, thinking: false, pendingMessageId: undefined,
    };
    return next;
  }
  // A later message of the same turn: give it its own bubble below the previous one.
  return mergeMessages(messages, [{ id: messageId, role: 'assistant', text: delta, createdAt, turnId, messageId, streaming: true }]);
}

function settleAssistantMessage(messages: Message[], incoming: Message, turnId: string): Message[] {
  const byMessage = messages.findIndex((message) => message.role === 'assistant' && !message.thinking && message.messageId === incoming.messageId);
  if (byMessage >= 0) {
    const next = [...messages];
    next[byMessage] = { ...next[byMessage], ...incoming, streaming: false, thinking: false };
    return next;
  }
  const thinkingIndex = findThinkingIndex(messages, turnId);
  if (thinkingIndex >= 0) {
    const next = [...messages];
    next[thinkingIndex] = {
      ...next[thinkingIndex], ...incoming, createdAt: next[thinkingIndex].createdAt,
      turnId, streaming: false, thinking: false, pendingMessageId: undefined,
    };
    return next;
  }
  const turnIndex = messages.findIndex((message) => message.role === 'assistant' && !message.thinking && message.turnId === turnId && !message.messageId);
  if (turnIndex >= 0) {
    const next = [...messages];
    next[turnIndex] = { ...next[turnIndex], ...incoming, streaming: false, thinking: false };
    return next;
  }
  return mergeMessages(messages, [{ ...incoming, turnId, streaming: false, thinking: false }]);
}

function hasAssistantTurn(messages: Message[], turnId: string): boolean {
  return messages.some((message) => message.role === 'assistant' && !message.thinking && message.turnId === turnId);
}

function removeThinkingMessage(messages: Message[], turnId: string): Message[] {
  const index = findThinkingIndex(messages, turnId);
  return index < 0 ? messages : messages.filter((_message, messageIndex) => messageIndex !== index);
}

/** Drop the pending bubble and stop every caret of a finished turn. */
function finishTurn(messages: Message[], turnId: string): Message[] {
  const withoutThinking = removeThinkingMessage(messages, turnId);
  let changed = withoutThinking !== messages;
  const settled = withoutThinking.map((message) => {
    if (message.role === 'assistant' && message.turnId === turnId && message.streaming) {
      changed = true;
      return { ...message, streaming: false };
    }
    return message;
  });
  return changed ? settled : messages;
}

function Login({ labels, onLogin, busy, error }: { labels: Labels; onLogin: (password: string) => void; busy: boolean; error?: string }) {
  const [password, setPassword] = useState('');
  return <main className="login-page">
    <section className="login-card">
      <div className="brand-mark"><Sparkles size={22} /></div>
      <h1>{labels.signIn}</h1>
      <p>{labels.secure}</p>
      <form onSubmit={(event) => { event.preventDefault(); onLogin(password); }}>
        <label>{labels.password}<input autoFocus type="password" value={password} onChange={(event) => setPassword(event.target.value)} /></label>
        {error && <p className="form-error">{error}</p>}
        <button className="button primary wide" disabled={!password || busy} type="submit">
          {busy ? <LoaderCircle className="spin" size={16} /> : <LockKeyhole size={16} />}
          {busy ? labels.signingIn : labels.signInButton}
        </button>
      </form>
    </section>
  </main>;
}

function SessionRow({ session, active, onClick }: { session: Session; active: boolean; onClick: () => void }) {
  return <button type="button" className={`session-row${active ? ' active' : ''}`} onClick={onClick}>
    <MessageCircle size={15} /><span>{session.title}</span>
  </button>;
}

function Sidebar({ labels, spaces, sessions, selectedId, onSelect, onCreate }: {
  labels: Labels; spaces: Space[]; sessions: Session[]; selectedId?: string;
  onSelect: (id: string) => void; onCreate: (spaceId?: string) => void;
}) {
  const chats = sessions.filter((session) => session.placement === 'chat');
  const inSpace = (spaceId: string) => sessions.filter((session) => session.placement === 'space' && session.spaceId === spaceId);
  return <aside className="sidebar">
    <header className="sidebar-head"><div className="sidebar-brand"><Bot size={18} /><span>Finch {labels.webui}</span></div>
      <button className="icon-button" type="button" onClick={() => onCreate()} aria-label={labels.newChat}><CirclePlus size={18} /></button>
    </header>
    <div className="sidebar-scroll">
      <section className="nav-group"><div className="nav-group-title"><span>{labels.chats}</span><button type="button" onClick={() => onCreate()}><CirclePlus size={14} /></button></div>
        {chats.length ? chats.map((session) => <SessionRow key={session.id} session={session} active={selectedId === session.id} onClick={() => onSelect(session.id)} />)
          : <button type="button" className="empty-row" onClick={() => onCreate()}>{labels.noChats}</button>}
      </section>
      <section className="nav-group"><div className="nav-group-title"><span>{labels.spaces}</span></div>
        {spaces.map((space) => <div className="space-group" key={space.id}>
          <div className="space-head"><Globe2 size={14} /><span>{space.name}</span><button type="button" onClick={() => onCreate(space.id)} aria-label={format(labels.createInSpace, { space: space.name })}><CirclePlus size={14} /></button></div>
          {inSpace(space.id).map((session) => <SessionRow key={session.id} session={session} active={selectedId === session.id} onClick={() => onSelect(session.id)} />)}
        </div>)}
      </section>
    </div>
  </aside>;
}

function ChatMessage({ message, locale }: { message: Message; locale: Locale }) {
  const icon = message.role === 'assistant' ? <Bot size={15} /> : message.role === 'user' ? <MessageCircle size={15} /> : null;
  return <article className={`message ${message.role}${message.thinking ? ' thinking' : ''}`} aria-live={message.thinking ? 'polite' : undefined}>
    {message.role !== 'notice' && <div className="message-avatar">{icon}</div>}
    <div className="message-body"><div className="message-meta">{formatTime(message.createdAt, locale)}</div>
      <div className={`bubble${message.role === 'assistant' && !message.thinking ? ' markdown' : ''}`}>
        {message.thinking ? <span className="thinking-content"><LoaderCircle className="spin" size={16} />{message.text}</span>
          : message.role === 'assistant' ? <ReactMarkdown remarkPlugins={[remarkGfm]}>{message.text}</ReactMarkdown> : message.text}
        {message.streaming && <span className="stream-caret" />}
      </div>
    </div>
  </article>;
}

function ModelPicker({
  labels, locale, models, modelKey, reasoningEffort, onModelChange, onReasoningChange,
}: {
  labels: Labels;
  locale: Locale;
  models: Model[];
  modelKey: string;
  reasoningEffort?: ReasoningEffort;
  onModelChange: (modelKey: string) => void;
  onReasoningChange: (value: ReasoningEffort | undefined) => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<number | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [reasoningOpen, setReasoningOpen] = useState(false);
  const selectedModel = models.find((model) => model.modelKey === modelKey);
  const levels = availableReasoning(selectedModel);
  const effectiveReasoning = reasoningEffort ?? selectedModel?.defaultReasoningEffort;
  const groups = useMemo(() => groupModels(models), [models]);

  const clearCloseTimer = () => {
    if (closeTimer.current === undefined) return;
    window.clearTimeout(closeTimer.current);
    closeTimer.current = undefined;
  };
  /** The reasoning submenu follows the pointer, with a short grace period so
   *  travelling from the row into the submenu does not close it. */
  const openReasoning = () => {
    clearCloseTimer();
    setReasoningOpen(true);
  };
  const scheduleCloseReasoning = () => {
    clearCloseTimer();
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = undefined;
      setReasoningOpen(false);
    }, 160);
  };
  const closeReasoning = () => {
    clearCloseTimer();
    setReasoningOpen(false);
  };

  useEffect(() => clearCloseTimer, []);

  useEffect(() => {
    if (!open) { closeReasoning(); return; }
    const dismiss = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  const selectModel = (model: Model) => {
    onModelChange(model.modelKey);
    onReasoningChange(undefined);
    closeReasoning();
    setOpen(false);
  };
  const resetModel = () => {
    onModelChange('');
    onReasoningChange(undefined);
    closeReasoning();
    setOpen(false);
  };

  return <div className="model-picker" ref={rootRef}>
    <button className="model-trigger" type="button" onClick={() => setOpen((current) => !current)} aria-haspopup="menu" aria-expanded={open}>
      <ModelIcon model={selectedModel} size={17} />
      <span className="model-trigger-name">{selectedModel?.name ?? labels.defaultModel}</span>
      {selectedModel?.supportsThinking && <span className="model-trigger-reasoning">{effectiveReasoning ? reasoningLabel(effectiveReasoning, locale) : labels.defaultChoice}</span>}
      <ChevronDown size={14} />
    </button>
    {open && <div className="model-popover" role="dialog" aria-label={labels.model}>
      <div className="model-menu" role="menu">
        <div className="model-menu-scroll">
          <button type="button" role="menuitem" className={`model-option${!selectedModel ? ' selected' : ''}`} onClick={resetModel}>
            <ModelIcon size={18} /><span className="model-option-copy"><strong>{labels.defaultModel}</strong></span>{!selectedModel && <Check size={16} />}
          </button>
          {groups.map(([provider, providerModels]) => <section className="model-provider" key={provider}><h3>{provider}</h3>
            {providerModels.map((model) => <button type="button" role="menuitem" key={model.modelKey} className={`model-option${model.modelKey === modelKey ? ' selected' : ''}`} onClick={() => selectModel(model)}>
              <ModelIcon model={model} size={19} /><span className="model-option-copy"><strong>{model.name}</strong></span>
              {model.instant && <span className="instant-badge"><Zap size={12} />{labels.smallModel}</span>}{model.modelKey === modelKey && <Check size={16} />}
            </button>)}
          </section>)}
        </div>
        {selectedModel?.supportsThinking && levels.length > 0 && <div className="model-menu-footer" onPointerEnter={openReasoning} onPointerLeave={scheduleCloseReasoning}>
          <button type="button" className="reasoning-trigger" onClick={() => (reasoningOpen ? closeReasoning() : openReasoning())} onFocus={openReasoning} aria-expanded={reasoningOpen} aria-haspopup="menu">
            <BrainCircuit size={19} /><span><strong>{labels.reasoningStrength}</strong><small>{effectiveReasoning ? reasoningLabel(effectiveReasoning, locale) : labels.defaultChoice}</small></span><ChevronRight size={17} />
          </button>
        </div>}
      </div>
      {reasoningOpen && <div className="reasoning-popover" role="menu" aria-label={labels.reasoningStrength} onPointerEnter={openReasoning} onPointerLeave={scheduleCloseReasoning}>
        <h3>{labels.reasoningStrength}</h3>
        {levels.map((level) => <button type="button" role="menuitem" key={level} className={effectiveReasoning === level ? 'selected' : ''} onClick={() => { onReasoningChange(level); closeReasoning(); setOpen(false); }}>
          <span>{reasoningLabel(level, locale)}</span>{effectiveReasoning === level && <Check size={16} />}
        </button>)}
      </div>}
    </div>}
  </div>;
}

function Composer({
  labels, locale, models, modelKey, reasoningEffort, onModelChange, onReasoningChange, value, onValueChange, onSend, sending, autoFocus,
}: {
  labels: Labels;
  locale: Locale;
  models: Model[];
  modelKey: string;
  reasoningEffort?: ReasoningEffort;
  onModelChange: (modelKey: string) => void;
  onReasoningChange: (value: ReasoningEffort | undefined) => void;
  value: string;
  onValueChange: (value: string) => void;
  onSend: () => void;
  sending: boolean;
  autoFocus?: boolean;
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = '0px';
    const maximum = 168;
    textarea.style.height = `${Math.min(Math.max(textarea.scrollHeight, 24), maximum)}px`;
    textarea.style.overflowY = textarea.scrollHeight > maximum ? 'auto' : 'hidden';
  }, [value]);
  return <div className="composer-wrap"><form className="composer" onSubmit={(event) => { event.preventDefault(); onSend(); }}>
    <div className="composer-input-row">
      <textarea ref={textareaRef} autoFocus={autoFocus} rows={1} value={value} onChange={(event) => onValueChange(event.target.value)} placeholder={labels.typeMessage}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            onSend();
          }
        }} />
      <button className="send-button" type="submit" aria-label={labels.send} disabled={!value.trim() || sending}>{sending ? <LoaderCircle className="spin" size={17} /> : <SendHorizontal size={17} />}</button>
    </div>
    <ModelPicker labels={labels} locale={locale} models={models} modelKey={modelKey} reasoningEffort={reasoningEffort} onModelChange={onModelChange} onReasoningChange={onReasoningChange} />
  </form></div>;
}

function App() {
  const [locale, setLocale] = useState<Locale>(() => localeFrom(navigator.language));
  const [state, setState] = useState<'loading' | 'login' | 'ready'>('loading');
  const [loginError, setLoginError] = useState<string | undefined>(undefined);
  const [bootstrap, setBootstrap] = useState<Bootstrap | undefined>(undefined);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined);
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [connection, setConnection] = useState<'live' | 'reconnecting'>('reconnecting');
  const [activity, setActivity] = useState<{ sessionId: string; label: string } | undefined>(undefined);
  const [draftTarget, setDraftTarget] = useState<DraftTarget | undefined>(undefined);
  const [modelKey, setModelKey] = useState('');
  const [reasoningEffort, setReasoningEffort] = useState<ReasoningEffort | undefined>(undefined);
  const selectedRef = useRef<string | undefined>(undefined);
  const labelsRef = useRef<Labels>(text[locale]);
  const messageEndRef = useRef<HTMLDivElement>(null);
  const labels = text[locale];
  const csrf = bootstrap?.csrfToken;

  useEffect(() => { selectedRef.current = selectedId; }, [selectedId]);
  useEffect(() => { labelsRef.current = labels; }, [labels]);
  useEffect(() => { messageEndRef.current?.scrollIntoView({ block: 'end' }); }, [messages, activity]);

  const loadBootstrap = useCallback(async () => {
    try {
      const next = await request<Bootstrap>('/api/bootstrap');
      setLocale(localeFrom(next.locale));
      setBootstrap(next);
      setSessions(next.sessions);
      setSelectedId((current) => current && next.sessions.some((session) => session.id === current) ? current : next.sessions[0]?.id);
      setState('ready');
      setLoginError(undefined);
    } catch (error) {
      if (error instanceof HttpError && error.status === 401) {
        setState('login');
        return;
      }
      setState('login');
      setLoginError(error instanceof Error ? error.message : text[locale].error);
    }
  }, [locale]);

  useEffect(() => { void loadBootstrap(); }, [loadBootstrap]);

  useEffect(() => {
    if (state !== 'ready') return;
    const source = new EventSource('/api/events/stream');
    source.addEventListener('open', () => setConnection('live'));
    source.addEventListener('error', () => setConnection('reconnecting'));
    source.addEventListener('session', (raw) => {
      try {
        const payload = JSON.parse((raw as MessageEvent<string>).data) as StreamEnvelope;
        if (payload.type === 'session.created' && payload.session) {
          setSessions((current) => [payload.session!, ...current.filter((session) => session.id !== payload.session!.id)]);
          return;
        }
        const event = payload.event;
        const sessionId = typeof event?.sessionId === 'string' ? event.sessionId : undefined;
        const turnId = typeof event?.turnId === 'string' ? event.turnId : undefined;
        const createdAt = typeof event?.createdAt === 'string' ? event.createdAt : new Date().toISOString();
        if (!sessionId) return;
        setSessions((current) => current.map((session) => session.id === sessionId ? { ...session, updatedAt: createdAt } : session)
          .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)));
        if (selectedRef.current !== sessionId) return;
        // A tool status line lives only while a tool runs; anything else clears it.
        if (payload.type === 'agent.activity') {
          const phase = typeof event?.phase === 'string' ? event.phase : '';
          setActivity((current) => {
            if (phase !== 'tool') return current?.sessionId === sessionId ? undefined : current;
            const tool = typeof event?.label === 'string' ? event.label : '';
            return { sessionId, label: format(labelsRef.current.runningTool, { tool }) };
          });
          return;
        }
        setActivity((current) => (current?.sessionId === sessionId ? undefined : current));
        if (payload.type === 'turn.started' && turnId) {
          setMessages((current) => assignThinkingTurn(current, turnId));
        } else if (payload.type === 'user.message') {
          const textValue = typeof event?.text === 'string' ? event.text : '';
          const messageId = typeof event?.messageId === 'string' ? event.messageId : crypto.randomUUID();
          const messageTurnId = typeof event?.turnId === 'string' ? event.turnId : undefined;
          setMessages((current) => {
            const next = mergeMessages(current, [{ id: messageId, role: 'user', text: textValue, createdAt, messageId }]);
            return messageTurnId ? assignThinkingTurn(next, messageTurnId, messageId) : next;
          });
        } else if (payload.type === 'assistant.delta' && turnId) {
          const delta = typeof event?.delta === 'string' ? event.delta : '';
          const messageId = typeof event?.messageId === 'string' ? event.messageId : `stream:${turnId}`;
          setMessages((current) => applyAssistantDelta(current, turnId, messageId, delta, createdAt));
        } else if (payload.type === 'assistant.message' && turnId) {
          const textValue = typeof event?.text === 'string' ? event.text : '';
          const messageId = typeof event?.messageId === 'string' ? event.messageId : `turn:${turnId}`;
          setMessages((current) => settleAssistantMessage(current, { id: messageId, role: 'assistant', text: textValue, createdAt, turnId, messageId }, turnId));
        } else if (payload.type === 'turn.completed' && turnId) {
          const outputText = typeof event?.outputText === 'string' ? event.outputText : '';
          setMessages((current) => {
            // Every assistant message of this turn already has its own bubble. Keep
            // them instead of collapsing the turn into its final concatenation.
            if (hasAssistantTurn(current, turnId)) return finishTurn(current, turnId);
            if (!outputText) return removeThinkingMessage(current, turnId);
            return settleAssistantMessage(
              current,
              { id: `turn:${turnId}`, role: 'assistant', text: outputText, createdAt, turnId },
              turnId,
            );
          });
        } else if (payload.type === 'turn.failed' && turnId) {
          const code = typeof event?.code === 'string' ? event.code : '';
          setMessages((current) => mergeMessages(finishTurn(current, turnId), [
            { id: `notice:${turnId}`, role: 'notice', text: format(labelsRef.current.stopped, { code }), createdAt, turnId },
          ]));
        } else if (payload.type === 'turn.waiting' && turnId) {
          setMessages((current) => mergeMessages(finishTurn(current, turnId), [
            { id: `notice:${turnId}`, role: 'notice', text: labelsRef.current.needsAttention, createdAt, turnId },
          ]));
        }
      } catch {
        setConnection('reconnecting');
      }
    });
    return () => source.close();
  }, [state]);

  useEffect(() => {
    if (state !== 'ready' || !selectedId) return;
    let active = true;
    void request<{ messages: Message[] }>(`/api/sessions/${encodeURIComponent(selectedId)}/history`)
      .then((history) => { if (active) setMessages((current) => mergeMessages(history.messages, current)); })
      .catch(() => { if (active) setMessages([]); });
    return () => { active = false; };
  }, [selectedId, state]);

  const login = async (password: string) => {
    setState('loading');
    setLoginError(undefined);
    try {
      await request('/api/login', { method: 'POST', body: JSON.stringify({ password }) });
      await loadBootstrap();
    } catch (error) {
      setState('login');
      setLoginError(error instanceof Error ? error.message : labels.error);
    }
  };

  const openDraft = (spaceId?: string) => {
    setDraftTarget({ spaceId });
    setSelectedId(undefined);
    setMessages([]);
    setActivity(undefined);
    setDraft('');
  };

  const selectConversation = (sessionId: string) => {
    setDraftTarget(undefined);
    setMessages([]);
    setActivity(undefined);
    setSelectedId(sessionId);
  };

  const sendMessage = async () => {
    const textValue = draft.trim();
    const target = selectedId ? undefined : draftTarget;
    if (!textValue || !csrf || sending || (!selectedId && !target)) return;
    const idempotencyKey = crypto.randomUUID();
    const thinkingId = `thinking:${idempotencyKey}`;
    setMessages((current) => {
      const userStamp = nextStamp(current);
      const userMessage: Message = { id: idempotencyKey, role: 'user', text: textValue, createdAt: userStamp, messageId: idempotencyKey };
      const thinkingMessage: Message = {
        id: thinkingId, role: 'assistant', text: labels.thinking,
        createdAt: new Date(Date.parse(userStamp) + 1).toISOString(),
        thinking: true, pendingMessageId: idempotencyKey,
      };
      return mergeMessages(current, [userMessage, thinkingMessage]);
    });
    setDraft('');
    setSending(true);
    try {
      if (selectedId) {
        const response = await request<SessionMessageResponse>(`/api/sessions/${encodeURIComponent(selectedId)}/messages`, {
          method: 'POST', body: JSON.stringify({
            text: textValue,
            modelKey: modelKey || undefined,
            reasoningEffort: modelKey ? reasoningEffort : undefined,
            idempotencyKey,
          }),
        }, csrf);
        setMessages((current) => assignThinkingTurn(
          mergeMessages(current, [response.userMessage]), response.receipt.turnId, idempotencyKey,
        ));
      } else if (target) {
        const response = await request<SessionCreateResponse>('/api/sessions', {
          method: 'POST', body: JSON.stringify({
            text: textValue,
            spaceId: target.spaceId,
            modelKey: modelKey || undefined,
            reasoningEffort: modelKey ? reasoningEffort : undefined,
            idempotencyKey,
          }),
        }, csrf);
        setSessions((current) => [response.session, ...current.filter((session) => session.id !== response.session.id)]);
        setMessages((current) => mergeMessages(current, [response.userMessage]));
        setSelectedId(response.session.id);
        setDraftTarget(undefined);
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : labels.error;
      setMessages((current) => mergeMessages(current.filter((message) => message.id !== thinkingId), [
        { id: `notice:${idempotencyKey}`, role: 'notice', text: detail, createdAt: new Date().toISOString() },
      ]));
    } finally {
      setSending(false);
    }
  };

  const selected = useMemo(() => sessions.find((session) => session.id === selectedId), [sessions, selectedId]);

  if (state !== 'ready' || !bootstrap) {
    return <Login labels={labels} onLogin={login} busy={state === 'loading'} error={loginError} />;
  }

  const draftSpace = draftTarget?.spaceId ? bootstrap.spaces.find((space) => space.id === draftTarget.spaceId) : undefined;
  const hasConversation = !!selected || !!draftTarget;

  return <div className="app">
    <Sidebar labels={labels} spaces={bootstrap.spaces} sessions={sessions} selectedId={selectedId}
      onSelect={selectConversation} onCreate={openDraft} />
    <main className="main">
      {hasConversation ? <>
        <header className="main-head"><Bot size={18} /><div className="main-title"><h1>{selected?.title ?? labels.newConversation}</h1><p>{selected ? (selected.placement === 'space' ? selected.spaceName : labels.plainChat) : labels.firstMessageTitle}</p></div>
          {draftTarget && <label className="draft-location"><span>{labels.location}</span><div className="select-wrap"><select value={draftTarget.spaceId ?? ''} onChange={(event) => setDraftTarget({ spaceId: event.target.value || undefined })}><option value="">{labels.plainChat}</option>{bootstrap.spaces.map((space) => <option value={space.id} key={space.id}>{space.name}</option>)}</select><ChevronDown size={14} /></div></label>}
          <span className={`connection${connection === 'reconnecting' ? ' waiting' : ''}`}><i />{connection === 'live' ? labels.connected : labels.reconnecting}</span>
        </header>
        <section className="messages"><div className="message-list">
          {!selected && <div className="draft-intro"><Sparkles size={18} /><span>{draftSpace ? format(labels.createInSpace, { space: draftSpace.name }) : labels.newChat}</span></div>}
          {messages.map((message) => <ChatMessage key={message.id} message={message} locale={locale} />)}
          {activity && <div className="activity-row" aria-live="polite"><LoaderCircle className="spin" size={13} />{activity.label}</div>}
          <div ref={messageEndRef} />
        </div></section>
        <Composer key={selected?.id ?? `draft:${draftTarget?.spaceId ?? 'chat'}`} labels={labels} locale={locale} models={bootstrap.models} modelKey={modelKey} reasoningEffort={reasoningEffort}
          onModelChange={setModelKey} onReasoningChange={setReasoningEffort} value={draft} onValueChange={setDraft} onSend={() => void sendMessage()} sending={sending} autoFocus={!selected} />
      </> : <section className="empty-main"><div className="empty-card"><div className="brand-mark"><Sparkles size={22} /></div><h2>{labels.selectConversation}</h2><p>{labels.selectHint}</p><button className="button primary" type="button" onClick={() => openDraft()}><CirclePlus size={16} />{labels.startChat}</button></div></section>}
    </main>
  </div>;
}

createRoot(document.getElementById('root')!).render(<App />);
