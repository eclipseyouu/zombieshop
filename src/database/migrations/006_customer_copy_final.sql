PRAGMA foreign_keys = ON;

UPDATE products
SET activation_instructions = '1. После подтверждения оплаты откройте страницу заказа. 2. Скопируйте код вида ZMB-XXXX-XXXX-XXXX. 3. Сохраните его в личном кабинете.'
WHERE activation_instructions LIKE '%тестовом режиме%';

UPDATE products
SET description = 'Steam Gift Card — подарочная карта номиналом 500, 1 000 или 2 000 ₽ для пополнения кошелька Steam.'
WHERE slug = 'steam-gift-card';
