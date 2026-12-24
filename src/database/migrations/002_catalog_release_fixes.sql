PRAGMA foreign_keys = ON;

UPDATE products
SET brand_key = 'capcut',
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE slug = 'capcut-pro';

DELETE FROM cart_items
WHERE variant_id IN (
  SELECT id FROM product_variants
  WHERE product_id IN (SELECT id FROM products WHERE slug = 'midjourney-standard')
);

DELETE FROM favorites
WHERE product_id IN (SELECT id FROM products WHERE slug = 'midjourney-standard');

DELETE FROM reviews
WHERE product_id IN (SELECT id FROM products WHERE slug = 'midjourney-standard');

DELETE FROM product_variants
WHERE product_id IN (SELECT id FROM products WHERE slug = 'midjourney-standard');

DELETE FROM products
WHERE slug = 'midjourney-standard';
