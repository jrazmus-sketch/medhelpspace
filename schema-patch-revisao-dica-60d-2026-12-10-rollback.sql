-- Rollback of schema-patch-revisao-dica-60d-2026-12-10.sql: removes the one row it added, only while it still holds the
-- published text (an inline edit is kept). The page then shows the code fallback, which is the same text.
BEGIN;
DELETE FROM site_content
 WHERE key = 'onboarding.revisao.body_60d_bloqueado'
   AND value = 'Aqui voltam, na hora certa, as questões e flashcards que você já estudou. **Revisar hoje** traz o que está no ponto; **Só as que errei** recupera os erros; e **Pontos fracos** foca nas especialidades mais frágeis.';
COMMIT;
