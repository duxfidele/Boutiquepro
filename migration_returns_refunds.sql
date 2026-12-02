-- ==============================================================================
-- BOUTIQUEPRO : LOT 1 — RETOURS, ANNULATIONS & REMBOURSEMENTS (OFFLINE-FIRST)
-- ==============================================================================
-- 1. Paramètres de gouvernance & anti-fraude caissiers sur `settings`
-- 2. Stock défectueux séparé (`defective_stock`) sur `products`
-- 3. Statuts et montants retournés sur `sales`
-- 4. Tables financières immuables (append-only) :
--    - `sale_returns`
--    - `sale_return_items`
--    - `sale_refund_payouts`
-- 5. RPC atomiques, idempotentes et sécurisées :
--    - `process_sale_return_atomic`
--    - `settle_deferred_refund_atomic`
--    - Mise à jour de `upsert_store_settings_atomic`
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. COLONNES SUR SETTINGS, PRODUCTS ET SALES
-- ------------------------------------------------------------------------------
ALTER TABLE public.settings
  ADD COLUMN IF NOT EXISTS allow_cashier_returns BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS cashier_refund_limit NUMERIC(15, 3) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cashier_daily_refund_limit NUMERIC(15, 3) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cashier_max_returns_per_session INT NOT NULL DEFAULT 3,
  ADD COLUMN IF NOT EXISTS require_return_reason BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS manager_approval_pin_hash TEXT DEFAULT NULL;

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS defective_stock NUMERIC(15, 3) NOT NULL DEFAULT 0;

ALTER TABLE public.sales
  ADD COLUMN IF NOT EXISTS sale_status TEXT NOT NULL DEFAULT 'completed',
  ADD COLUMN IF NOT EXISTS returned_amount NUMERIC(15, 3) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS cancel_reason TEXT DEFAULT NULL;

CREATE INDEX IF NOT EXISTS idx_sales_store_status
  ON public.sales (store_id, sale_status);

-- ------------------------------------------------------------------------------
-- 2. TABLE sale_returns (JOURNAL IMMUABLE DES RETOURS & ANNULATIONS)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.sale_returns (
  id TEXT PRIMARY KEY,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  sale_id TEXT NOT NULL REFERENCES public.sales(id) ON DELETE RESTRICT,
  return_type TEXT NOT NULL CHECK (return_type IN ('full_cancel', 'partial_return')),
  total_return_amount NUMERIC(15, 3) NOT NULL CHECK (total_return_amount >= 0),
  reason TEXT NOT NULL CHECK (length(trim(reason)) >= 3),
  refund_mode TEXT NOT NULL CHECK (refund_mode IN ('immediate', 'deferred')),
  refund_method TEXT DEFAULT NULL CHECK (refund_method IS NULL OR refund_method IN ('cash', 'mobile_money', 'card')),
  refund_status TEXT NOT NULL DEFAULT 'completed' CHECK (refund_status IN ('completed', 'pending')),
  amount_refunded NUMERIC(15, 3) NOT NULL DEFAULT 0 CHECK (amount_refunded >= 0),
  session_id UUID REFERENCES public.cash_sessions(id) ON DELETE SET NULL,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  cashier_name TEXT DEFAULT NULL,
  manager_approved BOOLEAN NOT NULL DEFAULT false,
  approved_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_touch_updated_at_sale_returns ON public.sale_returns;
CREATE TRIGGER trg_touch_updated_at_sale_returns
BEFORE UPDATE ON public.sale_returns
FOR EACH ROW EXECUTE FUNCTION public.fn_touch_updated_at();

CREATE INDEX IF NOT EXISTS idx_sale_returns_store_sale
  ON public.sale_returns (store_id, sale_id);
CREATE INDEX IF NOT EXISTS idx_sale_returns_store_session
  ON public.sale_returns (store_id, session_id);
CREATE INDEX IF NOT EXISTS idx_sale_returns_store_created
  ON public.sale_returns (store_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sale_returns_store_updated
  ON public.sale_returns (store_id, updated_at DESC);

ALTER TABLE public.sale_returns ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "sale_returns_select_member" ON public.sale_returns;
CREATE POLICY "sale_returns_select_member" ON public.sale_returns
FOR SELECT TO authenticated
USING (store_id IN (SELECT public.get_user_stores()));

-- Immuabilité financière absolue : aucune suppression ni modification directe par le client
REVOKE ALL ON public.sale_returns FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.sale_returns FROM authenticated;
GRANT SELECT ON public.sale_returns TO authenticated;

-- ------------------------------------------------------------------------------
-- 3. TABLE sale_return_items (DÉTAIL DES ARTICLES RETOURNÉS & ÉTAT PHYSIQUE)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.sale_return_items (
  id TEXT PRIMARY KEY,
  return_id TEXT NOT NULL REFERENCES public.sale_returns(id) ON DELETE CASCADE,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  sale_item_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  product_name TEXT NOT NULL,
  quantity NUMERIC(15, 3) NOT NULL CHECK (quantity > 0),
  unit_name TEXT DEFAULT 'Unité',
  unit_multiplier NUMERIC(15, 3) NOT NULL DEFAULT 1,
  quantity_reference NUMERIC(15, 3) NOT NULL CHECK (quantity_reference > 0),
  unit_price NUMERIC(15, 3) NOT NULL DEFAULT 0,
  total_refund NUMERIC(15, 3) NOT NULL DEFAULT 0,
  condition TEXT NOT NULL CHECK (condition IN ('intact', 'damaged', 'unrecoverable')),
  batch_id TEXT DEFAULT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sale_return_items_return
  ON public.sale_return_items (return_id);
CREATE INDEX IF NOT EXISTS idx_sale_return_items_store_product
  ON public.sale_return_items (store_id, product_id);

ALTER TABLE public.sale_return_items ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "sale_return_items_select_member" ON public.sale_return_items;
CREATE POLICY "sale_return_items_select_member" ON public.sale_return_items
FOR SELECT TO authenticated
USING (store_id IN (SELECT public.get_user_stores()));

REVOKE ALL ON public.sale_return_items FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.sale_return_items FROM authenticated;
GRANT SELECT ON public.sale_return_items TO authenticated;

-- ------------------------------------------------------------------------------
-- 4. TABLE sale_refund_payouts (RÈGLEMENTS DES REMBOURSEMENTS DIFFÉRÉS)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.sale_refund_payouts (
  id TEXT PRIMARY KEY,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  return_id TEXT NOT NULL REFERENCES public.sale_returns(id) ON DELETE RESTRICT,
  amount NUMERIC(15, 3) NOT NULL CHECK (amount > 0),
  payment_method TEXT NOT NULL CHECK (payment_method IN ('cash', 'mobile_money', 'card')),
  session_id UUID REFERENCES public.cash_sessions(id) ON DELETE SET NULL,
  paid_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  cashier_name TEXT DEFAULT NULL,
  note TEXT DEFAULT NULL,
  paid_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_touch_updated_at_sale_refund_payouts ON public.sale_refund_payouts;
CREATE TRIGGER trg_touch_updated_at_sale_refund_payouts
BEFORE UPDATE ON public.sale_refund_payouts
FOR EACH ROW EXECUTE FUNCTION public.fn_touch_updated_at();

CREATE INDEX IF NOT EXISTS idx_sale_refund_payouts_store_return
  ON public.sale_refund_payouts (store_id, return_id);
CREATE INDEX IF NOT EXISTS idx_sale_refund_payouts_store_session
  ON public.sale_refund_payouts (store_id, session_id);
CREATE INDEX IF NOT EXISTS idx_sale_refund_payouts_store_updated
  ON public.sale_refund_payouts (store_id, updated_at DESC);

ALTER TABLE public.sale_refund_payouts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "sale_refund_payouts_select_member" ON public.sale_refund_payouts;
CREATE POLICY "sale_refund_payouts_select_member" ON public.sale_refund_payouts
FOR SELECT TO authenticated
USING (store_id IN (SELECT public.get_user_stores()));

REVOKE ALL ON public.sale_refund_payouts FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.sale_refund_payouts FROM authenticated;
GRANT SELECT ON public.sale_refund_payouts TO authenticated;

-- Publication Realtime pour synchronisation immédiate multi-postes
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND tablename = 'sale_returns') THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.sale_returns;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND tablename = 'sale_return_items') THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.sale_return_items;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND tablename = 'sale_refund_payouts') THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.sale_refund_payouts;
    END IF;
  END IF;
EXCEPTION WHEN OTHERS THEN
  NULL;
END $$;

-- ------------------------------------------------------------------------------
-- 5. MISE À JOUR DE upsert_store_settings_atomic (PARAMÈTRES RETOURS & PIN)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.upsert_store_settings_atomic(
  p_store_id UUID,
  p_settings JSONB,
  p_expected_updated_at TIMESTAMPTZ DEFAULT NULL,
  p_force_overwrite BOOLEAN DEFAULT false
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_is_admin BOOLEAN := false;
  v_existing RECORD;
  v_id_type TEXT;
  v_id_default TEXT;
  v_next_id BIGINT;
  v_name TEXT := COALESCE(p_settings->>'name', 'MaBoutiquePro');
  v_currency TEXT := COALESCE(p_settings->>'currency', 'FCFA');
  v_tax_rate NUMERIC := COALESCE((p_settings->>'taxRate')::NUMERIC, 0);
  v_logo TEXT := COALESCE(p_settings->>'logo', '/logo.png');
  v_city TEXT := p_settings->>'city';
  v_country TEXT := p_settings->>'country';
  v_email TEXT := p_settings->>'email';
  v_phone TEXT := p_settings->>'phone';
  v_manager_name TEXT := p_settings->>'managerName';
  v_allow_negative BOOLEAN := COALESCE((p_settings->>'allowNegativeStock')::BOOLEAN, false);
  v_allow_cashier_returns BOOLEAN := COALESCE((p_settings->>'allowCashierReturns')::BOOLEAN, false);
  v_cashier_refund_limit NUMERIC := COALESCE((p_settings->>'cashierRefundLimit')::NUMERIC, 0);
  v_cashier_daily_limit NUMERIC := COALESCE((p_settings->>'cashierDailyRefundLimit')::NUMERIC, 0);
  v_cashier_max_returns INT := COALESCE((p_settings->>'cashierMaxReturnsPerSession')::INT, 3);
  v_require_return_reason BOOLEAN := COALESCE((p_settings->>'requireReturnReason')::BOOLEAN, true);
  v_pin_hash TEXT := NULLIF(TRIM(p_settings->>'managerApprovalPinHash'), '');
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentification requise.' USING ERRCODE = '42501';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.store_members
    WHERE store_id = p_store_id AND user_id = v_caller_id AND role = 'admin'
  ) OR EXISTS (
    SELECT 1 FROM public.stores
    WHERE id = p_store_id AND owner_id = v_caller_id
  ) INTO v_is_admin;

  IF NOT v_is_admin THEN
    RAISE EXCEPTION 'Action réservée à l''administrateur de la boutique.' USING ERRCODE = '42501';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'is_store_subscription_active')
     AND NOT public.is_store_subscription_active(p_store_id) THEN
    RAISE EXCEPTION 'Abonnement expiré.' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_existing FROM public.settings WHERE store_id = p_store_id FOR UPDATE;
  IF FOUND THEN
    IF NOT p_force_overwrite
       AND p_expected_updated_at IS NOT NULL
       AND v_existing.updated_at > p_expected_updated_at + INTERVAL '10 milliseconds' THEN
      RETURN jsonb_build_object(
        'success', false,
        'conflict', true,
        'reason', 'VERSION_MISMATCH',
        'server_updated_at', v_existing.updated_at,
        'server_record', row_to_json(v_existing)
      );
    END IF;

    UPDATE public.settings
    SET
      name = COALESCE(p_settings->>'name', name),
      currency = COALESCE(p_settings->>'currency', currency),
      tax_rate = COALESCE((p_settings->>'taxRate')::NUMERIC, tax_rate),
      logo = COALESCE(p_settings->>'logo', logo),
      city = COALESCE(p_settings->>'city', city),
      country = COALESCE(p_settings->>'country', country),
      email = COALESCE(p_settings->>'email', email),
      phone = COALESCE(p_settings->>'phone', phone),
      manager_name = COALESCE(p_settings->>'managerName', manager_name),
      allow_negative_stock = COALESCE((p_settings->>'allowNegativeStock')::BOOLEAN, allow_negative_stock),
      allow_cashier_returns = COALESCE((p_settings->>'allowCashierReturns')::BOOLEAN, allow_cashier_returns),
      cashier_refund_limit = COALESCE((p_settings->>'cashierRefundLimit')::NUMERIC, cashier_refund_limit),
      cashier_daily_refund_limit = COALESCE((p_settings->>'cashierDailyRefundLimit')::NUMERIC, cashier_daily_refund_limit),
      cashier_max_returns_per_session = COALESCE((p_settings->>'cashierMaxReturnsPerSession')::INT, cashier_max_returns_per_session),
      require_return_reason = COALESCE((p_settings->>'requireReturnReason')::BOOLEAN, require_return_reason),
      manager_approval_pin_hash = CASE
        WHEN p_settings ? 'managerApprovalPinHash' THEN v_pin_hash
        ELSE manager_approval_pin_hash
      END,
      updated_at = now()
    WHERE store_id = p_store_id;
  ELSE
    SELECT data_type, column_default
    INTO v_id_type, v_id_default
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'settings' AND column_name = 'id';

    IF v_id_default IS NOT NULL THEN
      INSERT INTO public.settings (
        store_id, name, currency, tax_rate, logo, city, country, email, phone, manager_name,
        allow_negative_stock, allow_cashier_returns, cashier_refund_limit,
        cashier_daily_refund_limit, cashier_max_returns_per_session, require_return_reason,
        manager_approval_pin_hash
      ) VALUES (
        p_store_id, v_name, v_currency, v_tax_rate, v_logo, v_city, v_country, v_email, v_phone, v_manager_name,
        v_allow_negative, v_allow_cashier_returns, v_cashier_refund_limit,
        v_cashier_daily_limit, v_cashier_max_returns, v_require_return_reason,
        v_pin_hash
      );
    ELSIF v_id_type = 'uuid' THEN
      EXECUTE 'INSERT INTO public.settings (id, store_id, name, currency, tax_rate, logo, city, country, email, phone, manager_name, allow_negative_stock, allow_cashier_returns, cashier_refund_limit, cashier_daily_refund_limit, cashier_max_returns_per_session, require_return_reason, manager_approval_pin_hash) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)'
      USING gen_random_uuid(), p_store_id, v_name, v_currency, v_tax_rate, v_logo, v_city, v_country, v_email, v_phone, v_manager_name, v_allow_negative, v_allow_cashier_returns, v_cashier_refund_limit, v_cashier_daily_limit, v_cashier_max_returns, v_require_return_reason, v_pin_hash;
    ELSIF v_id_type IN ('text', 'character varying') THEN
      EXECUTE 'INSERT INTO public.settings (id, store_id, name, currency, tax_rate, logo, city, country, email, phone, manager_name, allow_negative_stock, allow_cashier_returns, cashier_refund_limit, cashier_daily_refund_limit, cashier_max_returns_per_session, require_return_reason, manager_approval_pin_hash) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)'
      USING gen_random_uuid()::text, p_store_id, v_name, v_currency, v_tax_rate, v_logo, v_city, v_country, v_email, v_phone, v_manager_name, v_allow_negative, v_allow_cashier_returns, v_cashier_refund_limit, v_cashier_daily_limit, v_cashier_max_returns, v_require_return_reason, v_pin_hash;
    ELSE
      PERFORM pg_advisory_xact_lock(hashtext('public.settings.id.seq'));
      EXECUTE 'SELECT COALESCE(MAX(id), 0) + 1 FROM public.settings' INTO v_next_id;
      EXECUTE 'INSERT INTO public.settings (id, store_id, name, currency, tax_rate, logo, city, country, email, phone, manager_name, allow_negative_stock, allow_cashier_returns, cashier_refund_limit, cashier_daily_refund_limit, cashier_max_returns_per_session, require_return_reason, manager_approval_pin_hash) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)'
      USING v_next_id, p_store_id, v_name, v_currency, v_tax_rate, v_logo, v_city, v_country, v_email, v_phone, v_manager_name, v_allow_negative, v_allow_cashier_returns, v_cashier_refund_limit, v_cashier_daily_limit, v_cashier_max_returns, v_require_return_reason, v_pin_hash;
    END IF;
  END IF;

  IF NULLIF(TRIM(p_settings->>'name'), '') IS NOT NULL THEN
    UPDATE public.stores
    SET name = TRIM(p_settings->>'name')
    WHERE id = p_store_id;
  END IF;

  RETURN jsonb_build_object('success', true, 'conflict', false, 'store_id', p_store_id);
END;
$$;

-- ------------------------------------------------------------------------------
-- 6. RPC process_sale_return_atomic (IDEMPOTENTE + ANTI-FRAUDE + STOCK 3 ÉTATS)
-- ------------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.process_sale_return_atomic(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, UUID, TEXT, BOOLEAN, TEXT);

CREATE OR REPLACE FUNCTION public.process_sale_return_atomic(
  p_store_id UUID,
  p_return_id TEXT,
  p_sale_id TEXT,
  p_return_type TEXT,
  p_reason TEXT,
  p_refund_mode TEXT,
  p_refund_method TEXT DEFAULT NULL,
  p_items JSONB DEFAULT '[]'::jsonb,
  p_session_id UUID DEFAULT NULL,
  p_cashier_name TEXT DEFAULT NULL,
  p_manager_approved BOOLEAN DEFAULT false,
  p_manager_pin_hash TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_is_admin BOOLEAN := false;
  v_existing_return RECORD;
  v_sale RECORD;
  v_settings RECORD;
  v_pin_ok BOOLEAN := false;

  v_total_return NUMERIC := 0;
  v_has_damaged_or_unrecoverable BOOLEAN := false;
  v_session_return_count INT := 0;
  v_session_return_sum NUMERIC := 0;

  item JSONB;
  v_item_idx INT := 0;
  v_ret_item_id TEXT;
  v_sale_item_id TEXT;
  v_sale_item RECORD;
  v_already_returned_qty NUMERIC := 0;
  v_req_qty NUMERIC;
  v_req_mult NUMERIC;
  v_req_ref_qty NUMERIC;
  v_item_refund NUMERIC;
  v_condition TEXT;
  v_new_returned_total NUMERIC;
  v_new_sale_status TEXT;
  v_new_remaining NUMERIC;
  v_refund_status TEXT;
  v_amount_refunded NUMERIC;
  v_reason TEXT := TRIM(COALESCE(p_reason, ''));
BEGIN
  -- 1. Contrôles de sécurité & abonnement
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentification requise.' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.store_members
    WHERE store_id = p_store_id AND user_id = v_caller_id
  ) THEN
    RAISE EXCEPTION 'Accès refusé : vous n''appartenez pas à cette boutique.' USING ERRCODE = '42501';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'is_store_subscription_active')
     AND NOT public.is_store_subscription_active(p_store_id) THEN
    RAISE EXCEPTION 'Abonnement expiré : opération bloquée.' USING ERRCODE = 'P0001';
  END IF;

  -- 2. Idempotence stricte sur p_return_id (anti-double synchronisation offline)
  SELECT * INTO v_existing_return
  FROM public.sale_returns
  WHERE id = p_return_id;

  IF FOUND THEN
    IF v_existing_return.store_id <> p_store_id THEN
      RAISE EXCEPTION 'Conflit d''identifiant retour sur une autre boutique.' USING ERRCODE = '42501';
    END IF;
    RETURN jsonb_build_object(
      'success', true,
      'already_exists', true,
      'return_id', p_return_id,
      'sale_id', v_existing_return.sale_id
    );
  END IF;

  -- 3. Justification obligatoire
  IF length(v_reason) < 3 THEN
    RAISE EXCEPTION 'Une justification détaillée (minimum 3 caractères) est obligatoire.' USING ERRCODE = '22023';
  END IF;

  -- 4. Verrouillage de la vente cible
  SELECT * INTO v_sale
  FROM public.sales
  WHERE id = p_sale_id AND store_id = p_store_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Vente introuvable [%].', p_sale_id USING ERRCODE = 'P0002';
  END IF;

  IF v_sale.sale_status = 'cancelled' OR v_sale.sale_status = 'returned' THEN
    RETURN jsonb_build_object(
      'success', false,
      'conflict', true,
      'reason', 'CONFLICT_SALE_ALREADY_CANCELLED',
      'message', 'Cette vente a déjà été annulée ou intégralement retournée.'
    );
  END IF;

  -- 5. Paramètres & Rôle (Garde-fous anti-fraude)
  SELECT EXISTS (
    SELECT 1 FROM public.store_members
    WHERE store_id = p_store_id AND user_id = v_caller_id AND role = 'admin'
  ) OR EXISTS (
    SELECT 1 FROM public.stores
    WHERE id = p_store_id AND owner_id = v_caller_id
  ) INTO v_is_admin;

  SELECT * INTO v_settings FROM public.settings WHERE store_id = p_store_id;

  IF p_manager_approved
     AND v_settings.manager_approval_pin_hash IS NOT NULL
     AND p_manager_pin_hash IS NOT NULL
     AND v_settings.manager_approval_pin_hash = p_manager_pin_hash THEN
    v_pin_ok := true;
  END IF;

  -- Pré-calcul des totaux et vérification des articles retournés
  IF jsonb_array_length(COALESCE(p_items, '[]'::jsonb)) = 0 THEN
    RAISE EXCEPTION 'Aucun article spécifié pour le retour.' USING ERRCODE = '22023';
  END IF;

  FOR item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    v_sale_item_id := item->>'saleItemId';
    v_req_qty := COALESCE((item->>'quantity')::NUMERIC, 0);
    v_condition := COALESCE(item->>'condition', 'intact');

    IF v_req_qty <= 0 THEN
      RAISE EXCEPTION 'La quantité retournée doit être strictement positive.' USING ERRCODE = '22023';
    END IF;
    IF v_condition NOT IN ('intact', 'damaged', 'unrecoverable') THEN
      RAISE EXCEPTION 'État d''article invalide [%].', v_condition USING ERRCODE = '22023';
    END IF;

    IF v_condition IN ('damaged', 'unrecoverable') THEN
      v_has_damaged_or_unrecoverable := true;
    END IF;

    SELECT * INTO v_sale_item
    FROM public.sale_items
    WHERE id = v_sale_item_id AND sale_id = p_sale_id AND store_id = p_store_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Ligne de vente introuvable [%].', v_sale_item_id USING ERRCODE = 'P0002';
    END IF;

    SELECT COALESCE(SUM(sri.quantity_reference), 0)
    INTO v_already_returned_qty
    FROM public.sale_return_items sri
    WHERE sri.sale_item_id = v_sale_item_id AND sri.store_id = p_store_id;

    v_req_mult := COALESCE(NULLIF((item->>'unitMultiplier')::NUMERIC, 0), v_sale_item.unit_multiplier, 1);
    v_req_ref_qty := ROUND(v_req_qty * v_req_mult, 3);

    IF v_already_returned_qty + v_req_ref_qty > COALESCE(v_sale_item.quantity_reference, v_sale_item.quantity) + 0.001 THEN
      RETURN jsonb_build_object(
        'success', false,
        'conflict', true,
        'reason', 'CONFLICT_RETURN_EXCEEDS_SOLD',
        'message', format('La quantité retournée pour %s dépasse la quantité vendue restante.', v_sale_item.product_name)
      );
    END IF;

    v_item_refund := COALESCE((item->>'totalRefund')::NUMERIC, ROUND(v_req_qty * v_sale_item.unit_price, 3));
    v_total_return := v_total_return + v_item_refund;
  END LOOP;

  -- Plafonner au montant restant retournable de la vente (en tenant compte des remises globales)
  v_total_return := LEAST(v_total_return, GREATEST(0, v_sale.total - COALESCE(v_sale.returned_amount, 0)));

  -- 6. Application stricte des garde-fous anti-fraude pour les caissiers
  IF NOT v_is_admin AND NOT v_pin_ok THEN
    IF NOT COALESCE(v_settings.allow_cashier_returns, false) THEN
      RETURN jsonb_build_object(
        'success', false,
        'conflict', true,
        'reason', 'MANAGER_APPROVAL_REQUIRED',
        'message', 'Les retours et annulations par le caissier ne sont pas activés pour cette boutique.'
      );
    END IF;

    -- Restriction à la session de caisse ouverte en cours du caissier
    IF v_sale.session_id IS NOT NULL AND p_session_id IS NOT NULL AND v_sale.session_id <> p_session_id THEN
      RETURN jsonb_build_object(
        'success', false,
        'conflict', true,
        'reason', 'MANAGER_APPROVAL_REQUIRED',
        'message', 'Un caissier ne peut pas annuler une vente issue d''une autre session ou d''une caisse déjà clôturée.'
      );
    END IF;

    -- Article endommagé ou non récupérable : validation gérant obligatoire
    IF v_has_damaged_or_unrecoverable THEN
      RETURN jsonb_build_object(
        'success', false,
        'conflict', true,
        'reason', 'MANAGER_APPROVAL_REQUIRED',
        'message', 'La déclaration d''un article endommagé ou non récupérable exige la validation du gérant.'
      );
    END IF;

    -- Plafond par opération
    IF COALESCE(v_settings.cashier_refund_limit, 0) > 0 AND v_total_return > v_settings.cashier_refund_limit THEN
      RETURN jsonb_build_object(
        'success', false,
        'conflict', true,
        'reason', 'MANAGER_APPROVAL_REQUIRED',
        'message', 'Le montant dépasse le plafond autorisé sans validation du gérant.'
      );
    END IF;

    -- Plafond cumulé & nombre max d'opérations sur la session active
    IF p_session_id IS NOT NULL THEN
      SELECT COUNT(*), COALESCE(SUM(total_return_amount), 0)
      INTO v_session_return_count, v_session_return_sum
      FROM public.sale_returns
      WHERE store_id = p_store_id AND session_id = p_session_id;

      IF COALESCE(v_settings.cashier_max_returns_per_session, 0) > 0
         AND v_session_return_count >= v_settings.cashier_max_returns_per_session THEN
        RETURN jsonb_build_object(
          'success', false,
          'conflict', true,
          'reason', 'MANAGER_APPROVAL_REQUIRED',
          'message', 'Nombre maximum de retours par session atteint. Validation du gérant requise.'
        );
      END IF;

      IF COALESCE(v_settings.cashier_daily_refund_limit, 0) > 0
         AND (v_session_return_sum + v_total_return) > v_settings.cashier_daily_refund_limit THEN
        RETURN jsonb_build_object(
          'success', false,
          'conflict', true,
          'reason', 'MANAGER_APPROVAL_REQUIRED',
          'message', 'Plafond cumulé de remboursements sur la session dépassé. Validation du gérant requise.'
        );
      END IF;
    END IF;
  END IF;

  -- 7. Détermination du statut de remboursement
  IF p_refund_mode = 'deferred' AND v_total_return > 0 THEN
    v_refund_status := 'pending';
    v_amount_refunded := 0;
  ELSE
    v_refund_status := 'completed';
    v_amount_refunded := v_total_return;
  END IF;

  -- 8. Insertion immuable dans sale_returns
  INSERT INTO public.sale_returns (
    id, store_id, sale_id, return_type, total_return_amount, reason,
    refund_mode, refund_method, refund_status, amount_refunded,
    session_id, created_by, cashier_name, manager_approved, approved_by
  ) VALUES (
    p_return_id, p_store_id, p_sale_id, p_return_type, v_total_return, v_reason,
    p_refund_mode, CASE WHEN p_refund_mode = 'immediate' THEN COALESCE(p_refund_method, 'cash') ELSE NULL END,
    v_refund_status, v_amount_refunded,
    p_session_id, v_caller_id, p_cashier_name,
    (v_is_admin OR v_pin_ok),
    CASE WHEN v_is_admin THEN v_caller_id ELSE NULL END
  );

  -- 9. Traitement des lignes & mise à jour des stocks selon les 3 états
  FOR item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    v_item_idx := v_item_idx + 1;
    v_sale_item_id := item->>'saleItemId';
    v_req_qty := COALESCE((item->>'quantity')::NUMERIC, 0);
    v_condition := COALESCE(item->>'condition', 'intact');

    SELECT * INTO v_sale_item
    FROM public.sale_items
    WHERE id = v_sale_item_id AND sale_id = p_sale_id AND store_id = p_store_id;

    v_req_mult := COALESCE(NULLIF((item->>'unitMultiplier')::NUMERIC, 0), v_sale_item.unit_multiplier, 1);
    v_req_ref_qty := ROUND(v_req_qty * v_req_mult, 3);
    v_item_refund := COALESCE((item->>'totalRefund')::NUMERIC, ROUND(v_req_qty * v_sale_item.unit_price, 3));
    v_ret_item_id := COALESCE(
      NULLIF(TRIM(item->>'id'), ''),
      'sri_' || substr(md5(p_return_id || ':' || v_item_idx::text), 1, 16)
    );

    INSERT INTO public.sale_return_items (
      id, return_id, store_id, sale_item_id, product_id, product_name,
      quantity, unit_name, unit_multiplier, quantity_reference,
      unit_price, total_refund, condition, batch_id
    ) VALUES (
      v_ret_item_id, p_return_id, p_store_id, v_sale_item_id, v_sale_item.product_id, v_sale_item.product_name,
      v_req_qty, COALESCE(v_sale_item.unit_name, 'Unité'), v_req_mult, v_req_ref_qty,
      v_sale_item.unit_price, v_item_refund, v_condition, v_sale_item.batch_id
    )
    ON CONFLICT (id) DO NOTHING;

    IF v_sale_item.product_id IS NOT NULL AND v_sale_item.product_id <> 'custom-credit' THEN
      IF v_condition = 'intact' THEN
        -- Remise en stock vendable
        UPDATE public.products
        SET stock = stock + v_req_ref_qty, updated_at = now()
        WHERE id = v_sale_item.product_id AND store_id = p_store_id;

        -- Réintégration dans le lot FEFO d'origine si tracé
        IF v_sale_item.batch_id IS NOT NULL THEN
          UPDATE public.product_batches
          SET current_quantity = current_quantity + v_req_ref_qty, updated_at = now()
          WHERE id = v_sale_item.batch_id AND store_id = p_store_id;
        END IF;
      ELSIF v_condition = 'damaged' THEN
        -- Transfert vers le stock défectueux séparé
        UPDATE public.products
        SET defective_stock = COALESCE(defective_stock, 0) + v_req_ref_qty, updated_at = now()
        WHERE id = v_sale_item.product_id AND store_id = p_store_id;
      END IF;
      -- Si 'unrecoverable' : aucune remise en stock
    END IF;
  END LOOP;

  -- 10. Mise à jour du statut & montant retourné sur la vente (sans jamais effacer la vente)
  v_new_returned_total := LEAST(v_sale.total, COALESCE(v_sale.returned_amount, 0) + v_total_return);
  IF p_return_type = 'full_cancel' THEN
    v_new_sale_status := 'cancelled';
  ELSIF v_new_returned_total >= GREATEST(0, v_sale.total - 0.01) THEN
    v_new_sale_status := 'returned';
  ELSE
    v_new_sale_status := 'partially_returned';
  END IF;

  -- Si c'était une vente à crédit avec reste dû, réduire la dette restante d'autant
  v_new_remaining := GREATEST(0, COALESCE(v_sale.remaining_amount, 0) - v_total_return);

  UPDATE public.sales
  SET
    sale_status = v_new_sale_status,
    returned_amount = v_new_returned_total,
    remaining_amount = CASE WHEN payment_method = 'credit' THEN v_new_remaining ELSE remaining_amount END,
    payment_status = CASE
      WHEN payment_method = 'credit' AND v_new_remaining <= 0.01 THEN 'paid'
      ELSE payment_status
    END,
    cancelled_at = CASE WHEN p_return_type = 'full_cancel' THEN now() ELSE cancelled_at END,
    cancel_reason = CASE WHEN p_return_type = 'full_cancel' THEN v_reason ELSE cancel_reason END,
    updated_at = now()
  WHERE id = p_sale_id;

  -- 11. Journal d'audit inviolable
  INSERT INTO public.audit_logs (
    store_id, user_id, action, entity_type, entity_id, old_values, new_values
  ) VALUES (
    p_store_id,
    v_caller_id,
    CASE WHEN p_return_type = 'full_cancel' THEN 'SALE_CANCELLED' ELSE 'SALE_PARTIAL_RETURN' END,
    'sale',
    p_sale_id,
    jsonb_build_object('sale_status', v_sale.sale_status, 'returned_amount', v_sale.returned_amount),
    jsonb_build_object(
      'return_id', p_return_id,
      'return_type', p_return_type,
      'total_return_amount', v_total_return,
      'refund_mode', p_refund_mode,
      'refund_method', p_refund_method,
      'reason', v_reason,
      'manager_approved', (v_is_admin OR v_pin_ok)
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'already_exists', false,
    'return_id', p_return_id,
    'sale_id', p_sale_id,
    'sale_status', v_new_sale_status,
    'total_return_amount', v_total_return,
    'refund_status', v_refund_status
  );
END;
$$;

REVOKE ALL ON FUNCTION public.process_sale_return_atomic(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, UUID, TEXT, BOOLEAN, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.process_sale_return_atomic(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, UUID, TEXT, BOOLEAN, TEXT) TO authenticated;

-- ------------------------------------------------------------------------------
-- 7. RPC settle_deferred_refund_atomic (RÈGLEMENT D'UN REMBOURSEMENT DIFFÉRÉ)
-- ------------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.settle_deferred_refund_atomic(UUID, TEXT, TEXT, NUMERIC, TEXT, UUID, TEXT, TEXT);

CREATE OR REPLACE FUNCTION public.settle_deferred_refund_atomic(
  p_store_id UUID,
  p_payout_id TEXT,
  p_return_id TEXT,
  p_amount NUMERIC,
  p_payment_method TEXT DEFAULT 'cash',
  p_session_id UUID DEFAULT NULL,
  p_cashier_name TEXT DEFAULT NULL,
  p_note TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_return RECORD;
  v_existing_payout RECORD;
  v_remaining_due NUMERIC;
  v_applied NUMERIC;
  v_new_refunded NUMERIC;
  v_new_status TEXT;
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentification requise.' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.store_members
    WHERE store_id = p_store_id AND user_id = v_caller_id
  ) THEN
    RAISE EXCEPTION 'Accès refusé.' USING ERRCODE = '42501';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'is_store_subscription_active')
     AND NOT public.is_store_subscription_active(p_store_id) THEN
    RAISE EXCEPTION 'Abonnement expiré.' USING ERRCODE = 'P0001';
  END IF;

  -- Idempotence stricte sur p_payout_id
  SELECT * INTO v_existing_payout FROM public.sale_refund_payouts WHERE id = p_payout_id;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'success', true,
      'already_exists', true,
      'payout_id', p_payout_id,
      'return_id', v_existing_payout.return_id
    );
  END IF;

  SELECT * INTO v_return
  FROM public.sale_returns
  WHERE id = p_return_id AND store_id = p_store_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Retour introuvable [%].', p_return_id USING ERRCODE = 'P0002';
  END IF;

  v_remaining_due := GREATEST(0, v_return.total_return_amount - COALESCE(v_return.amount_refunded, 0));
  IF v_remaining_due <= 0.01 THEN
    RETURN jsonb_build_object(
      'success', true,
      'already_settled', true,
      'return_id', p_return_id
    );
  END IF;

  v_applied := LEAST(GREATEST(0, COALESCE(p_amount, 0)), v_remaining_due);
  IF v_applied <= 0 THEN
    RAISE EXCEPTION 'Le montant du remboursement doit être positif.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.sale_refund_payouts (
    id, store_id, return_id, amount, payment_method, session_id, paid_by, cashier_name, note
  ) VALUES (
    p_payout_id, p_store_id, p_return_id, v_applied,
    COALESCE(p_payment_method, 'cash'), p_session_id, v_caller_id, p_cashier_name, p_note
  );

  v_new_refunded := COALESCE(v_return.amount_refunded, 0) + v_applied;
  v_new_status := CASE WHEN v_new_refunded >= v_return.total_return_amount - 0.01 THEN 'completed' ELSE 'pending' END;

  UPDATE public.sale_returns
  SET amount_refunded = v_new_refunded,
      refund_status = v_new_status,
      updated_at = now()
  WHERE id = p_return_id;

  INSERT INTO public.audit_logs (
    store_id, user_id, action, entity_type, entity_id, new_values
  ) VALUES (
    p_store_id,
    v_caller_id,
    'DEFERRED_REFUND_SETTLED',
    'sale_return',
    p_return_id,
    jsonb_build_object('payout_id', p_payout_id, 'amount', v_applied, 'payment_method', p_payment_method)
  );

  RETURN jsonb_build_object(
    'success', true,
    'already_exists', false,
    'payout_id', p_payout_id,
    'return_id', p_return_id,
    'amount_refunded', v_new_refunded,
    'refund_status', v_new_status
  );
END;
$$;

REVOKE ALL ON FUNCTION public.settle_deferred_refund_atomic(UUID, TEXT, TEXT, NUMERIC, TEXT, UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.settle_deferred_refund_atomic(UUID, TEXT, TEXT, NUMERIC, TEXT, UUID, TEXT, TEXT) TO authenticated;

