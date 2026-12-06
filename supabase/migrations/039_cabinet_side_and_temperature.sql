-- 039_cabinet_side_and_temperature.sql
-- Adds dipping cabinet layout (cabinet_side + cabinet_slot 1..32) to items
-- and optional temperature_c (°C) to br_flavour_counts for daily spot-checks.
-- Includes a safe RPC so store staff, admins, and super admins can update cabinet slots anytime.

ALTER TABLE public.items
  ADD COLUMN IF NOT EXISTS cabinet_side text
  CHECK (cabinet_side IN ('left', 'right'));

ALTER TABLE public.items
  ADD COLUMN IF NOT EXISTS cabinet_slot integer
  CHECK (cabinet_slot BETWEEN 1 AND 32);

ALTER TABLE public.br_flavour_counts
  ADD COLUMN IF NOT EXISTS temperature_c numeric(5,1);

-- Safe RPC: lets authenticated store staff, admin, or super_admin assign/clear a flavour's cabinet slot (1..32)
-- Grid layout: 4 rows x 8 cols (row 0..3, col 0..7): slot = row * 8 + col + 1
-- Left Side: cols 0..3 (mod 8 in 1,2,3,4), Right Side: cols 4..7 (mod 8 in 5,6,7,0)
CREATE OR REPLACE FUNCTION public.update_br_cabinet_slot(
  p_item_id uuid,
  p_slot integer
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_side text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF p_slot IS NOT NULL AND (p_slot < 1 OR p_slot > 32) THEN
    RAISE EXCEPTION 'Slot must be between 1 and 32';
  END IF;

  -- Clear any other flavour currently occupying this slot
  IF p_slot IS NOT NULL THEN
    UPDATE public.items
    SET cabinet_slot = NULL, cabinet_side = NULL
    WHERE cabinet_slot = p_slot AND id <> p_item_id;

    -- Cols 1-4 (1..4, 9..12, 17..20, 25..28) = left; Cols 5-8 = right
    IF ((p_slot - 1) % 8) < 4 THEN
      v_side := 'left';
    ELSE
      v_side := 'right';
    END IF;
  ELSE
    v_side := NULL;
  END IF;

  UPDATE public.items
  SET cabinet_slot = p_slot, cabinet_side = v_side
  WHERE id = p_item_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.update_br_cabinet_slot(uuid, integer) TO authenticated;

-- Pre-populate Winter Launch 2026 32-Display Planogram (4 rows x 8 cols)
-- Row 1 (Customer Area): slots 1..8
-- Row 2: slots 9..16
-- Row 3: slots 17..24
-- Row 4 (Staff Area): slots 25..32
DO $$
DECLARE
  v_map text[][] := ARRAY[
    -- Row 1 (Slots 1-8)
    ARRAY['1',  'left',  '%cotton candy%'],
    ARRAY['2',  'left',  '%dutch chocolate%'],
    ARRAY['3',  'left',  '%gold medal ribbon%'],
    ARRAY['4',  'left',  '%alphonso mango%'],
    ARRAY['5',  'right', '%lotus biscoff%'],
    ARRAY['6',  'right', '%black currant%'],
    ARRAY['7',  'right', '%mango%cream%gelato%'],
    ARRAY['8',  'right', '%classic dark chocolate%gelato%'],
    -- Row 2 (Slots 9-16)
    ARRAY['9',  'left',  '%vanilla%'],
    ARRAY['10', 'left',  '%three cheers chocolate%'],
    ARRAY['11', 'left',  '%chocolate mousse royale%'],
    ARRAY['12', 'left',  '%fruit overload%'],
    ARRAY['13', 'right', '%mississippi mud%'],
    ARRAY['14', 'right', '%shooting star%'],
    ARRAY['15', 'right', '%cotton candy burst%'],
    ARRAY['16', 'right', '%apple pie crumble%'],
    -- Row 3 (Slots 17-24)
    ARRAY['17', 'left',  '%roasted californ%almond%'],
    ARRAY['18', 'left',  '%mint milk chocolate%'],
    ARRAY['19', 'left',  '%cookies%cream%'],
    ARRAY['20', 'left',  '%very berry strawberry%'],
    ARRAY['21', 'right', '%belgian bliss%'],
    ARRAY['22', 'right', '%beach day%'],
    ARRAY['23', 'right', '%blueberry cheese%cake%gelato%'],
    ARRAY['24', 'right', '%spanish churros%'],
    -- Row 4 (Slots 25-32)
    ARRAY['25', 'left',  '%honey nut crunch%'],
    ARRAY['26', 'left',  '%praline%cream%'],
    ARRAY['27', 'left',  '%bavarian chocolate%'],
    ARRAY['28', 'left',  '%banana%strawberr%'],
    ARRAY['29', 'right', '%hop%scotch%butterscotch%'],
    ARRAY['30', 'right', '%dubai chocolate%'],
    ARRAY['31', 'right', '%roasted hazelnut%gelato%'],
    ARRAY['32', 'right', '%italian t%ramisu%']
  ];
  v_entry text[];
  v_item_id uuid;
BEGIN
  FOREACH v_entry SLICE 1 IN ARRAY v_map LOOP
    SELECT i.id INTO v_item_id
    FROM public.items i
    JOIN public.item_categories c ON c.id = i.category_id
    WHERE c.brand_id = '22222222-2222-2222-2222-222222222222'
      AND c.is_flavour = true
      AND i.is_active = true
      AND i.name ILIKE v_entry[3]
      AND (v_entry[1] <> '1' OR (i.name NOT ILIKE '%gelato%' AND i.name NOT ILIKE '%burst%'))
    ORDER BY i.name
    LIMIT 1;

    IF v_item_id IS NOT NULL THEN
      UPDATE public.items
      SET cabinet_slot = v_entry[1]::integer,
          cabinet_side = v_entry[2]
      WHERE id = v_item_id;
    END IF;
  END LOOP;
END $$;
