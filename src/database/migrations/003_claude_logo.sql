PRAGMA foreign_keys = ON;

UPDATE products
SET brand_key = 'claude',
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE slug IN ('claude-pro', 'claude-max-5x');
