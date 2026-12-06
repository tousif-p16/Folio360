import React from 'react';

export const ResumeThumbnailMini: React.FC<{
  title: string;
  targetRole?: string | null;
  templateKey: string;
}> = ({ title, targetRole, templateKey }) => {
  const isSplit = templateKey === 'modern_split';
  return (
    <div className="relative h-36 w-full overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-white p-3 text-[#111827] shadow-2xs select-none">
      {isSplit ? (
        <div className="flex h-full gap-2">
          <div className="w-[30%] rounded-xs bg-slate-900 p-1.5 space-y-1">
            <div className="h-2 w-4/5 rounded-xs bg-white/80" />
            <div className="h-1 w-3/5 bg-white/40" />
            <div className="pt-2 space-y-1">
              <div className="h-1 w-full bg-white/30" />
              <div className="h-1 w-4/5 bg-white/30" />
            </div>
          </div>
          <div className="flex-1 space-y-1.5">
            <div className="text-[9px] font-bold truncate">{title}</div>
            {targetRole && <div className="text-[7px] text-slate-500 truncate">{targetRole}</div>}
            <div className="h-1 w-2/5 bg-slate-800" />
            <div className="h-1 w-full bg-slate-200" />
            <div className="h-1 w-5/6 bg-slate-200" />
            <div className="h-1 w-1/2 bg-slate-800 pt-1" />
            <div className="h-1 w-full bg-slate-200" />
          </div>
        </div>
      ) : (
        <div className="space-y-1.5">
          <div className="border-b border-neutral-300 pb-1.5 text-center">
            <div className="truncate text-[9.5px] font-bold uppercase tracking-wide">
              {title}
            </div>
            <div className="truncate text-[7px] text-neutral-500">
              {targetRole || 'ATS Standard Document'}
            </div>
          </div>
          <div className="space-y-1">
            <div className="h-1 w-1/3 bg-neutral-800" />
            <div className="h-1 w-full bg-neutral-200" />
            <div className="h-1 w-5/6 bg-neutral-200" />
          </div>
          <div className="space-y-1 pt-1">
            <div className="h-1 w-2/5 bg-neutral-800" />
            <div className="h-1 w-full bg-neutral-200" />
            <div className="h-1 w-3/4 bg-neutral-200" />
          </div>
        </div>
      )}
    </div>
  );
};
