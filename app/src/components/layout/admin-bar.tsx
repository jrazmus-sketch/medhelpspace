"use client";

import { useState, useEffect, useTransition } from "react";
import { useRouter, usePathname } from "next/navigation";
import Link from "next/link";
import { Shield, ChevronDown, LayoutDashboard, Eye, Check, X, Pencil, MousePointerClick, Compass } from "lucide-react";
import { useAuth } from "@/providers/auth-provider";
import { useEditMode } from "@/providers/edit-mode-provider";
import { useOnboarding } from "@/providers/onboarding-provider";
import { setViewAs } from "@/actions/admin";
import { cn } from "@/lib/utils";
import type { ViewAsMode } from "@/lib/viewas";
import type { CohortOption } from "./admin-bar-server";
import { AdminDraftStrip } from "./admin-draft-strip";

const STORAGE_KEY = "mhs-admin-bar-collapsed";

type Props = {
  viewas: ViewAsMode;
  cohorts: CohortOption[];
};

function formatCohortName(slug: string, cohorts: CohortOption[]): string {
  const match = cohorts.find((c) => c.slug === slug);
  return (match?.name ?? slug)
    .replace(/revalida-/i, "Turma ")
    .replace(/-(\d+)$/, "·$1");
}

function ViewAsOption({
  label,
  description,
  active,
  onClick,
}: {
  label: string;
  description?: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center gap-2.5 px-3 py-2 text-left transition-colors hover:bg-accent"
    >
      <Check className={cn("h-3.5 w-3.5 shrink-0 text-brand", !active && "invisible")} />
      <div>
        <div className={cn("text-sm", active ? "font-semibold text-foreground" : "text-foreground/80")}>
          {label}
        </div>
        {description && <div className="text-xs text-muted-foreground">{description}</div>}
      </div>
    </button>
  );
}

export function AdminBar({ viewas, cohorts }: Props) {
  // Capture before TypeScript narrows the type via early-return guards below
  const currentMode: ViewAsMode = viewas;

  const { profile, isAnyAdmin, isSuperAdmin } = useAuth();
  const { editMode, toggle: toggleEdit, pending: editPending, isMobile } = useEditMode();
  const { previewMode, setPreviewMode } = useOnboarding();
  const router = useRouter();
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  // Height of the "Alterações não publicadas" strip under the bar (0 = the page has no draft).
  const [stripH, setStripH] = useState(0);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMounted(true);
    try {

      setCollapsed(localStorage.getItem(STORAGE_KEY) === "true");
    } catch {
      // localStorage unavailable
    }
  }, []);

  // Keep `--app-sticky-top` in sync with which admin-bar branch is rendered, so
  // sticky elements below (audio player, etc.) clear the combined header height.
  // Header is h-[52px]; admin bar variants add 32px (h-8) or ~18px (collapsed).
  useEffect(() => {
    if (!mounted) return;
    const root = document.documentElement;
    const isAdmin = !!profile && isAnyAdmin();
    let h: string;
    if (!isAdmin) h = "60px";                              // no bar visible
    else if (viewas.type !== "admin") h = "92px";          // 52 + 32 amber bar + 8 slack
    else if (collapsed) h = `${78 + stripH}px`;            // 52 + ~18 collapsed + 8 slack (+ the draft strip)
    else h = `${92 + stripH}px`;                           // 52 + 32 brand bar + 8 slack (+ the draft strip)
    root.style.setProperty("--app-sticky-top", h);
    return () => { root.style.removeProperty("--app-sticky-top"); };
  }, [mounted, profile, isAnyAdmin, viewas.type, collapsed, stripH]);

  function toggle() {
    const next = !collapsed;
    setCollapsed(next);
    try {
      localStorage.setItem(STORAGE_KEY, String(next));
    } catch {}
  }

  function handleSetViewAs(mode: string) {
    setOpen(false);
    startTransition(async () => {
      await setViewAs(mode);
      router.refresh();
    });
  }

  if (!mounted || !profile || !isAnyAdmin()) return null;

  // ── Non-admin mode: amber indicator bar ─────────────────────────────────────

  if (viewas.type !== "admin") {
    // Hard-coded pt-BR, like the rest of this bar (it is staff-only chrome, outside the i18n admin panel).
    const label =
      viewas.type === "unlocked"
        ? "Tudo liberado"
        : viewas.type === "medhelp60"
          ? "Aluno do MedHelp 60D"
          : `Como membro · ${formatCohortName(viewas.slug, cohorts)}`;

    return (
      <div className="flex h-8 items-center gap-3 bg-amber-500 px-3 md:px-6">
        <Eye className="h-3.5 w-3.5 shrink-0 text-white/80" />
        <span className="truncate text-xs font-semibold text-white">
          Visualizando como: {label}
        </span>
        <button
          type="button"
          onClick={() => handleSetViewAs("admin")}
          disabled={pending}
          className="ml-auto flex shrink-0 items-center gap-1.5 rounded px-2 py-1 text-xs font-semibold text-white/90 transition-colors hover:bg-white/20 disabled:opacity-60"
        >
          <X className="h-3 w-3" />
          Sair
        </button>
      </div>
    );
  }

  // ── Collapsed state ──────────────────────────────────────────────────────────

  // The "Alterações não publicadas" strip stays visible even when the bar is minimised: a draft must not be forgotten.
  if (collapsed) {
    return (
      <>
        <button
          type="button"
          onClick={toggle}
          aria-label="Mostrar barra de admin"
          className="flex w-full items-center justify-center gap-1.5 bg-brand py-0.5 text-[10px] font-medium text-brand-fg/70 transition-colors hover:text-brand-fg"
        >
          <Shield className="h-2.5 w-2.5" />
          <span>admin</span>
          <ChevronDown className="h-2.5 w-2.5" />
        </button>
        <AdminDraftStrip onHeight={setStripH} />
      </>
    );
  }

  // ── Normal admin bar ─────────────────────────────────────────────────────────

  const roleLabel = profile.role.replace(/_/g, " ");

  // Detect content pages: /app/[specialty]/[slug] — extract slug
  const contentSlug = (() => {
    if (!pathname) return null;
    const m = pathname.match(/^\/app\/[^/]+\/([^/?#]+)/);
    return m ? m[1] : null;
  })();

  return (
    <>
    <div className="relative flex h-8 items-center gap-3 bg-brand px-3 md:px-6">
      <Shield className="h-3.5 w-3.5 shrink-0 text-brand-fg/80" />

      <span className="hidden rounded bg-brand-fg/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-brand-fg/90 md:inline">
        {roleLabel}
      </span>

      <span className="truncate text-xs font-medium text-brand-fg/90 md:text-[13px]">
        {profile.display_name ?? profile.email}
      </span>

      <div className="ml-auto flex items-center gap-1 md:gap-2">

        {/* View As dropdown */}
        <div className="relative">
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            disabled={pending}
            className="flex items-center gap-1.5 rounded px-2 py-1 text-xs font-medium text-brand-fg/80 transition-colors hover:bg-brand-fg/15 disabled:opacity-60"
          >
            <Eye className="h-3 w-3" />
            <span className="hidden sm:inline">Ver como</span>
            <ChevronDown className={cn("h-3 w-3 transition-transform", open && "rotate-180")} />
          </button>

          {open && (
            <>
              {/* Click-outside overlay */}
              <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />

              <div className="absolute right-0 top-full z-50 mt-1.5 min-w-[220px] overflow-hidden rounded-lg border border-border bg-background shadow-lg">

                <ViewAsOption
                  label="Admin (você)"
                  description="Acesso real da sua conta"
                  active={currentMode.type === "admin"}
                  onClick={() => handleSetViewAs("admin")}
                />
                <ViewAsOption
                  label="Tudo liberado"
                  description="Ignora datas e restrições"
                  active={currentMode.type === "unlocked"}
                  onClick={() => handleSetViewAs("unlocked")}
                />
                <ViewAsOption
                  label="Aluno do MedHelp 60D"
                  description="Só o que o MedHelp 60D independente libera"
                  active={currentMode.type === "medhelp60"}
                  onClick={() => handleSetViewAs("medhelp60")}
                />

                {cohorts.length > 0 && (
                  <>
                    <div className="mx-3 my-1 h-px bg-border" />
                    <div className="px-3 pb-1 pt-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                      Como membro
                    </div>
                    {cohorts.map((c) => (
                      <ViewAsOption
                        key={c.id}
                        label={formatCohortName(c.slug, cohorts)}
                        active={currentMode.type === "cohort" && currentMode.slug === c.slug}
                        onClick={() => handleSetViewAs(`cohort:${c.slug}`)}
                      />
                    ))}
                  </>
                )}
              </div>
            </>
          )}
        </div>

        <button
          type="button"
          onClick={toggleEdit}
          disabled={editPending || isMobile}
          title={
            isMobile
              ? "Edição rápida disponível no desktop"
              : editMode
                ? "Desativar edição rápida"
                : "Ativar edição rápida (clique em qualquer texto para editar)"
          }
          className={cn(
            "flex items-center gap-1.5 rounded px-2 py-1 text-xs font-semibold transition-colors disabled:opacity-50",
            editMode && !isMobile
              ? "bg-brand-fg text-brand hover:bg-brand-fg/90"
              : "text-brand-fg hover:bg-brand-fg/15",
          )}
        >
          <MousePointerClick className="h-3 w-3" />
          <span className="hidden md:inline">
            {editMode ? "Edição rápida ativa" : "Edição rápida"}
          </span>
          <span className="md:hidden">{editMode ? "Editando" : "Editar"}</span>
        </button>

        {/* Onboarding preview — super-admin only. Forces every coachmark +
            welcome card to show (ignoring dismissals) for this browser, so the
            new-member walkthrough can be tested on demand. Local + reversible. */}
        {isSuperAdmin() && (
          <button
            type="button"
            onClick={() => setPreviewMode(!previewMode)}
            title={
              previewMode
                ? "Onboarding em pré-visualização — mostrando todas as dicas. Clique para desligar."
                : "Pré-visualizar o onboarding (mostra todas as dicas, ignorando o que foi fechado)"
            }
            aria-pressed={previewMode}
            className={cn(
              "flex items-center gap-1.5 rounded px-2 py-1 text-xs font-semibold transition-colors",
              previewMode
                ? "bg-brand-fg text-brand hover:bg-brand-fg/90"
                : "text-brand-fg hover:bg-brand-fg/15",
            )}
          >
            <Compass className="h-3 w-3" />
            <span className="hidden md:inline">
              {previewMode ? "Onboarding ativo" : "Onboarding"}
            </span>
            <span className="md:hidden">{previewMode ? "Onb. ativo" : "Onb."}</span>
          </button>
        )}

        {contentSlug && (
          <Link
            href={`/admin/pages/edit?slug=${encodeURIComponent(contentSlug)}`}
            className="flex items-center gap-1.5 rounded px-2 py-1 text-xs font-semibold text-brand-fg transition-colors hover:bg-brand-fg/15"
          >
            <Pencil className="h-3 w-3" />
            <span className="hidden md:inline">Editor completo</span>
            <span className="md:hidden">Completo</span>
          </Link>
        )}

        <Link
          href="/admin"
          className="flex items-center gap-1.5 rounded px-2 py-1 text-xs font-semibold text-brand-fg transition-colors hover:bg-brand-fg/15"
        >
          <LayoutDashboard className="h-3 w-3" />
          <span className="hidden md:inline">Painel Admin</span>
          <span className="md:hidden">Admin</span>
        </Link>

        <button
          type="button"
          onClick={toggle}
          aria-label="Minimizar barra de admin"
          className="rounded p-1 text-brand-fg/60 transition-colors hover:bg-brand-fg/15 hover:text-brand-fg"
        >
          <ChevronDown className="h-3.5 w-3.5 rotate-180" />
        </button>
      </div>
    </div>
    {/* Etapa 5: the page's unpublished draft (Editor completo or Edição rápida — the same draft), three buttons. */}
    <AdminDraftStrip onHeight={setStripH} />
    </>
  );
}
