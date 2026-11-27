-- Add full-bulk price per flavour category (editable by super_admin)
ALTER TABLE item_categories
ADD COLUMN IF NOT EXISTS bulk_price NUMERIC(10, 2) NOT NULL DEFAULT 0;

-- Seed initial full-bulk prices for BR flavour categories
UPDATE item_categories SET bulk_price = 1181 WHERE is_flavour = true AND name ILIKE '%timeless%';
UPDATE item_categories SET bulk_price = 1417 WHERE is_flavour = true AND name ILIKE '%favourite%';
UPDATE item_categories SET bulk_price = 1743 WHERE is_flavour = true AND name ILIKE '%divine%';
UPDATE item_categories SET bulk_price = 1869 WHERE is_flavour = true AND name ILIKE '%gelato%';
