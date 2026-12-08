"use client";

import { useState, useTransition } from "react";
import { useTranslation } from "react-i18next";
import "@/lib/i18n";
import { ConfirmModal } from "@/components/admin/confirm-modal";
import { CreateMemberModal } from "@/components/admin/create-member-modal";
import { StatusPill } from "@/components/admin/member-status-pill";
import { AccessLevelPill } from "@/components/admin/member-access-pill";
import { MemberDetailDrawer } from "@/components/admin/member-detail-drawer";
import type { MemberListRow } from "@/lib/admin/member-detail";
import {
  assignMemberToCohort,
  changeUserRole,
  sendPasswordReset,
  revokeUserSessions,
  deleteMember,
} from "@/actions/admin";
import { upgradeMemberToPlus } from "@/actions/cohort-admin";

type Cohort = { id: number; name: string };

interface Props {
  rows: MemberListRow[];
  cohorts: Cohort[];
  currentUserRole: string;
  currentUserId: string;
  canSeeBilling: boolean;
}

const ROLES = ["member", "support_admin", "content_admin", "billing_admin", "super_admin"] as const;

const roleColor: Record<string, string> = {
  super_admin: "bg-brand/15 text-brand",
  content_admin: "bg-blue-500/15 text-blue-600 dark:text-blue-400",
  support_admin: "bg-green-500/15 text-green-700 dark:text-green-400",
  billing_admin: "bg-amber-500/15 text-amber-700 dark:text-amber-400",
  member: "bg-surface-2 text-muted-foreground",
};

type PendingModal =
  | { type: "role"; userId: string; email: string; newRole: string }
  | { type: "reset-password"; email: string }
  | { type: "revoke-sessions"; userId: string; email: string }
  | { type: "delete"; userId: string; email: string }
  | { type: "plus"; userId: string; email: string; productId: number; productName: string }
  | {
      type: "protected-cohort";
      userId: string;
      email: string;
      cohortId: number | null;
      kind: "plus" | "passage";
      productName: string | null;
      nextCohortName: string | null;
    };

function fmtMoney(cents: number) {
  return `R$ ${(cents / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2 })}`;
}

export function MembersClient({
  rows,
  cohorts,
  currentUserRole,
  currentUserId,
  canSeeBilling,
}: Props) {
  const { t, i18n } = useTranslation();
  const [search, setSearch] = useState("");
  const [isPending, startTransition] = useTransition();
  const [pendingModal, setPendingModal] = useState<PendingModal | null>(null);
  const [actionResult, setActionResult] = useState<{ userId: string; message: string } | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [detailRow, setDetailRow] = useState<MemberListRow | null>(null);

  const dateLocale = i18n.language === "en" ? "en-US" : "pt-BR";

  // Track locally committed roles so the dropdown reverts on cancel
  const [committedRoles, setCommittedRoles] = useState<Map<string, string>>(
    () => new Map(rows.map((r) => [r.id, r.role])),
  );

  // Enrollments that hold no access level give no access: surfaced here and on the admin bell.
  const withoutLevelCount = rows.filter((r) => r.accessKind === "none").length;

  const filtered = rows.filter((r) => {
    const q = search.toLowerCase();
    return r.email.toLowerCase().includes(q) || (r.display_name ?? "").toLowerCase().includes(q);
  });

  function fmtLastActive(iso: string | null) {
    if (!iso) return null;
    return new Date(iso).toLocaleDateString(dateLocale, {
      day: "2-digit",
      month: "short",
      year: "numeric",
    });
  }

  // A refused or cancelled change must put the select back on the turma the student is really on.
  const [cohortSelectEpoch, setCohortSelectEpoch] = useState(0);

  function handleCohortChange(row: MemberListRow, value: string) {
    const cohortId = value === "" ? null : Number(value);
    startTransition(async () => {
      const res = await assignMemberToCohort(row.id, cohortId);
      if (res.ok) return;
      setCohortSelectEpoch((n) => n + 1);
      if (res.error === "PROTECTED") {
        // Revalida Plus / programmed passage: never changed by the ordinary select. The admin
        // may still do it as an exception, with an explicit confirmation that is audited.
        setPendingModal({
          type: "protected-cohort",
          userId: row.id,
          email: row.email,
          cohortId,
          kind: res.kind,
          productName: res.productName,
          nextCohortName: res.nextCohortName,
        });
      } else if (res.error === "HAS_60D") {
        // A MedHelp 60D independente enrollment is never replaced by the ordinary turma change.
        setActionResult({ userId: row.id, message: t("members.access.errors.has60d") });
      } else {
        setActionResult({ userId: row.id, message: t("errors.generic") });
      }
    });
  }

  function handleRoleSelect(userId: string, email: string, newRole: string) {
    if (newRole === committedRoles.get(userId)) return;
    setPendingModal({ type: "role", userId, email, newRole });
  }

  function handleConfirm() {
    if (!pendingModal) return;
    if (pendingModal.type === "role") {
      const { userId, newRole } = pendingModal;
      startTransition(async () => {
        try {
          await changeUserRole(userId, newRole);
          setCommittedRoles((prev) => new Map(prev).set(userId, newRole));
          setActionResult({ userId, message: t("common.success") });
        } catch (e) {
          setActionResult({ userId, message: e instanceof Error ? e.message : t("errors.generic") });
        }
        setPendingModal(null);
      });
    } else if (pendingModal.type === "reset-password") {
      const { email } = pendingModal;
      startTransition(async () => {
        try {
          await sendPasswordReset(email);
          setActionResult({ userId: email, message: t("members.resetPasswordSent") });
        } catch (e) {
          setActionResult({ userId: email, message: e instanceof Error ? e.message : t("errors.generic") });
        }
        setPendingModal(null);
      });
    } else if (pendingModal.type === "revoke-sessions") {
      const { userId } = pendingModal;
      startTransition(async () => {
        try {
          await revokeUserSessions(userId);
          setActionResult({ userId, message: t("members.sessionRevoked") });
        } catch (e) {
          setActionResult({ userId, message: e instanceof Error ? e.message : t("errors.generic") });
        }
        setPendingModal(null);
      });
    } else if (pendingModal.type === "protected-cohort") {
      const { userId, cohortId } = pendingModal;
      startTransition(async () => {
        const res = await assignMemberToCohort(userId, cohortId, { confirmProtected: true });
        setActionResult({
          userId,
          message: res.ok
            ? t("members.protected.done")
            : res.error === "HAS_60D"
              ? t("members.access.errors.has60d")
              : t("errors.generic"),
        });
        if (!res.ok) setCohortSelectEpoch((n) => n + 1);
        setPendingModal(null);
      });
    } else if (pendingModal.type === "plus") {
      const { userId, productId } = pendingModal;
      startTransition(async () => {
        const res = await upgradeMemberToPlus(userId, productId);
        setActionResult({
          userId,
          message: res.ok ? t("members.plus.done") : t(`members.plus.errors.${res.error}`),
        });
        setPendingModal(null);
      });
    } else if (pendingModal.type === "delete") {
      const { userId } = pendingModal;
      startTransition(async () => {
        try {
          const res = await deleteMember(userId);
          if (!res.ok) {
            setActionResult({ userId, message: t("members.deleteBlockedClinact") });
          }
          // revalidatePath refreshes the server component with the row gone;
          // close the modal and let the table re-render without it.
          setPendingModal(null);
        } catch (e) {
          setActionResult({ userId, message: e instanceof Error ? e.message : t("errors.generic") });
          setPendingModal(null);
        }
      });
    }
  }

  function getModalContent(): {
    title: string;
    description: React.ReactNode;
    destructive: boolean;
    confirmLabel?: string;
  } {
    if (!pendingModal) return { title: "", description: "", destructive: false };
    if (pendingModal.type === "role") {
      return {
        title: t("members.changeRoleTitle"),
        description: (
          <p>{t("members.changeRoleDesc", { role: pendingModal.newRole, email: pendingModal.email })}</p>
        ),
        destructive: false,
      };
    }
    if (pendingModal.type === "reset-password") {
      return {
        title: t("members.resetPasswordTitle"),
        description: <p>{t("members.resetPasswordDesc", { email: pendingModal.email })}</p>,
        destructive: false,
      };
    }
    if (pendingModal.type === "protected-cohort") {
      const target =
        pendingModal.cohortId === null
          ? t("members.noCohort")
          : (cohorts.find((c) => c.id === pendingModal.cohortId)?.name ?? "");
      return {
        title: t("members.protected.title"),
        description: (
          <>
            <p>
              {pendingModal.kind === "plus"
                ? t("members.protected.descPlus", { email: pendingModal.email, product: pendingModal.productName ?? "Revalida Plus" })
                : t("members.protected.descPassage", { email: pendingModal.email, next: pendingModal.nextCohortName ?? "" })}
            </p>
            <p>
              {pendingModal.cohortId === null
                ? t("members.protected.consequenceRemove")
                : t("members.protected.consequence", { target })}
            </p>
            <p className="text-xs">{t("members.protected.audit")}</p>
          </>
        ),
        destructive: true,
        confirmLabel: t("members.protected.confirm"),
      };
    }
    if (pendingModal.type === "plus") {
      return {
        title: t("members.plus.confirmTitle"),
        description: <p>{t("members.plus.confirmDesc", { email: pendingModal.email, product: pendingModal.productName })}</p>,
        destructive: false,
      };
    }
    if (pendingModal.type === "delete") {
      return {
        title: t("members.deleteTitle"),
        description: (
          <>
            <p>{t("members.deleteDesc", { email: pendingModal.email })}</p>
            <p className="text-xs">{t("members.deleteNote")}</p>
          </>
        ),
        destructive: true,
        confirmLabel: t("members.deleteConfirm"),
      };
    }
    return {
      title: t("members.revokeSessionsTitle"),
      description: <p>{t("members.revokeSessionsDesc", { email: pendingModal.email })}</p>,
      destructive: false,
    };
  }

  const {
    title: modalTitle,
    description: modalDescription,
    destructive: modalDestructive,
    confirmLabel: modalConfirmLabel,
  } = getModalContent();
  const isSuperAdmin = currentUserRole === "super_admin";

  // ── Shared cell renderers (used by both the desktop table and mobile cards) ──

  function NameButton({ row }: { row: MemberListRow }) {
    return (
      <button
        type="button"
        onClick={() => setDetailRow(row)}
        className="text-left font-medium hover:text-brand transition-colors"
      >
        {row.display_name || (
          <span className="text-muted-foreground">{row.email.split("@")[0]}</span>
        )}
      </button>
    );
  }

  function RoleControl({ row }: { row: MemberListRow }) {
    return (
      <>
        {isSuperAdmin ? (
          <select
            value={committedRoles.get(row.id) ?? row.role}
            onChange={(e) => handleRoleSelect(row.id, row.email, e.target.value)}
            className={[
              "rounded-full px-2 py-0.5 text-xs font-medium border-0 outline-none cursor-pointer",
              roleColor[committedRoles.get(row.id) ?? row.role] ?? roleColor.member,
            ].join(" ")}
          >
            {ROLES.map((r) => (
              <option key={r} value={r}>{r}</option>
            ))}
          </select>
        ) : (
          <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${roleColor[row.role] ?? roleColor.member}`}>
            {row.role}
          </span>
        )}
        {actionResult?.userId === row.id && (
          <span className="ml-2 text-xs text-green-600 dark:text-green-400">
            {actionResult.message}
          </span>
        )}
      </>
    );
  }

  function CohortControl({ row }: { row: MemberListRow }) {
    return (
      <div className="space-y-1">
        <CohortSelect row={row} />
        <AccessLevelPill kind={row.accessKind} />
        {row.plus && (
          <p className="text-[11px] font-medium text-brand">
            {row.plus.nextCohortName
              ? t("members.plus.pending", { product: row.plus.productName, next: row.plus.nextCohortName })
              : t("members.plus.passed", { product: row.plus.productName })}
          </p>
        )}
        {canSeeBilling &&
          row.plusUpgradeOptions.map((o) => (
            <button
              key={o.id}
              type="button"
              disabled={isPending}
              onClick={() => setPendingModal({ type: "plus", userId: row.id, email: row.email, productId: o.id, productName: o.name })}
              className="block text-left text-[11px] font-medium text-muted-foreground underline underline-offset-2 hover:text-foreground disabled:opacity-50"
            >
              {t("members.plus.upgrade", { product: o.name })}
            </button>
          ))}
      </div>
    );
  }

  function CohortSelect({ row }: { row: MemberListRow }) {
    return (
      <select
        key={`${row.id}:${row.cohort_id ?? ""}:${cohortSelectEpoch}`}
        defaultValue={row.cohort_id ?? ""}
        // A MedHelp 60D independente enrollment is not changed from here (the server refuses it too).
        disabled={isPending || row.accessKind === "medhelp_60d"}
        title={row.accessKind === "medhelp_60d" ? t("members.access.errors.has60d") : undefined}
        onChange={(e) => handleCohortChange(row, e.target.value)}
        className="rounded-md border border-border bg-surface-1 px-2 py-1 text-xs outline-none focus:border-brand/50"
      >
        <option value="">— {t("members.noCohort")} —</option>
        {cohorts.map((c) => (
          <option key={c.id} value={c.id}>{c.name}</option>
        ))}
      </select>
    );
  }

  function ActionButtons({ row }: { row: MemberListRow }) {
    return (
      <div className="flex items-center gap-1">
        <button
          onClick={() => setPendingModal({ type: "reset-password", email: row.email })}
          title={t("members.resetPassword")}
          className="rounded-md px-2 py-1 text-xs text-muted-foreground hover:text-foreground hover:bg-surface-2 transition-colors"
        >
          🔑
        </button>
        <button
          onClick={() => setPendingModal({ type: "revoke-sessions", userId: row.id, email: row.email })}
          title={t("members.revokeSessions")}
          className="rounded-md px-2 py-1 text-xs text-muted-foreground hover:text-foreground hover:bg-surface-2 transition-colors"
        >
          ⊘
        </button>
        {isSuperAdmin && row.id !== currentUserId && (
          <button
            onClick={() => setPendingModal({ type: "delete", userId: row.id, email: row.email })}
            title={t("members.delete")}
            className="rounded-md px-2 py-1 text-xs text-muted-foreground hover:text-red-600 dark:hover:text-red-400 hover:bg-red-500/10 transition-colors"
          >
            🗑️
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">{t("members.title")}</h1>
        <div className="flex items-center gap-3">
          <span className="text-sm text-muted-foreground">
            {search ? `${filtered.length} / ` : ""}
            {t(rows.length === 1 ? "members.memberCountOne" : "members.memberCountOther", {
              count: rows.length,
            })}
          </span>
          {isSuperAdmin && (
            <button
              onClick={() => setShowCreate(true)}
              className="rounded-lg bg-brand px-4 py-2.5 text-sm font-medium text-brand-fg hover:opacity-90 transition-opacity"
            >
              {t("members.create")}
            </button>
          )}
        </div>
      </div>

      {withoutLevelCount > 0 && (
        <p
          role="status"
          className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm font-medium text-red-700 dark:text-red-400"
        >
          {t("members.access.withoutLevelAlert", { count: withoutLevelCount })}
        </p>
      )}

      <input
        type="search"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder={t("members.searchPlaceholder")}
        className="w-full max-w-sm rounded-lg border border-border bg-surface-1 px-3 py-2 text-sm outline-none focus:border-brand/50"
      />

      {/* Desktop: table */}
      <div className="hidden overflow-x-auto rounded-xl border border-border md:block">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border bg-surface-2 text-left text-xs uppercase tracking-wider text-muted-foreground">
              <th className="px-4 py-3">{t("members.displayName")}</th>
              <th className="px-4 py-3">{t("members.role")}</th>
              <th className="px-4 py-3">{t("members.cohort")}</th>
              <th className="px-4 py-3">{t("members.status")}</th>
              <th className="px-4 py-3">{t("members.lastActive")}</th>
              {canSeeBilling && <th className="px-4 py-3">{t("members.lifetimePaid")}</th>}
              <th className="px-4 py-3">{t("members.actions")}</th>
            </tr>
          </thead>
          <tbody className={isPending ? "opacity-60" : ""}>
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={canSeeBilling ? 7 : 6} className="px-4 py-8 text-center text-muted-foreground">
                  {t("members.noResults")}
                </td>
              </tr>
            ) : (
              filtered.map((row) => (
                <tr key={row.id} className="border-b border-border/50 hover:bg-surface-2/50">
                  <td className="px-4 py-3">
                    <NameButton row={row} />
                    <p className="text-xs text-muted-foreground">{row.email}</p>
                  </td>
                  <td className="px-4 py-3"><RoleControl row={row} /></td>
                  <td className="px-4 py-3"><CohortControl row={row} /></td>
                  <td className="px-4 py-3"><StatusPill status={row.status} /></td>
                  <td className="px-4 py-3 text-muted-foreground whitespace-nowrap">
                    {fmtLastActive(row.lastActiveAt) ?? (
                      <span className="text-amber-600 dark:text-amber-400">{t("members.never")}</span>
                    )}
                  </td>
                  {canSeeBilling && (
                    <td className="px-4 py-3 font-medium whitespace-nowrap">
                      {row.lifetimePaidCents > 0 ? fmtMoney(row.lifetimePaidCents) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                  )}
                  <td className="px-4 py-3"><ActionButtons row={row} /></td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Mobile: cards */}
      <div className={`space-y-3 md:hidden ${isPending ? "opacity-60" : ""}`}>
        {filtered.length === 0 ? (
          <p className="rounded-xl border border-border px-4 py-8 text-center text-sm text-muted-foreground">
            {t("members.noResults")}
          </p>
        ) : (
          filtered.map((row) => (
            <div key={row.id} className="rounded-xl border border-border bg-surface-1 p-4 space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <NameButton row={row} />
                  <p className="truncate text-xs text-muted-foreground">{row.email}</p>
                </div>
                <StatusPill status={row.status} />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <RoleControl row={row} />
                <CohortControl row={row} />
              </div>

              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>
                  {t("members.lastActive")}:{" "}
                  {fmtLastActive(row.lastActiveAt) ?? (
                    <span className="text-amber-600 dark:text-amber-400">{t("members.never")}</span>
                  )}
                </span>
                {canSeeBilling && row.lifetimePaidCents > 0 && (
                  <span className="font-medium text-foreground">{fmtMoney(row.lifetimePaidCents)}</span>
                )}
              </div>

              <div className="flex items-center justify-between border-t border-border/50">
                <button
                  type="button"
                  onClick={() => setDetailRow(row)}
                  className="inline-flex min-h-[44px] items-center text-sm font-medium text-brand hover:underline"
                >
                  {t("members.viewDetails")}
                </button>
                <ActionButtons row={row} />
              </div>
            </div>
          ))
        )}
      </div>

      <ConfirmModal
        open={pendingModal !== null}
        title={modalTitle}
        description={modalDescription}
        destructive={modalDestructive}
        confirmLabel={modalConfirmLabel}
        isPending={isPending}
        onConfirm={handleConfirm}
        onCancel={() => setPendingModal(null)}
      />

      <CreateMemberModal
        open={showCreate}
        cohorts={cohorts}
        onClose={() => setShowCreate(false)}
        onCreated={() => setShowCreate(false)}
      />

      {/* key remounts the drawer per member so each open starts with fresh state
          (loading/detail) without resetting via setState inside an effect. */}
      <MemberDetailDrawer
        key={detailRow?.id ?? "closed"}
        row={detailRow}
        onClose={() => setDetailRow(null)}
      />
    </div>
  );
}
