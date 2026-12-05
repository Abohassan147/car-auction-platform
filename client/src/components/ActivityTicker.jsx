import React from 'react';
import { useTranslation } from 'react-i18next';

export default function ActivityTicker({ items = [] }) {
  const { t } = useTranslation();
  if (!items.length) {
    return (
      <div className="rounded-xl border border-white/10 bg-slate-900/60 p-4 text-sm text-muted-foreground">
        {t('home.activityEmpty')}
      </div>
    );
  }
  return (
    <div className="rounded-xl border border-white/10 bg-slate-900/60 p-4 space-y-2 max-h-64 overflow-auto min-w-0">
      {items.map((item, idx) => (
        <div key={item.id || idx} className="flex items-center justify-between gap-3 text-sm text-slate-100 min-w-0">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <span className={`w-2 h-2 rounded-full shrink-0 ${item.status === 'live' ? 'bg-emerald-400 animate-pulse' : 'bg-slate-400'}`} />
            <div className="min-w-0 overflow-hidden">
              <div className="font-semibold break-words truncate">{item.title}</div>
              <div className="text-xs text-muted-foreground break-words truncate">{item.message}</div>
            </div>
          </div>
          <div className="text-xs text-muted-foreground shrink-0">{item.timeLabel}</div>
        </div>
      ))}
    </div>
  );
}
