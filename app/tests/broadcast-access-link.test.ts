import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildBroadcastTemplate,
  renderEmail,
  DEFAULT_EMAIL_SETTINGS,
  type BroadcastSpec,
} from "@/lib/email-render";
import * as emailRender from "@/lib/email-render";

// The admin broadcast used to offer a per-lead "{{accessUrl}}" CTA: each recipient's own
// magic link into the free 100-question simulado. That funnel was retired on 2026-12-10,
// so the option and its plumbing are gone and the CTA is a plain URL shared by the send.
//
// What stays worth pinning is the failure that is SILENT: normalizeCtaHref prefixes
// anything that is not http(s):// or /, so a bare domain still has to become an absolute
// https:// link or the button is dead in every inbox.

function render(spec: Partial<BroadcastSpec>, vars: Record<string, string> = {}) {
  const tpl = buildBroadcastTemplate({
    subject: "Assunto",
    bodyText: "Corpo da mensagem.",
    ...spec,
  } as BroadcastSpec);
  return renderEmail(tpl, DEFAULT_EMAIL_SETTINGS, {
    greeting: "Oi, Maria! ",
    unsubscribeUrl: "https://medhelpspace.com.br/api/leads/unsubscribe?t=x",
    ...vars,
  });
}

test("a bare domain is still promoted to https (the guard is tag-only)", () => {
  const { html } = render({ ctaLabel: "Ver turmas", ctaHref: "medhelpspace.com.br/loja" });
  assert.ok(html.includes('href="https://medhelpspace.com.br/loja"'));
});

test("an ordinary absolute URL is untouched", () => {
  const { html } = render({ ctaLabel: "Ver turmas", ctaHref: "https://medhelpspace.com.br/loja" });
  assert.ok(html.includes('href="https://medhelpspace.com.br/loja"'));
  assert.ok(!html.includes("https://https://"));
});

test("the retired per-lead simulado access link is no longer part of the broadcast", () => {
  assert.equal("BROADCAST_ACCESS_HREF" in emailRender, false);
  const tpl = buildBroadcastTemplate({ subject: "s", bodyText: "b" });
  assert.ok(!tpl.variables.some((v) => v.tag === "accessUrl"));
});
