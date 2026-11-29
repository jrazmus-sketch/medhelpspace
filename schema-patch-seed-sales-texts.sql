-- schema-patch-seed-sales-texts.sql
-- Revalida Plus, etapa 4, part 4: every text of the sales page can be edited inline. A text is
-- editable only when its site_content row exists; these seven were still rendered from the code.
-- Each row is created with EXACTLY the text shown today, so nothing changes on the page; a row
-- that already exists is left alone (her edits are never overwritten).
INSERT INTO public.site_content (key, value) VALUES
  ('pricing.included.flashcards', 'Flashcards'),
  ('faq.12.q', 'O que é a Revisão (repetição espaçada)?'),
  ('faq.12.a', 'Cada questão que você responde e cada flashcard que você vira entram numa fila inteligente. A Revisão traz cada conteúdo de volta no momento exato antes de você esquecer — e o que você erra volta primeiro. É o que faz o conteúdo durar até o dia da prova.'),
  ('faq.13.q', 'O MedHelpSpace prepara para a 2ª fase (prova prática)?'),
  ('faq.13.a', 'O foco do MedHelpSpace é a 1ª etapa — a prova teórica, que é o primeiro filtro do Revalida e onde a maior parte dos candidatos para. Aqui você treina o raciocínio, as questões e a fixação para passar dessa fase com segurança.'),
  ('faq.14.q', 'Tem mensalidade?'),
  ('faq.14.a', 'Não. É uma compra só, com acesso até a sua prova. Sem mensalidade, sem renovação automática e sem multa para cancelar.')
ON CONFLICT (key) DO NOTHING;
