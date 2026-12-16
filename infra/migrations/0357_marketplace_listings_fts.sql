-- D17.8.3: FTS5 index for marketplace listing search (deploy before the marketplace worker).
CREATE VIRTUAL TABLE IF NOT EXISTS marketplace_listings_fts USING fts5(
  id UNINDEXED, name, description, category, tokenize = 'unicode61 remove_diacritics 2'
);
CREATE TRIGGER IF NOT EXISTS marketplace_listings_fts_ai AFTER INSERT ON marketplace_listings BEGIN
  INSERT INTO marketplace_listings_fts(id, name, description, category) VALUES (new.id, new.name, new.description, new.category);
END;
CREATE TRIGGER IF NOT EXISTS marketplace_listings_fts_ad AFTER DELETE ON marketplace_listings BEGIN
  DELETE FROM marketplace_listings_fts WHERE id = old.id;
END;
CREATE TRIGGER IF NOT EXISTS marketplace_listings_fts_au AFTER UPDATE OF name, description, category ON marketplace_listings BEGIN
  DELETE FROM marketplace_listings_fts WHERE id = old.id;
  INSERT INTO marketplace_listings_fts(id, name, description, category) VALUES (new.id, new.name, new.description, new.category);
END;
DELETE FROM marketplace_listings_fts;
INSERT INTO marketplace_listings_fts(id, name, description, category)
  SELECT id, name, description, category FROM marketplace_listings;
