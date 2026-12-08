import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import {
  experimental_Icon as Icon,
  experimental_ProviderIcon as ProviderIcon,
} from "@get-bb/plugin-sdk/app";
import type { KnownProvider } from "../contract";
import { reorderIds } from "../provider-order";
import { cn } from "@/lib/utils";

function GripHandleIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 12 16"
      fill="currentColor"
      aria-hidden="true"
      className={className}
    >
      <circle cx="4" cy="3.5" r="1.15" />
      <circle cx="8" cy="3.5" r="1.15" />
      <circle cx="4" cy="8" r="1.15" />
      <circle cx="8" cy="8" r="1.15" />
      <circle cx="4" cy="12.5" r="1.15" />
      <circle cx="8" cy="12.5" r="1.15" />
    </svg>
  );
}

interface DragState {
  fromIndex: number;
  overIndex: number;
}

export function ProviderDragList({
  providers,
  hiddenSet,
  disabled,
  variant = "compact",
  onToggleVisibility,
  onReorder,
}: {
  providers: KnownProvider[];
  hiddenSet: ReadonlySet<string>;
  disabled?: boolean;
  variant?: "compact" | "settings";
  onToggleVisibility: (providerId: string, nextVisible: boolean) => void;
  onReorder: (orderedIds: string[]) => void;
}) {
  const [drag, setDrag] = useState<DragState | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const rowEls = useRef<Array<HTMLDivElement | null>>([]);
  const providersRef = useRef(providers);
  providersRef.current = providers;
  const onReorderRef = useRef(onReorder);
  onReorderRef.current = onReorder;

  const commitDrag = useCallback((current: DragState | null) => {
    dragRef.current = null;
    setDrag(null);
    if (!current || current.fromIndex === current.overIndex) return;
    const ids = providersRef.current.map((p) => p.id);
    const nextOrder = reorderIds(ids, current.fromIndex, current.overIndex);
    onReorderRef.current(nextOrder);
  }, []);

  useEffect(() => {
    if (!drag) return;

    const handlePointerMove = (e: globalThis.PointerEvent) => {
      const current = dragRef.current;
      if (!current) return;
      const count = providersRef.current.length;
      if (count <= 1) return;

      let targetIndex = current.fromIndex;
      for (let i = 0; i < count; i++) {
        const el = rowEls.current[i];
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        const midY = rect.top + rect.height / 2;
        if (e.clientY < midY) {
          targetIndex = i;
          break;
        }
        targetIndex = i;
      }

      if (targetIndex !== current.overIndex) {
        const next = { fromIndex: current.fromIndex, overIndex: targetIndex };
        dragRef.current = next;
        setDrag(next);
      }
    };

    const handlePointerUp = () => {
      commitDrag(dragRef.current);
    };

    const handleKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        dragRef.current = null;
        setDrag(null);
      }
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerUp);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerUp);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [drag !== null, commitDrag]);

  const startDrag = useCallback(
    (index: number, e: PointerEvent<HTMLButtonElement>) => {
      if (disabled || providers.length <= 1 || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const initial: DragState = { fromIndex: index, overIndex: index };
      dragRef.current = initial;
      setDrag(initial);
    },
    [disabled, providers.length],
  );

  const handleKeyReorder = useCallback(
    (index: number, e: KeyboardEvent<HTMLButtonElement>) => {
      if (disabled || providers.length <= 1) return;
      if (e.key === "ArrowUp" && index > 0) {
        e.preventDefault();
        onReorder(
          reorderIds(
            providers.map((p) => p.id),
            index,
            index - 1,
          ),
        );
      } else if (e.key === "ArrowDown" && index < providers.length - 1) {
        e.preventDefault();
        onReorder(
          reorderIds(
            providers.map((p) => p.id),
            index,
            index + 1,
          ),
        );
      }
    },
    [disabled, providers, onReorder],
  );

  const isDragging = drag !== null;
  const canReorder = providers.length > 1;

  if (variant === "settings") {
    return (
      <div className={cn("divide-y divide-border", isDragging && "select-none")}>
        {providers.map((provider, index) => {
          const visible = !hiddenSet.has(provider.id);
          const isDraggedRow = drag?.fromIndex === index;
          const showDropBefore =
            drag !== null &&
            drag.overIndex === index &&
            drag.fromIndex > index;
          const showDropAfter =
            drag !== null &&
            drag.overIndex === index &&
            drag.fromIndex < index;

          return (
            <div
              key={provider.id}
              ref={(el) => {
                rowEls.current[index] = el;
              }}
              className={cn(
                "relative flex items-center justify-between gap-3 px-4 py-3 transition-opacity",
                isDraggedRow && "bg-accent/50 opacity-60",
              )}
            >
              {showDropBefore ? (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-3 top-0 h-0.5 rounded-full bg-primary"
                />
              ) : null}
              <div className="flex min-w-0 items-center gap-2.5">
                {canReorder ? (
                  <button
                    type="button"
                    disabled={disabled}
                    aria-label={`Drag to reorder ${provider.displayName}`}
                    title="Drag or use arrow keys to reorder"
                    onPointerDown={(e) => startDrag(index, e)}
                    onKeyDown={(e) => handleKeyReorder(index, e)}
                    className="uh-drag-handle flex size-6 shrink-0 cursor-grab items-center justify-center rounded text-muted-foreground/60 active:cursor-grabbing focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <GripHandleIcon className="size-3.5" />
                  </button>
                ) : null}
                <ProviderIcon
                  providerKind="agent"
                  provider={{
                    id: provider.id,
                    logoUrl: provider.logoUrl,
                    icon: provider.icon,
                    strings: provider.iconTint
                      ? { iconTint: provider.iconTint }
                      : undefined,
                  }}
                  fallback="Bot"
                  className="size-4 shrink-0"
                />
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-foreground">
                    {provider.displayName}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {provider.id}
                  </p>
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={visible}
                aria-label={`Show ${provider.displayName}`}
                disabled={disabled}
                onClick={() => onToggleVisibility(provider.id, !visible)}
                className={cn(
                  "relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
                  visible ? "bg-primary" : "bg-muted-foreground/30",
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "pointer-events-none block size-4 rounded-full bg-background shadow-sm transition-transform",
                    visible ? "translate-x-4.5" : "translate-x-0.5",
                  )}
                />
              </button>
              {showDropAfter ? (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-3 bottom-0 h-0.5 rounded-full bg-primary"
                />
              ) : null}
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div className={cn("space-y-0.5", isDragging && "select-none")}>
      {providers.map((provider, index) => {
        const visible = !hiddenSet.has(provider.id);
        const isDraggedRow = drag?.fromIndex === index;
        const showDropBefore =
          drag !== null && drag.overIndex === index && drag.fromIndex > index;
        const showDropAfter =
          drag !== null && drag.overIndex === index && drag.fromIndex < index;

        return (
          <div
            key={provider.id}
            ref={(el) => {
              rowEls.current[index] = el;
            }}
            className={cn(
              "uh-row-hover relative flex items-center gap-1 rounded-md px-1 py-1 text-xs transition-opacity",
              isDraggedRow && "bg-accent/60 opacity-60",
            )}
          >
            {showDropBefore ? (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-1 top-0 h-0.5 rounded-full bg-primary"
              />
            ) : null}

            {canReorder ? (
              <button
                type="button"
                disabled={disabled}
                aria-label={`Drag to reorder ${provider.displayName}`}
                title="Drag or use arrow keys to reorder"
                onPointerDown={(e) => startDrag(index, e)}
                onKeyDown={(e) => handleKeyReorder(index, e)}
                className="uh-drag-handle flex size-5 shrink-0 cursor-grab items-center justify-center rounded text-muted-foreground/55 active:cursor-grabbing focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-40"
              >
                <GripHandleIcon className="size-3" />
              </button>
            ) : null}

            <button
              type="button"
              disabled={disabled}
              onClick={() => onToggleVisibility(provider.id, !visible)}
              className="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 rounded py-0.5 pr-0.5 text-left outline-none disabled:opacity-50"
            >
              <span className="flex min-w-0 items-center gap-2">
                <ProviderIcon
                  providerKind="agent"
                  provider={{
                    id: provider.id,
                    logoUrl: provider.logoUrl,
                    icon: provider.icon,
                    strings: provider.iconTint
                      ? { iconTint: provider.iconTint }
                      : undefined,
                  }}
                  fallback="Bot"
                  className="size-3.5 shrink-0"
                />
                <span className="truncate text-foreground">
                  {provider.displayName}
                </span>
              </span>
              <span
                aria-hidden="true"
                className={cn(
                  "flex size-4 shrink-0 items-center justify-center rounded border",
                  visible
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-transparent",
                )}
              >
                {visible ? <Icon name="Check" className="size-3" /> : null}
              </span>
            </button>

            {showDropAfter ? (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-1 bottom-0 h-0.5 rounded-full bg-primary"
              />
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
