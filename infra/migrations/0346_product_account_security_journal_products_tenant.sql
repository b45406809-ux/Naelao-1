-- D-058: product identity has been independent of `spaces` rows since 0157, but 0227's journal
-- trigger joined `spaces` to find the tenant. A product without a `spaces` row (staging's own
-- product) inserted no outbox row, the trigger raised product_account_security_outbox_missing, and
-- every logout, suspension and password reset for that product failed. Resolve the tenant from the
-- product registry first and fall back to a legacy `spaces` row. The outbox-missing guard stays.
DROP TRIGGER IF EXISTS product_account_security_generation_journal;

CREATE TRIGGER product_account_security_generation_journal
AFTER UPDATE OF security_generation ON product_end_users
WHEN NEW.security_generation = OLD.security_generation + 1
BEGIN
  INSERT INTO product_account_security_outbox
    (operation_id, tenant_id, product_space_id, end_user_id, security_generation)
  SELECT lower(hex(randomblob(16))),
         COALESCE((SELECT p.tenant_id FROM products p WHERE p.id = u.product_space_id),
                  (SELECT s.tenant_id FROM spaces s WHERE s.id = u.product_space_id)),
         u.product_space_id, u.end_user_id, u.security_generation
    FROM product_end_users u
   WHERE u.product_space_id = NEW.product_space_id AND u.end_user_id = NEW.end_user_id
     AND COALESCE((SELECT p.tenant_id FROM products p WHERE p.id = u.product_space_id),
                  (SELECT s.tenant_id FROM spaces s WHERE s.id = u.product_space_id)) IS NOT NULL;

  SELECT CASE WHEN changes() != 1 THEN RAISE(ABORT, 'product_account_security_outbox_missing') END;
END;
