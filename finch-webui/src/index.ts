import type * as finch from 'finch';
import { WebUiAuth } from './auth.js';
import { WebUiServer } from './server.js';
import { TranscriptStore } from './store.js';

const PORT_STORAGE_KEY = 'webui.port';
const DEFAULT_PORT = 47652;

function isPort(value: number): boolean {
  return Number.isInteger(value) && value >= 1024 && value <= 65535;
}

async function loadPort(ctx: finch.MiniToolContext): Promise<number> {
  const saved = await ctx.storage.get<unknown>(PORT_STORAGE_KEY);
  return typeof saved === 'number' && isPort(saved) ? saved : DEFAULT_PORT;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error';
}

export function activate(ctx: finch.MiniToolContext): void {
  const auth = new WebUiAuth(ctx.secrets);
  const transcripts = new TranscriptStore(ctx.storage);
  const server = new WebUiServer(ctx, auth, transcripts);
  let menuHandle: (finch.Disposable & { notifyUpdate(): void }) | undefined;

  const configure = async (): Promise<boolean> => {
    const [port, passwordConfigured] = await Promise.all([loadPort(ctx), auth.hasPassword()]);
    const result = await ctx.ui.showModalDialog({
      title: ctx.i18n.t('dialog.configureTitle'),
      message: ctx.i18n.t('dialog.configureDescription'),
      actions: [
        { id: 'cancel', label: ctx.i18n.t('dialog.cancel') },
        { id: 'save', label: ctx.i18n.t('dialog.save'), variant: 'primary' },
      ],
      fields: [
        {
          key: 'port',
          label: ctx.i18n.t('dialog.port'),
          description: ctx.i18n.t('dialog.portDescription'),
          type: 'number',
          default: port,
          required: true,
        },
        {
          key: 'password',
          label: ctx.i18n.t('dialog.password'),
          description: ctx.i18n.t('dialog.passwordDescription'),
          type: 'password',
          secret: true,
          required: !passwordConfigured,
        },
        {
          key: 'confirmPassword',
          label: ctx.i18n.t('dialog.confirmPassword'),
          type: 'password',
          secret: true,
          required: !passwordConfigured,
        },
      ],
    });
    if (result.action !== 'save') return false;

    const nextPort = Number(result.values?.port);
    const password = String(result.values?.password ?? '');
    const confirmation = String(result.values?.confirmPassword ?? '');
    if (!isPort(nextPort)) {
      ctx.ui.notify(ctx.i18n.t('dialog.invalidPort'), 'error');
      return false;
    }
    if ((password || confirmation) && password !== confirmation) {
      ctx.ui.notify(ctx.i18n.t('dialog.passwordMismatch'), 'error');
      return false;
    }
    if (password && password.length < 8) {
      ctx.ui.notify(ctx.i18n.t('dialog.passwordTooShort'), 'error');
      return false;
    }
    if (!passwordConfigured && !password) {
      ctx.ui.notify(ctx.i18n.t('dialog.passwordRequired'), 'error');
      return false;
    }

    try {
      if (password) await auth.setPassword(password);
      const snapshot = server.snapshot();
      if (snapshot.running && snapshot.port !== nextPort) await server.restart(nextPort);
      await ctx.storage.set(PORT_STORAGE_KEY, nextPort);
      ctx.ui.notify(ctx.i18n.t('notice.configured'), 'info');
      menuHandle?.notifyUpdate();
      return true;
    } catch (error) {
      ctx.ui.notify(ctx.i18n.t('notice.failed', { message: message(error) }), 'error');
      return false;
    }
  };

  ctx.subscriptions.push({ dispose: () => void server.stop() });
  menuHandle = ctx.settingsMenu.register({
    async getMenu() {
      const [port, passwordConfigured] = await Promise.all([loadPort(ctx), auth.hasPassword()]);
      const snapshot = server.snapshot();
      return [
        {
          id: 'status',
          label: ctx.i18n.t('menu.status'),
          description: snapshot.running && snapshot.url
            ? ctx.i18n.t('menu.running', { url: snapshot.url })
            : ctx.i18n.t('menu.stopped'),
          iconName: snapshot.running ? 'toggle-right' : 'toggle-left',
          disabled: true,
        },
        {
          id: 'configure',
          label: ctx.i18n.t('menu.configure'),
          description: ctx.i18n.t('menu.configured', {
            port,
            password: passwordConfigured ? ctx.i18n.t('menu.passwordSet') : ctx.i18n.t('menu.passwordMissing'),
          }),
          iconName: 'settings',
        },
        {
          id: snapshot.running ? 'stop' : 'start',
          label: snapshot.running ? ctx.i18n.t('menu.stop') : ctx.i18n.t('menu.start'),
          description: snapshot.running ? ctx.i18n.t('menu.stopHint') : ctx.i18n.t('menu.startHint'),
          iconName: snapshot.running ? 'toggle-left' : 'toggle-right',
        },
      ];
    },
    async execute(_context, itemId) {
      if (itemId === 'configure') {
        await configure();
        return;
      }
      if (itemId === 'stop') {
        await server.stop();
        ctx.ui.notify(ctx.i18n.t('notice.stopped'), 'info');
        menuHandle?.notifyUpdate();
        return;
      }
      if (itemId !== 'start') return;
      if (!(await auth.hasPassword())) {
        await configure();
        return;
      }
      try {
        const snapshot = await server.start(await loadPort(ctx));
        ctx.ui.notify(ctx.i18n.t('notice.started', { url: snapshot.url ?? '' }), 'info');
      } catch (error) {
        ctx.ui.notify(ctx.i18n.t('notice.failed', { message: message(error) }), 'error');
      }
      menuHandle?.notifyUpdate();
    },
  });
  ctx.subscriptions.push(menuHandle);
}

export { WebUiAuth } from './auth.js';
export { WebUiServer } from './server.js';
export { TranscriptStore } from './store.js';
