-- schema-patch-revisao-dica-60d-2026-12-10.sql
--
-- "Dica rápida" of the Revisão while the MedHelp 60D is closed (Karina 2026-12-09, "Possível falha de permissões na
-- Revisão", reply of 22h17, item 2): before the opening the tip explains only what the turma can use, so it shows the
-- same text without the "Reler memorecards" clause. After the opening the usual text (`onboarding.revisao.body`) shows.
-- The same text is the TIPS.revisao.bodyWhen60dClosed fallback in app/src/lib/onboarding/tips.ts, so the page reads the
-- same with or without this row (the row only makes it editable inline, like every other quick tip).
--
-- DATA ONLY. One NEW key; the insert is guarded (ON CONFLICT DO NOTHING), so an existing row is never overwritten and
-- running the file twice changes nothing. No DDL, one short transaction on site_content.
-- Rollback: schema-patch-revisao-dica-60d-2026-12-10-rollback.sql.

BEGIN;

INSERT INTO site_content (key, value)
VALUES ('onboarding.revisao.body_60d_bloqueado', 'Aqui voltam, na hora certa, as questões e flashcards que você já estudou. **Revisar hoje** traz o que está no ponto; **Só as que errei** recupera os erros; e **Pontos fracos** foca nas especialidades mais frágeis.')
ON CONFLICT (key) DO NOTHING;

COMMIT;
