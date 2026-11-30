import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  nativeImage,
  shell,
  Tray,
  type MenuItemConstructorOptions,
} from 'electron';

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let serverHandle: { port: number; close: () => Promise<void> } | null = null;
let serverClosing = false;

function resolveIconPath(): string {
  const candidates = [
    path.join(__dirname, '..', 'dist', 'pwa-512x512.png'),
    path.join(__dirname, '..', 'dist', 'pwa-192x192.png'),
    path.join(__dirname, '..', 'public', 'pwa-512x512.png'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return '';
}

function getDataDirectory(): string {
  return path.join(app.getPath('userData'), 'data');
}

async function startEmbeddedBackend(): Promise<number> {
  if (serverHandle) return serverHandle.port;

  const dataDir = getDataDirectory();
  const staticDir = path.join(__dirname, '..', 'dist');
  fs.mkdirSync(dataDir, { recursive: true });

  process.env.BEACON_EMBEDDED = '1';
  process.env.NODE_ENV = 'production';
  process.env.BEACON_DATA_DIR = dataDir;
  process.env.BEACON_STATIC_DIR = staticDir;

  const serverEntryUrl = pathToFileURL(path.join(__dirname, 'server.mjs')).href;
  const serverModule = (await import(serverEntryUrl)) as {
    startServer: (opts: {
      port: number;
      host: string;
      staticDir: string;
      isDesktop: boolean;
    }) => Promise<{ port: number; close: () => Promise<void> }>;
  };

  serverHandle = await serverModule.startServer({
    host: '127.0.0.1',
    port: 0,
    staticDir,
    isDesktop: true,
  });

  return serverHandle.port;
}

function createAppMenu(dataDir: string): void {
  const isMac = process.platform === 'darwin';
  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' as const },
              { type: 'separator' as const },
              { role: 'hide' as const },
              { role: 'hideOthers' as const },
              { role: 'unhide' as const },
              { type: 'separator' as const },
              { role: 'quit' as const },
            ],
          },
        ]
      : []),
    {
      label: '文件',
      submenu: [
        {
          label: '打开本地数据目录',
          click: () => {
            void shell.openPath(dataDir);
          },
        },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit', label: '退出 BeaconDesk' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { role: 'reload', label: '刷新页面' },
        { role: 'forceReload', label: '强制刷新' },
        { role: 'toggleDevTools', label: '开发者工具' },
        { type: 'separator' },
        { role: 'resetZoom', label: '重置缩放' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '切换全屏' },
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createTray(dataDir: string): void {
  const iconPath = resolveIconPath();
  if (!iconPath) return;

  const img = nativeImage.createFromPath(iconPath).resize({ width: 18, height: 18 });
  tray = new Tray(img);
  tray.setToolTip('BeaconDesk · 灯塔情报台');

  const menu = Menu.buildFromTemplate([
    {
      label: '显示主窗口',
      click: () => {
        if (mainWindow) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.show();
          mainWindow.focus();
        }
      },
    },
    {
      label: '打开本地数据库目录',
      click: () => {
        void shell.openPath(dataDir);
      },
    },
    { type: 'separator' },
    {
      label: '退出',
      click: () => {
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(menu);
  tray.on('double-click', () => {
    if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

async function createMainWindow(): Promise<void> {
  const port = await startEmbeddedBackend();
  const baseUrl = `http://127.0.0.1:${port}`;
  const iconPath = resolveIconPath();

  mainWindow = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 960,
    minHeight: 640,
    title: 'BeaconDesk · 灯塔情报台',
    icon: iconPath || undefined,
    backgroundColor: '#FAFAF8',
    autoHideMenuBar: process.platform !== 'darwin',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      if (!url.startsWith(baseUrl)) {
        void shell.openExternal(url);
        return { action: 'deny' };
      }
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    if (!targetUrl.startsWith(baseUrl)) {
      event.preventDefault();
      if (targetUrl.startsWith('https://') || targetUrl.startsWith('http://')) {
        void shell.openExternal(targetUrl);
      }
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  await mainWindow.loadURL(baseUrl);
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    const dataDir = getDataDirectory();
    createAppMenu(dataDir);
    createTray(dataDir);

    try {
      await createMainWindow();
    } catch (err) {
      dialog.showErrorBox(
        'BeaconDesk 启动失败',
        err instanceof Error ? err.message : String(err)
      );
      app.quit();
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        void createMainWindow();
      }
    });
  });

  app.on('before-quit', async (event) => {
    if (serverClosing || !serverHandle) return;
    event.preventDefault();
    serverClosing = true;
    try {
      await serverHandle.close();
    } finally {
      serverHandle = null;
      app.quit();
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
