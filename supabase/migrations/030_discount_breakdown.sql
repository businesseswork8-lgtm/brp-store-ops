-- Add discount_breakdown JSONB column to daily_sales_summary
ALTER TABLE daily_sales_summary
ADD COLUMN IF NOT EXISTS discount_breakdown JSONB DEFAULT '{"voucher": 0, "zomato": 0, "swiggy": 0, "other": 0}'::jsonb;
