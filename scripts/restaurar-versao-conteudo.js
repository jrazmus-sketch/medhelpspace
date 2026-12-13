#!/usr/bin/env node
'use strict';
/**
 * Restore ONE content page to one of its kept versions (Karina 10/12/2026, condition 5 of the content-preview plan:
 * "uma forma segura de recuperar individualmente uma versão anterior, mesmo que inicialmente esse procedimento
 * precise ser realizado por você"). Since Etapa 6 the editor's "Histórico de versões" does the same from the screen;
 * this is the command-line twin, and it means the same thing by "version N":
 *   • version N (N >= 1) = the page as publication N PUBLISHED it (after_snapshot) — what the history shows;
 *   • version 0 = the original: the page before the first recorded publication (before_snapshot of the lowest one).
 * (Until Etapa 6 this script restored the state BEFORE publication N, through content_version_to_draft; that Etapa 1
 * function is still installed, but nothing calls it any more.)
 *
 *   node scripts/restaurar-versao-conteudo.js --db <url> --pagina <slug>                     list the versions (read only)
 *   node scripts/restaurar-versao-conteudo.js --db <url> --pagina <slug> --versao N          show what would change (read only)
 *   node scripts/restaurar-versao-conteudo.js --db <url> --pagina <slug> --versao N --por <admin e-mail> --rascunho
 *        turns version N into the page's DRAFT. Nothing reaches students: the admin opens the editor, previews it and
 *        publishes it with "Salvar e publicar" (or discards it).
 *   … --rascunho --publicar   also publishes that draft at once (same function as the editor's button).
 *   --prod instead of --db uses DATABASE_URL from app/.env.local (production: only with Karina's authorization).
 *
 * Why it is safe:
 *   • one page only, found by slug (ids differ between production and local); no table is restored;
 *   • the draft goes through content_draft_publish, so lessons are updated IN PLACE by id, a lesson removed since
 *     comes back from the retirados page with the SAME id, and students' completions, progress, review schedules and
 *     Meu Plano links (all keyed by those ids) are untouched;
 *   • the restore is itself a new version (source 'restore'), so it can be undone the same way;
 *   • refuses when the page already has a draft (somebody's unpublished work) and, at publication, when the page
 *     changed after the draft was made;
 *   • questions of the version that are no longer on the page (archived with their answers, removed, moved) never come
 *     back; a lesson whose row is gone is recreated as a new one; an answer-key difference is confirmed at publication
 *     like any other (content_draft_publish).
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const postgres = require(path.join(ROOT, 'node_modules', 'postgres'));

const has = (k) => process.argv.includes(k);
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
let URL = arg('--db', null);
if (has('--prod')) {
  for (const line of fs.readFileSync(path.join(ROOT, 'app', '.env.local'), 'utf8').split('\n')) {
    const m = line.match(/^DATABASE_URL=(.*)$/); if (m) URL = m[1].trim().replace(/^["']|["']$/g, '');
  }
}
const SLUG = arg('--pagina', null);
const VERSION = arg('--versao', null) === null ? null : Number(arg('--versao'));
const BY = arg('--por', null);
const MAKE_DRAFT = has('--rascunho');
const PUBLISH = has('--publicar');
if (!URL || !SLUG || (VERSION !== null && !Number.isInteger(VERSION)) || ((MAKE_DRAFT || PUBLISH) && (VERSION === null || !BY))
  || (PUBLISH && !MAKE_DRAFT)) {
  console.error('uso: --db <url>|--prod --pagina <slug> [--versao N [--por <e-mail do admin> --rascunho [--publicar]]]');
  process.exit(2);
}

const sql = postgres(URL, { max: 1, prepare: false, onnotice: () => {} });

function summary(snap) {
  if (!snap) return '(vazio)';
  const p = snap.page || {};
  return `"${p.title}" (${p.status}) · ${(snap.lessons || []).length} aula(s)`;
}

function changes(live, target) {
  const out = [];
  for (const k of ['title', 'slug', 'status', 'specialty_id', 'track_id', 'view', 'content_module_id', 'notes']) {
    if (JSON.stringify(live.page[k] ?? null) !== JSON.stringify(target.page[k] ?? null)) {
      out.push(`página.${k}: ${JSON.stringify(live.page[k] ?? null)} → ${JSON.stringify(target.page[k] ?? null)}`);
    }
  }
  const byId = new Map(live.lessons.filter((l) => l.id != null).map((l) => [l.id, l]));
  target.lessons.forEach((l, i) => {
    const cur = l.id != null ? byId.get(l.id) : null;
    if (!cur) { out.push(`aula ${l.id ?? '(nova)'} "${l.title}" volta (posição ${i + 1})`); return; }
    for (const k of ['title', 'body_html', 'audio_url']) {
      if ((cur[k] ?? null) !== (l[k] ?? null)) out.push(`aula ${l.id} "${l.title}": ${k} muda`);
    }
    if (live.lessons.indexOf(cur) !== i) out.push(`aula ${l.id} "${l.title}": posição ${live.lessons.indexOf(cur) + 1} → ${i + 1}`);
  });
  const kept = new Set(target.lessons.map((l) => l.id));
  for (const l of live.lessons) if (!kept.has(l.id)) out.push(`aula ${l.id} "${l.title}" vai para retirados-${live.page.slug}`);
  return out;
}

(async () => {
  const [page] = await sql.begin('read only', (t) => t`SELECT id, slug, title FROM pages WHERE slug = ${SLUG}`);
  if (!page) throw new Error(`página não encontrada: ${SLUG}`);
  const pageId = Number(page.id);

  if (VERSION === null) {
    const rows = await sql.begin('read only', (t) => t`
      SELECT v.version, v.source, v.restored_from, v.published_at, coalesce(pr.display_name, '?') AS who,
             v.before_snapshot, v.after_snapshot
      FROM content_versions v LEFT JOIN profiles pr ON pr.id = v.published_by
      WHERE v.page_id = ${pageId} ORDER BY v.version`);
    console.log(`${page.title} (${SLUG}) — ${rows.length} publicação(ões) pelo editor`);
    for (const r of rows) {
      console.log(`  versão ${r.version} · ${r.published_at.toISOString()} · ${r.who} · ${r.source}${r.restored_from ? ` da versão ${r.restored_from}` : ''}`);
      console.log(`     antes:  ${summary(r.before_snapshot)}`);
      console.log(`     depois: ${summary(r.after_snapshot)}`);
    }
    console.log('Restaurar a versão N = voltar a página ao estado em que a publicação N a deixou. Versão 0 = o original (antes da primeira publicação).');
    return;
  }

  const [v] = await sql.begin('read only', (t) => VERSION === 0
    ? t`SELECT before_snapshot AS target FROM content_versions WHERE page_id = ${pageId} ORDER BY version LIMIT 1`
    : t`SELECT after_snapshot AS target FROM content_versions WHERE page_id = ${pageId} AND version = ${VERSION}`);
  if (!v) throw new Error(`a página não tem a versão ${VERSION}`);
  const [{ live }] = await sql.begin('read only', (t) => t`SELECT content_page_snapshot(${pageId}) AS live`);
  const diff = changes(live, v.target);
  console.log(`${page.title}: restaurar ${VERSION === 0 ? 'o original (antes da primeira publicação)' : `a versão ${VERSION} (a página como a publicação ${VERSION} a deixou)`}`);
  console.log(diff.length ? diff.map((d) => `  • ${d}`).join('\n') : '  (nenhuma diferença em relação à página publicada)');
  if (!MAKE_DRAFT) { console.log('Somente leitura: nada foi alterado. Use --por <e-mail> --rascunho para criar o rascunho.'); return; }
  if (!diff.length) { console.log('Nada a restaurar.'); return; }

  const [admin] = await sql.begin('read only', (t) => t`
    SELECT id, role FROM profiles WHERE lower(email) = lower(${BY})`);
  if (!admin || !['super_admin', 'content_admin'].includes(admin.role)) {
    throw new Error('--por deve ser o e-mail de um administrador de conteúdo');
  }
  const [{ r }] = await sql.begin(async (t) => {
    await t`SET LOCAL lock_timeout = '3s'`;
    return t`SELECT content_version_restore_to_draft(${pageId}, ${VERSION}, ${admin.id}, false) AS r`;
  });
  const REFUSALS = {
    DRAFT_EXISTS: 'a página já tem um rascunho em andamento; publique-o ou descarte-o no editor antes de restaurar',
    SAME_AS_PUBLISHED: 'essa versão é igual à página publicada agora',
    VERSION_NOT_RESTORABLE: 'essa versão descreve uma página de outro tipo ou fora do Editor completo',
    NOTHING_RESTORABLE: 'nenhuma questão dessa versão está mais nesta página (arquivadas, removidas ou movidas)',
  };
  if (!r.ok) throw new Error(REFUSALS[r.error] || `recusado: ${r.error}`);
  console.log(`Rascunho criado (revisão ${r.revision}). Os alunos continuam vendo a versão publicada.`);
  for (const l of r.lessons_returning || []) console.log(`  aula "${l.title}" volta das aulas retiradas (mesmo registro)`);
  for (const l of r.lessons_recreated || []) console.log(`  aula "${l.title}" não existe mais: será criada de novo com o texto da versão`);
  for (const q of r.questions_skipped || []) console.log(`  questão ${q.position} da versão NÃO volta (${q.where}): ${q.question}`);
  if (!PUBLISH) {
    console.log(`Abra /admin/pages/${pageId}/edit para pré-visualizar e publicar, ou cancele as alterações.`);
    return;
  }
  const [{ p }] = await sql.begin(async (t) => {
    await t`SET LOCAL lock_timeout = '3s'`;
    return t`SELECT content_draft_publish(${pageId}, ${r.revision}, ${admin.id}) AS p`;
  });
  if (!p.ok) throw new Error(`publicação recusada: ${p.error} (o rascunho continua no editor)`);
  console.log(`Publicado como versão ${p.version}${(p.retired || []).length ? `; aulas para retirados: ${p.retired.join(', ')}` : ''}.`);
})()
  .catch((e) => { console.error('ERRO:', e.message); process.exitCode = 1; })
  .finally(() => sql.end());
