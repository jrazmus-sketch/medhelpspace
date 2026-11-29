-- schema-patch-pediatria-card-names.sql
-- Karina 2026-11-29: three cards of the Pediatria Questões hub were written without accents.
-- ONLY the displayed name of the card (nav_items.label) changes: ids, addresses and links untouched.
-- Found by hub + old label, so it is the same on every database; re-run safe. Rollback: -rollback.sql.
UPDATE nav_items n SET label = v.new_label
  FROM (VALUES ('Cardiopatia Congenita', 'Cardiopatia Congênita'),
               ('Cirurgia Pediatrica',   'Cirurgia Pediátrica'),
               ('Febre Reumatica',       'Febre Reumática')) AS v(old_label, new_label)
 WHERE n.source_page_id = (SELECT id FROM pages WHERE slug = 'pediatria-quiz')
   AND n.label = v.old_label;

DO $$ BEGIN
  IF (SELECT count(*) FROM nav_items n
       WHERE n.source_page_id = (SELECT id FROM pages WHERE slug = 'pediatria-quiz')
         AND n.label IN ('Cardiopatia Congênita', 'Cirurgia Pediátrica', 'Febre Reumática')) <> 3
     OR EXISTS (SELECT 1 FROM nav_items n
       WHERE n.source_page_id = (SELECT id FROM pages WHERE slug = 'pediatria-quiz')
         AND n.label IN ('Cardiopatia Congenita', 'Cirurgia Pediatrica', 'Febre Reumatica')) THEN
    RAISE EXCEPTION 'the three Pediatria cards are not as expected - nothing changed';
  END IF;
END $$;
