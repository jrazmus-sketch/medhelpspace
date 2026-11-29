-- Rollback of schema-patch-pediatria-card-names.sql: the three card names as they were (without accents).
UPDATE nav_items n SET label = v.old_label
  FROM (VALUES ('Cardiopatia Congenita', 'Cardiopatia Congênita'),
               ('Cirurgia Pediatrica',   'Cirurgia Pediátrica'),
               ('Febre Reumatica',       'Febre Reumática')) AS v(old_label, new_label)
 WHERE n.source_page_id = (SELECT id FROM pages WHERE slug = 'pediatria-quiz')
   AND n.label = v.new_label;
