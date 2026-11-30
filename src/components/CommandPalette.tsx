import React, { useEffect, useState } from 'react';
import { Command, Search, X } from 'lucide-react';

export type NavSection =
  | 'inbox'
  | 'categories'
  | 'sources'
  | 'search'
  | 'digest'
  | 'status'
  | 'settings';

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onNavigate: (section: NavSection) => void;
  onQuickSyncAll: () => void;
  onGenerateDigest: () => void;
  onToggleTheme: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  onClose,
  onNavigate,
  onQuickSyncAll,
  onGenerateDigest,
  onToggleTheme,
}) => {
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (open) setQuery('');
  }, [open]);

  if (!open) return null;

  const commands = [
    { id: 'go-inbox', label: '跳转到 今日 Inbox', shortcut: 'G I', run: () => onNavigate('inbox') },
    { id: 'go-categories', label: '跳转到 分类与追踪主题', shortcut: '', run: () => onNavigate('categories') },
    { id: 'go-sources', label: '跳转到 信息源管理', shortcut: '', run: () => onNavigate('sources') },
    { id: 'go-search', label: '跳转到 搜索与知识库问答', shortcut: '/', run: () => onNavigate('search') },
    { id: 'go-digest', label: '跳转到 每日简报', shortcut: '', run: () => onNavigate('digest') },
    { id: 'go-status', label: '跳转到 运行状态与队列', shortcut: '', run: () => onNavigate('status') },
    { id: 'go-settings', label: '跳转到 系统设置', shortcut: '', run: () => onNavigate('settings') },
    { id: 'act-sync', label: '立即同步全部启用信息源', shortcut: '', run: onQuickSyncAll },
    { id: 'act-digest', label: '立即生成今日情报简报', shortcut: '', run: onGenerateDigest },
    { id: 'act-theme', label: '切换 浅色 / 深色主题', shortcut: '', run: onToggleTheme },
  ];

  const filtered = commands.filter((c) =>
    c.label.toLowerCase().includes(query.trim().toLowerCase())
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-20 bg-black/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="命令面板"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 px-4 py-3 border-b border-neutral-200 dark:border-neutral-800">
          <Search className="h-4 w-4 text-neutral-400 shrink-0" aria-hidden="true" />
          <label htmlFor="cmd-palette-input" className="sr-only">
            输入命令或页面名称
          </label>
          <input
            id="cmd-palette-input"
            autoFocus
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="输入命令或页面名称..."
            className="flex-1 bg-transparent text-sm text-neutral-900 dark:text-neutral-100 focus:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭命令面板"
            className="p-1 text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="max-h-72 overflow-y-auto py-1.5">
          {filtered.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-neutral-500">
              未找到匹配的命令
            </div>
          ) : (
            filtered.map((cmd) => (
              <button
                key={cmd.id}
                type="button"
                onClick={() => {
                  cmd.run();
                  onClose();
                }}
                className="w-full flex items-center justify-between px-4 py-2.5 text-left text-sm text-neutral-800 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors"
              >
                <span className="flex items-center gap-2">
                  <Command className="h-3.5 w-3.5 text-neutral-400" aria-hidden="true" />
                  {cmd.label}
                </span>
                {cmd.shortcut && (
                  <kbd className="text-[11px] font-mono text-neutral-400">{cmd.shortcut}</kbd>
                )}
              </button>
            ))
          )}
        </div>

        <div className="px-4 py-2 border-t border-neutral-100 dark:border-neutral-800 text-[11px] text-neutral-500 dark:text-neutral-400 flex flex-wrap gap-x-3 gap-y-1">
          <span>J/K 上下条</span>
          <span>Enter 打开</span>
          <span>M 已读</span>
          <span>S 收藏</span>
          <span>H 隐藏</span>
          <span>/ 搜索</span>
        </div>
      </div>
    </div>
  );
};
