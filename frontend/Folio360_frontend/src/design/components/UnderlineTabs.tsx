export interface UnderlineTabItem<T extends string = string> {
  key: T;
  label: string;
}

interface UnderlineTabsProps<T extends string> {
  items: UnderlineTabItem<T>[];
  activeKey: T;
  onChange: (key: T) => void;
  className?: string;
}

export function UnderlineTabs<T extends string>({
  items,
  activeKey,
  onChange,
  className = '',
}: UnderlineTabsProps<T>) {
  return (
    <div
      role="tablist"
      className={`f360-scroll-x flex items-center gap-5 sm:gap-7 border-b border-[var(--border-subtle)] overflow-x-auto overflow-y-hidden ${className}`}
    >
      {items.map((item) => {
        const isActive = item.key === activeKey;
        return (
          <button
            key={item.key}
            role="tab"
            type="button"
            aria-selected={isActive}
            onClick={() => onChange(item.key)}
            className={`relative min-h-[42px] pb-3 pt-1 text-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              isActive
                ? 'font-medium text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            {item.label}
            {isActive && (
              <span className="absolute inset-x-0 bottom-0 h-[1.5px] bg-[var(--text-primary)]" />
            )}
          </button>
        );
      })}
    </div>
  );
}
