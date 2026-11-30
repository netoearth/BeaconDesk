import React, { useState } from 'react';
import { Check, X } from 'lucide-react';
import type { InterestProfile } from '../core/types';
import { apiRequest } from '../utils/api';

interface OnboardingModalProps {
  open: boolean;
  profile: InterestProfile;
  onComplete: () => Promise<void>;
  onSkip: () => void;
}

const STARTER_TOPICS = [
  'AI Agent',
  'LLM 推理',
  'RAG 检索',
  '开源模型',
  'IT/系统架构',
  '美联储',
  '美股/科技股',
  '网络安全',
  '产品/设计',
  'MCP 协议',
];

export const OnboardingModal: React.FC<OnboardingModalProps> = ({
  open,
  profile,
  onComplete,
  onSkip,
}) => {
  const [selectedTopics, setSelectedTopics] = useState<string[]>(
    profile.trackedTopics.length > 0 ? profile.trackedTopics : ['AI Agent', '美联储', '网络安全']
  );
  const [digestTime, setDigestTime] = useState('08:00');
  const [saving, setSaving] = useState(false);

  if (!open) return null;

  const toggleTopic = (topic: string) => {
    setSelectedTopics((prev) =>
      prev.includes(topic) ? prev.filter((t) => t !== topic) : [...prev, topic]
    );
  };

  const handleFinish = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest('/api/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          appSettings: { digestTime, onboardingCompleted: true },
          interestProfile: { trackedTopics: selectedTopics },
        }),
      });
      await onComplete();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="初始化灯塔情报台"
    >
      <div className="w-full max-w-lg rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#181B1F] p-6 shadow-2xl space-y-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-neutral-900 dark:text-neutral-100">
              配置你的灯塔情报台
            </h2>
            <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-1">
              选择长期追踪主题与每日简报时间，系统将自动聚合多源内容并过滤低价值噪音。
            </p>
          </div>
          <button
            type="button"
            onClick={onSkip}
            aria-label="跳过引导"
            className="p-1 text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleFinish} className="space-y-5">
          <div className="space-y-2">
            <div className="text-xs font-semibold text-neutral-800 dark:text-neutral-200">
              1. 选择 3–8 个你最关注的主题（将用于推荐打分加权）
            </div>
            <div className="flex flex-wrap gap-2">
              {STARTER_TOPICS.map((t) => {
                const active = selectedTopics.includes(t);
                return (
                  <button
                    key={t}
                    type="button"
                    onClick={() => toggleTopic(t)}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                      active
                        ? 'border-teal-700 bg-teal-700 text-white'
                        : 'border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 text-neutral-700 dark:text-neutral-300'
                    }`}
                  >
                    {active && <Check className="h-3 w-3" aria-hidden="true" />}
                    {t}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="onboard-digest-time" className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200">
              2. 设定每日简报推送时间
            </label>
            <input
              id="onboard-digest-time"
              type="time"
              value={digestTime}
              onChange={(e) => setDigestTime(e.target.value)}
              className="rounded-lg border border-neutral-200 dark:border-neutral-700 bg-[#FAFAF8] dark:bg-neutral-900 px-3 py-2 text-sm tabular-nums text-neutral-900 dark:text-neutral-100"
            />
          </div>

          <div className="rounded-lg border border-neutral-200 dark:border-neutral-800 bg-[#FAFAF8] dark:bg-neutral-900/50 p-3 text-xs text-neutral-600 dark:text-neutral-400">
            已预置 Hacker News、Lex Fridman YouTube、FT Tech、Email Newsletter、Feedly、X 与 Telegram 7 个示范源，进入后可随时增删或一键同步。
          </div>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onSkip}
              className="rounded-lg border border-neutral-200 dark:border-neutral-700 px-4 py-2 text-xs font-medium text-neutral-700 dark:text-neutral-200"
            >
              跳过
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-teal-700 px-5 py-2 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-50"
            >
              {saving ? '保存中...' : '进入今日 Inbox'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
