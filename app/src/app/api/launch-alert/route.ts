import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getEmailSettings, sendEmailRaw } from "@/lib/email";
import { escapeHtml, renderEmail, type EmailTemplateRow } from "@/lib/email-render";

// The alert Karina asked for (2026-12-01): if NO attempt of the scheduled launch inside its hour
// (launch_at … launch_at + 59 min, Brasília) went in, every super_admin receives one e-mail saying so — the previous offer
// stays fully available and nothing else is tried automatically.
//
// Called by the database scheduler (launch_0512_scheduled_tick, via pg_net) after the last attempt.
// Public and input-free on purpose (the database holds no secret): it reads the launch row and
// decides alone. Before the end of the window, or once the launch is in, it answers 204 and sends
// nothing — so calling it from anywhere at any time can never send a false alert. One alert per
// launch: admin_alerts UNIQUE(event_type, context_id); a second call finds the claim and stops.
// If no e-mail could be sent the claim is released and the answer is 502, so the next run retries.

export const dynamic = "force-dynamic";

const LAUNCH = "lancamento-0512";
const CONTEXT_ID = `${LAUNCH}:nao-concluido`;
const WINDOW_MS = 59 * 60 * 1000;

const noStore = { "Cache-Control": "no-store" };

function brasilia(iso: string): string {
  return new Date(iso).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "medium" });
}

const TEMPLATE: EmailTemplateRow = {
  kind: "admin-cron-failure",
  name: "[Admin] Lançamento programado não concluído",
  description: "",
  subject: "⚠️ O lançamento de {{launchDay}} não foi concluído — a oferta anterior continua no ar",
  kicker: "Lançamento programado",
  headline: "O lançamento de {{launchDay}} não foi concluído",
  body_html: `<p style="margin:0 0 16px;font-size:15px;color:#4b5563;line-height:1.6;">
  Nenhuma das tentativas automáticas entre {{windowStart}} e {{windowEnd}} (horário de Brasília) concluiu o lançamento.
</p>
<p style="margin:0 0 20px;font-size:15px;color:#4b5563;line-height:1.6;">
  <strong style="color:#111827;">Nada foi alterado:</strong> a oferta anterior continua integralmente disponível na página
  inicial, na página de vendas, na loja e no checkout. Nenhuma outra tentativa será feita automaticamente.
</p>
<table width="100%" cellpadding="0" cellspacing="0" style="background:#fef2f2;border-radius:8px;padding:16px;margin-bottom:24px;">
  <tr><td style="font-size:13.5px;color:#374151;padding:3px 0;"><strong style="color:#111827;">Lançamento programado para:</strong> {{launchAt}}</td></tr>
  <tr><td style="font-size:13.5px;color:#374151;padding:3px 0;"><strong style="color:#111827;">Tentativas registradas:</strong> {{attempts}}</td></tr>
  <tr><td style="font-size:13.5px;color:#b91c1c;padding:3px 0;"><strong style="color:#111827;">Último erro registrado:</strong> {{lastError}}</td></tr>
</table>`,
  cta_label: "Ver no painel →",
  cta_href: "/admin",
  variables: [],
  active: true,
  sort_order: 0,
};

export async function POST() {
  const admin = createAdminClient();

  const { data: launch, error: lErr } = await admin
    .from("commercial_launches").select("slug, launch_at, applied_at").eq("slug", LAUNCH).maybeSingle();
  if (lErr) {
    console.error("launch-alert: launch row unreadable", lErr);
    return NextResponse.json({ alerted: false, reason: "unreadable" }, { status: 503, headers: noStore });
  }
  // Nothing to say: no launch prepared, the launch went in, or its window is not over yet.
  if (!launch || launch.applied_at) return new NextResponse(null, { status: 204, headers: noStore });
  const launchAt = String(launch.launch_at);
  if (Date.now() < Date.parse(launchAt) + WINDOW_MS) return new NextResponse(null, { status: 204, headers: noStore });

  const { data: ticks } = await admin
    .from("commercial_launch_ticks").select("at, attempted, error").eq("launch_slug", LAUNCH).gte("at", launchAt).order("at", { ascending: false }).limit(500);
  const attempts = (ticks ?? []).filter((t) => t.attempted).length;
  const last = (ticks ?? []).find((t) => t.error);
  const lastError = last ? `${String(last.error)} (${brasilia(String(last.at))})` : "nenhuma tentativa foi registrada pelo agendamento";
  // Day and window from the launch row (rescheduled 05/12 00h00 → 04/12 13h00 on 2026-12-03) — never a fixed date.
  const start = new Date(Date.parse(launchAt));
  const end = new Date(Date.parse(launchAt) + WINDOW_MS);
  const hm = (d: Date) => d.toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" }).replace(":", "h");
  const launchDay = start.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit" });

  const { data: claim, error: cErr } = await admin
    .from("admin_alerts")
    .insert({
      event_type: "cron_failure",
      title: `Lançamento de ${launchDay} não concluído — a oferta anterior continua no ar`,
      body: `Nenhuma tentativa entre ${hm(start)} e ${hm(end)} concluiu o lançamento. Último erro: ${lastError}`,
      metadata: { launch: LAUNCH, launch_at: launchAt, attempts, last_error: last?.error ?? null },
      context_id: CONTEXT_ID,
    })
    .select("id")
    .single();
  if (cErr) {
    if (cErr.code === "23505") return NextResponse.json({ alerted: false, reason: "already_sent" }, { headers: noStore });
    console.error("launch-alert: could not record the alert", cErr);
    return NextResponse.json({ alerted: false, reason: "unrecorded" }, { status: 503, headers: noStore });
  }

  const { data: admins, error: aErr } = await admin.from("profiles").select("email").eq("role", "super_admin");
  const recipients = [...new Set((admins ?? []).map((a) => String(a.email ?? "").trim()).filter(Boolean))];
  const vars = {
    launchDay,
    launchAt: brasilia(launchAt),
    windowStart: hm(start),
    windowEnd: hm(end),
    attempts: String(attempts),
    lastError: escapeHtml(lastError),
  };

  let sent = 0;
  if (!aErr && recipients.length > 0) {
    const settings = await getEmailSettings();
    const { subject, html } = renderEmail(TEMPLATE, settings, vars);
    const results = await Promise.all(recipients.map((to) => sendEmailRaw({ to, subject, html, from: settings.from_address })));
    sent = results.filter((r) => r.ok).length;
    for (const r of results) if (!r.ok) console.error("launch-alert: send failed", r.reason);
  }
  if (sent === 0) {
    // Nobody was told: release the claim so the next scheduled run tries again.
    await admin.from("admin_alerts").delete().eq("id", claim.id);
    console.error("launch-alert: no e-mail sent", aErr ?? `${recipients.length} recipient(s)`);
    return NextResponse.json({ alerted: false, reason: "not_sent", recipients: recipients.length }, { status: 502, headers: noStore });
  }
  return NextResponse.json({ alerted: true, recipients: recipients.length, sent }, { headers: noStore });
}
