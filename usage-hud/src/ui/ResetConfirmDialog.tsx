import { useState } from "react";
import * as AlertDialog from "@radix-ui/react-alert-dialog";
import { toast } from "sonner";
import {
  experimental_Icon as Icon,
  experimental_ProviderIcon as ProviderIcon,
} from "@get-bb/plugin-sdk/app";
import type {
  ProviderEntry,
  RedeemResetResult,
  ResetCredit,
} from "../contract";
import { usePortalScopeProps } from "@/lib/portal-scope";
import { cn } from "@/lib/utils";
import { formatResetExpiryLong, isExpiringSoon } from "./format";

export interface PendingResetAction {
  entry: ProviderEntry;
  reset: ResetCredit;
}

export function ResetConfirmDialog({
  pending,
  onClose,
  onConfirm,
}: {
  pending: PendingResetAction | null;
  onClose: () => void;
  onConfirm: (
    providerId: string,
    resetId: string,
  ) => Promise<RedeemResetResult>;
}) {
  const portalProps = usePortalScopeProps();
  const [submitting, setSubmitting] = useState(false);

  const handleConfirm = async () => {
    if (!pending || submitting) return;
    setSubmitting(true);
    try {
      const result = await onConfirm(
        pending.entry.providerId,
        pending.reset.id,
      );
      if (result.ok) {
        toast.success(`${pending.entry.displayName}: ${result.message}`);
        onClose();
      } else {
        toast.error(result.message);
      }
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Could not apply limit reset.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const reset = pending?.reset ?? null;
  const entry = pending?.entry ?? null;
  const expiryLong = reset ? formatResetExpiryLong(reset.expiresAt) : null;
  const expiringSoon = reset ? isExpiringSoon(reset.expiresAt) : false;

  return (
    <AlertDialog.Root
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open && !submitting) {
          onClose();
        }
      }}
    >
      <AlertDialog.Portal>
        <AlertDialog.Overlay
          {...portalProps}
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[1px]"
        />
        <AlertDialog.Content
          {...portalProps}
          className="fixed left-1/2 top-1/2 z-50 w-[min(92vw,24rem)] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border bg-popover p-4 text-popover-foreground shadow-xl outline-none"
        >
          {entry && reset ? (
            <div className="space-y-3">
              <div className="flex items-start gap-2.5">
                <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg border border-border bg-muted/50">
                  <ProviderIcon
                    providerKind="agent"
                    provider={{
                      id: entry.providerId,
                      logoUrl: entry.logoUrl,
                      icon: entry.icon,
                      strings: entry.iconTint
                        ? { iconTint: entry.iconTint }
                        : undefined,
                    }}
                    fallback="Bot"
                    className="size-4"
                  />
                </span>
                <div className="min-w-0 flex-1">
                  <AlertDialog.Title className="text-sm font-semibold leading-snug text-foreground">
                    Use {reset.label}?
                  </AlertDialog.Title>
                  <p className="truncate text-xs text-muted-foreground">
                    {entry.displayName}
                    {entry.accountLabel ? ` · ${entry.accountLabel}` : ""}
                  </p>
                </div>
              </div>

              <AlertDialog.Description asChild>
                <div className="space-y-2.5 text-xs text-muted-foreground">
                  {reset.description ? (
                    <p className="leading-relaxed text-foreground/90">
                      {reset.description}
                    </p>
                  ) : null}

                  <div className="space-y-1.5 rounded-lg border border-border bg-muted/30 p-2.5">
                    {reset.clears.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px] text-muted-foreground">
                          Clears:
                        </span>
                        {reset.clears.map((item) => (
                          <span
                            key={item}
                            className="rounded border border-border bg-background/70 px-1.5 py-0.5 text-[11px] font-medium text-foreground"
                          >
                            {item}
                          </span>
                        ))}
                      </div>
                    ) : null}

                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span>Available credits</span>
                      <span className="font-medium tabular-nums text-foreground">
                        {reset.remainingCount} remaining
                      </span>
                    </div>

                    {expiryLong ? (
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span>Expires</span>
                        <span
                          className={cn(
                            "font-medium tabular-nums",
                            expiringSoon ? "text-amber-500" : "text-foreground",
                          )}
                        >
                          {expiryLong}
                        </span>
                      </div>
                    ) : null}

                    {reset.note ? (
                      <p className="pt-0.5 text-[11px] leading-snug text-muted-foreground">
                        {reset.note}
                      </p>
                    ) : null}
                  </div>

                  <p className="text-[11px] leading-snug text-amber-500">
                    This consumes one reset credit immediately and cannot be
                    undone.
                  </p>
                </div>
              </AlertDialog.Description>

              <div className="flex items-center justify-end gap-2 pt-1">
                <AlertDialog.Cancel asChild>
                  <button
                    type="button"
                    disabled={submitting}
                    className="uh-icon-btn inline-flex h-8 cursor-pointer items-center justify-center rounded-md border border-border px-3 text-xs font-medium text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
                  >
                    Cancel
                  </button>
                </AlertDialog.Cancel>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleConfirm}
                  className="inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-md bg-destructive px-3 text-xs font-medium text-destructive-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {submitting ? (
                    <>
                      <Icon name="RotateCcw" className="size-3 animate-spin" />
                      Resetting…
                    </>
                  ) : (
                    "Use reset"
                  )}
                </button>
              </div>
            </div>
          ) : null}
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
