-- ====================================================
-- JOMIO BACKEND – COMPLETE SQL SETUP (Version 2.0 – FINAL)
-- This single script creates all tables, ENUMs, RLS policies,
-- triggers, and functions with corrected “old” references.
-- Paste the entire block into Supabase’s SQL editor and run.
-- ====================================================

-- #############################################
-- 1. EXTENSIONS & ENUM TYPES
-- #############################################

-- 1.1. Enable UUID extension (for auth.users → profiles)
create extension if not exists "uuid-ossp";

-- 1.2. Define ENUM types for roles, statuses, etc.
create type public.user_role_enum as enum ('admin','customer','rider');
create type public.rider_status_enum as enum ('online','offline');
create type public.product_availability_enum as enum ('In Stock','Low Stock','Out of Stock');
create type public.delivery_type_enum as enum ('instant','morning','evening');
create type public.order_status_enum as enum (
  'new','processing','assigned_to_rider','out_for_delivery',
  'delivered','cancellation_requested','cancelled_by_customer','cancelled_by_admin','delivery_failed'
);



-- #############################################
-- 2. PROFILES TABLE + RLS + TRIGGERS
-- #############################################

create table if not exists public.profiles (
  id                    uuid                primary key references auth.users(id) on delete cascade,
  role                  public.user_role_enum not null default 'customer',
  full_name             text,
  phone_number          text                 unique,
  created_at            timestamptz          not null default now(),
  updated_at            timestamptz          not null default now(),
  current_rider_status  public.rider_status_enum default 'offline',
  last_known_latitude   numeric,
  last_known_longitude  numeric,
  last_location_updated_at timestamptz
);

alter table public.profiles enable row level security;

-- 2.1. RLS: Admins can SELECT any profile
create policy profiles_select_admin
  on public.profiles
  for select
  using (
    exists(
      select 1
      from public.profiles p2
      where p2.id = auth.uid() and p2.role = 'admin'
    )
  );

-- 2.2. RLS: A user can SELECT only their own profile
create policy profiles_select_own
  on public.profiles
  for select
  using ( auth.uid() = id );

-- 2.3. RLS: Only admin can INSERT directly
create policy profiles_insert_admin
  on public.profiles
  for insert
  with check (
    exists(
      select 1
      from public.profiles p2
      where p2.id = auth.uid() and p2.role = 'admin'
    )
  );

-- 2.4. RLS: Customer can update only full_name & phone_number (immutable: id, role, created_at, rider fields)
create policy profiles_update_customer
  on public.profiles
  for update
  using (
    auth.uid() = id
    AND (
      select role from public.profiles p2 where p2.id = auth.uid()
    ) = 'customer'
  )
  with check (
    auth.uid() = id
    -- must keep role unchanged
    AND role = (select role from public.profiles p2 where p2.id = auth.uid())
    -- must keep created_at unchanged
    AND created_at = (select created_at from public.profiles p2 where p2.id = auth.uid())
    -- must keep rider-specific fields unchanged because customers cannot touch them
    AND current_rider_status  = (select current_rider_status  from public.profiles p2 where p2.id = auth.uid())
    AND last_known_latitude   = (select last_known_latitude   from public.profiles p2 where p2.id = auth.uid())
    AND last_known_longitude  = (select last_known_longitude  from public.profiles p2 where p2.id = auth.uid())
    AND last_location_updated_at = (select last_location_updated_at from public.profiles p2 where p2.id = auth.uid())
    -- At least one of full_name or phone_number must change
    AND (
      full_name    is distinct from (select full_name    from public.profiles p2 where p2.id = auth.uid())
      OR phone_number is distinct from (select phone_number from public.profiles p2 where p2.id = auth.uid())
    )
  );

-- 2.5. RLS: Rider can update full_name, phone_number, current_rider_status, last_known_latitude, last_known_longitude, last_location_updated_at
create policy profiles_update_rider
  on public.profiles
  for update
  using (
    auth.uid() = id
    AND (
      select role from public.profiles p2 where p2.id = auth.uid()
    ) = 'rider'
  )
  with check (
    auth.uid() = id
    -- must keep role unchanged
    AND role = (select role from public.profiles p2 where p2.id = auth.uid())
    -- must keep created_at unchanged
    AND created_at = (select created_at from public.profiles p2 where p2.id = auth.uid())
    -- At least one of these rider‐specific fields or full_name/phone_number must change
    AND (
      full_name              is distinct from (select full_name              from public.profiles p2 where p2.id = auth.uid())
      OR phone_number         is distinct from (select phone_number         from public.profiles p2 where p2.id = auth.uid())
      OR current_rider_status is distinct from (select current_rider_status from public.profiles p2 where p2.id = auth.uid())
      OR last_known_latitude  is distinct from (select last_known_latitude  from public.profiles p2 where p2.id = auth.uid())
      OR last_known_longitude is distinct from (select last_known_longitude from public.profiles p2 where p2.id = auth.uid())
      OR last_location_updated_at is distinct from (select last_location_updated_at from public.profiles p2 where p2.id = auth.uid())
    )
  );

-- 2.6. RLS: Only admin can DELETE profiles
create policy profiles_delete_admin
  on public.profiles
  for delete
  using (
    exists(
      select 1
      from public.profiles p2
      where p2.id = auth.uid() and p2.role = 'admin'
    )
  );

-- 2.7. Trigger: update updated_at only when rider‐specific fields change
create or replace function public.update_profile_timestamp()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger trg_profiles_updated_at
  before update on public.profiles
  for each row
  when (
    old.current_rider_status is distinct from new.current_rider_status
    OR old.last_known_latitude is distinct from new.last_known_latitude
    OR old.last_known_longitude is distinct from new.last_known_longitude
    OR old.last_location_updated_at is distinct from new.last_location_updated_at
  )
  execute procedure public.update_profile_timestamp();

-- 2.8. Trigger: auto-create a profile row when a new auth.user is inserted
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  default_role public.user_role_enum := 'customer';
  fm_name text;
  fm_phone text;
begin
  fm_name := coalesce(NEW.raw_user_meta_data ->> 'full_name', '');
  fm_phone:= nullif(coalesce(NEW.raw_user_meta_data ->> 'phone_number', ''), '');

  insert into public.profiles (
    id,
    role,
    full_name,
    phone_number,
    created_at,
    updated_at
  ) values (
    NEW.id,
    default_role,
    nullif(fm_name, ''),
    fm_phone,
    now(),
    now()
  );

  return NEW;
end;
$$;

create trigger trg_handle_new_user
  after insert on auth.users
  for each row
  execute procedure public.handle_new_user();



-- #############################################
-- 3. CATEGORIES TABLE + RLS + updated_at TRIGGER
-- #############################################

create table if not exists public.categories (
  category_id   bigserial   primary key,
  name          text        not null unique,
  image_url     text        not null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

alter table public.categories enable row level security;

-- 3.1. RLS: Public (any) can SELECT
create policy categories_select_public
  on public.categories
  for select
  using ( true );

-- 3.2. RLS: Admin can INSERT
create policy categories_insert_admin
  on public.categories
  for insert
  with check (
    exists(
      select 1
      from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  );

-- 3.3. RLS: Admin can UPDATE
create policy categories_update_admin
  on public.categories
  for update
  using (
    exists(
      select 1
      from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  )
  with check (
    exists(
      select 1
      from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  );

-- 3.4. RLS: Admin can DELETE
create policy categories_delete_admin
  on public.categories
  for delete
  using (
    exists(
      select 1
      from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  );

-- 3.5. Trigger: update updated_at on change
create or replace function public.handle_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger trg_categories_updated_at
  before update on public.categories
  for each row
  execute procedure public.handle_updated_at();



-- #############################################
-- 4. TAGS TABLE + RLS + updated_at TRIGGER
-- #############################################

create table if not exists public.tags (
  tag_id       bigserial    primary key,
  name         text         not null unique,
  created_at   timestamptz  not null default now(),
  updated_at   timestamptz  not null default now()
);

alter table public.tags enable row level security;

-- 4.1. RLS: Public can SELECT
create policy tags_select_public
  on public.tags
  for select
  using ( true );

-- 4.2. RLS: Admin can INSERT
create policy tags_insert_admin
  on public.tags
  for insert
  with check (
    exists(
      select 1
      from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  );

-- 4.3. RLS: Admin can UPDATE
create policy tags_update_admin
  on public.tags
  for update
  using (
    exists(
      select 1
      from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  )
  with check (
    exists(
      select 1
      from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  );

-- 4.4. RLS: Admin can DELETE
create policy tags_delete_admin
  on public.tags
  for delete
  using (
    exists(
      select 1
      from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  );

-- 4.5. Trigger: update updated_at on change
create trigger trg_tags_updated_at
  before update on public.tags
  for each row
  execute procedure public.handle_updated_at();



-- #############################################
-- 5. PRODUCTS TABLE + RLS + updated_at TRIGGER
-- #############################################

create table if not exists public.products (
  product_id          bigserial    primary key,
  name                text         not null unique,
  description         text,
  image_url           text         not null,
  price_string        text         not null,
  numeric_price       numeric      not null,
  unit_type           text,
  category_id         bigint       not null references public.categories(category_id) on delete restrict,
  availability_status public.product_availability_enum not null default 'In Stock',
  is_active           boolean      not null default true,
  created_at          timestamptz  not null default now(),
  updated_at          timestamptz  not null default now()
);

alter table public.products enable row level security;

-- 5.1. RLS: Public can SELECT only active & in-stock
create policy products_select_public
  on public.products
  for select
  using (
    is_active = true
    and availability_status != 'Out of Stock'
  );

-- 5.2. RLS: Admin can SELECT any product
create policy products_select_admin
  on public.products
  for select
  using (
    exists(
      select 1
      from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  );

-- 5.3. RLS: Admin can INSERT
create policy products_insert_admin
  on public.products
  for insert
  with check (
    exists(
      select 1
      from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  );

-- 5.4. RLS: Admin can UPDATE
create policy products_update_admin
  on public.products
  for update
  using (
    exists(
      select 1
      from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  )
  with check (
    exists(
      select 1
      from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  );

-- 5.5. RLS: Admin can DELETE
create policy products_delete_admin
  on public.products
  for delete
  using (
    exists(
      select 1
      from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  );

-- 5.6. Trigger: update updated_at on change
create trigger trg_products_updated_at
  before update on public.products
  for each row
  execute procedure public.handle_updated_at();



-- #############################################
-- 6. PRODUCT_TAGS (JUNCTION) + RLS
-- #############################################

create table if not exists public.product_tags (
  product_id   bigint    not null references public.products(product_id) on delete cascade,
  tag_id       bigint    not null references public.tags(tag_id) on delete cascade,
  primary key (product_id, tag_id)
);

alter table public.product_tags enable row level security;

-- 6.1. RLS: Public can SELECT only if product is visible
create policy product_tags_select_public
  on public.product_tags
  for select
  using (
    exists (
      select 1
      from public.products p
      where p.product_id = public.product_tags.product_id
        and p.is_active = true
        and p.availability_status != 'Out of Stock'
    )
    and exists (
      select 1
      from public.tags t
      where t.tag_id = public.product_tags.tag_id
    )
  );

-- 6.2. RLS: Admin can INSERT product_tags
create policy product_tags_insert_admin
  on public.product_tags
  for insert
  with check (
    exists(
      select 1
      from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  );

-- 6.3. RLS: Admin can UPDATE product_tags
create policy product_tags_update_admin
  on public.product_tags
  for update
  using (
    exists(
      select 1
      from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  )
  with check (
    exists(
      select 1
      from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  );

-- 6.4. RLS: Admin can DELETE product_tags
create policy product_tags_delete_admin
  on public.product_tags
  for delete
  using (
    exists(
      select 1
      from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  );



-- #############################################
-- 7. GUEST_CUSTOMERS TABLE + RLS
-- #############################################

create table if not exists public.guest_customers (
  guest_customer_id   bigserial     primary key,
  name                text          not null,
  phone_number        text          not null,
  created_at          timestamptz   not null default now()
);

alter table public.guest_customers enable row level security;

-- 7.1. RLS: Only service_role can INSERT
create policy guest_insert_service
  on public.guest_customers
  for insert
  with check ( auth.role() = 'service_role' );

-- 7.2. RLS: Only service_role can SELECT
create policy guest_select_service
  on public.guest_customers
  for select
  using ( auth.role() = 'service_role' );

-- 7.3. RLS: Admin can SELECT all guest_customers
create policy guest_select_admin
  on public.guest_customers
  for select
  using (
    exists(
      select 1
      from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  );



-- #############################################
-- 8. ADDRESSES TABLE + RLS + updated_at TRIGGER
-- #############################################

create table if not exists public.addresses (
  address_id        bigserial     primary key,
  profile_id        uuid          not null references public.profiles(id) on delete cascade,
  address_nickname  text          not null,
  latitude          numeric       not null,
  longitude         numeric       not null,
  location_name     text          not null,
  is_default        boolean       not null default false,
  created_at        timestamptz   not null default now(),
  updated_at        timestamptz   not null default now()
);

alter table public.addresses enable row level security;

-- 8.1. RLS: Customer can SELECT only their own addresses
create policy addresses_select_own
  on public.addresses
  for select
  using ( auth.uid() = profile_id );

-- 8.2. RLS: Customer can INSERT only for themselves
create policy addresses_insert_own
  on public.addresses
  for insert
  with check ( auth.uid() = profile_id );

-- 8.3. RLS: Customer can UPDATE only their own
create policy addresses_update_own
  on public.addresses
  for update
  using ( auth.uid() = profile_id )
  with check ( auth.uid() = profile_id );

-- 8.4. RLS: Customer can DELETE only their own
create policy addresses_delete_own
  on public.addresses
  for delete
  using ( auth.uid() = profile_id );

-- 8.5. RLS: Admin can SELECT any
create policy addresses_select_admin
  on public.addresses
  for select
  using (
    exists(
      select 1
      from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  );

-- 8.6. RLS: Admin can INSERT any
create policy addresses_insert_admin
  on public.addresses
  for insert
  with check (
    exists(
      select 1
      from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  );

-- 8.7. RLS: Admin can UPDATE any
create policy addresses_update_admin
  on public.addresses
  for update
  using (
    exists(
      select 1
      from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  )
  with check (
    exists(
      select 1
      from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  );

-- 8.8. RLS: Admin can DELETE any
create policy addresses_delete_admin
  on public.addresses
  for delete
  using (
    exists(
      select 1
      from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  );

create index if not exists idx_addresses_profile_default
  on public.addresses(profile_id, is_default);

-- 8.9. Trigger: update updated_at on change
create trigger trg_addresses_updated_at
  before update on public.addresses
  for each row
  execute procedure public.handle_updated_at();



-- #############################################
-- 9. SHOP_SETTINGS TABLE + RLS + updated_at TRIGGER
-- #############################################

create table if not exists public.shop_settings (
  setting_id                      integer     primary key    default 1,
  shop_location_latitude          numeric     not null,
  shop_location_longitude         numeric     not null,
  shop_location_name              text        not null,
  offer_slider_image_urls         jsonb       not null default '[]',
  minimum_order_value             numeric     not null check (minimum_order_value >= 0),
  instant_delivery_rate_per_km    numeric     not null check (instant_delivery_rate_per_km >= 0),
  morning_delivery_cutoff_time    time        not null,
  evening_delivery_cutoff_time    time        not null,
  morning_delivery_start_time     time        not null,
  evening_delivery_start_time     time        not null,
  updated_at                      timestamptz not null default now()
);

alter table public.shop_settings enable row level security;

-- 9.1. RLS: Public can SELECT
create policy shop_settings_select_public
  on public.shop_settings
  for select
  using ( true );

-- 9.2. RLS: Admin can INSERT (only one row)
create policy shop_settings_insert_admin
  on public.shop_settings
  for insert
  with check (
    exists(
      select 1
      from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  );

-- 9.3. RLS: Admin can UPDATE
create policy shop_settings_update_admin
  on public.shop_settings
  for update
  using (
    exists(
      select 1
      from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  )
  with check (
    exists(
      select 1
      from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  );

-- 9.4. RLS: Admin can DELETE
create policy shop_settings_delete_admin
  on public.shop_settings
  for delete
  using (
    exists(
      select 1
      from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  );

-- 9.5. Insert default row if missing
insert into public.shop_settings as ss
select 1, 0, 0, 'Unknown', '[]', 0, 0, '06:00:00', '16:00:00', '06:01:00', '06:01:00', now()
where not exists (select 1 from public.shop_settings where setting_id = 1);

-- 9.6. Trigger: update updated_at on change
create trigger trg_shop_settings_updated_at
  before update on public.shop_settings
  for each row
  execute procedure public.handle_updated_at();



-- #############################################
-- 10. WISHLIST_ITEMS TABLE + RLS + updated_at TRIGGER
-- #############################################

create table if not exists public.wishlist_items (
  wishlist_item_id  bigserial    primary key,
  profile_id        uuid         not null references public.profiles(id) on delete cascade,
  product_id        bigint       not null references public.products(product_id) on delete cascade,
  added_at          timestamptz  not null default now(),
  updated_at        timestamptz  not null default now(),
  unique(profile_id, product_id)
);

alter table public.wishlist_items enable row level security;

-- 10.1. RLS: Customer can SELECT their own items
create policy wishlist_select_own
  on public.wishlist_items
  for select
  using ( auth.uid() = profile_id );

-- 10.2. RLS: Customer can INSERT their own
create policy wishlist_insert_own
  on public.wishlist_items
  for insert
  with check ( auth.uid() = profile_id );

-- 10.3. RLS: Customer can DELETE their own
create policy wishlist_delete_own
  on public.wishlist_items
  for delete
  using ( auth.uid() = profile_id );

-- 10.4. RLS: Admin can SELECT any
create policy wishlist_select_admin
  on public.wishlist_items
  for select
  using (
    exists(
      select 1
      from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  );

-- 10.5. RLS: Admin can INSERT any
create policy wishlist_insert_admin
  on public.wishlist_items
  for insert
  with check (
    exists(
      select 1
      from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  );

-- 10.6. RLS: Admin can DELETE any
create policy wishlist_delete_admin
  on public.wishlist_items
  for delete
  using (
    exists(
      select 1
      from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  );

-- 10.7. Trigger: update updated_at on change
create trigger trg_wishlist_items_updated_at
  before update on public.wishlist_items
  for each row
  execute procedure public.handle_updated_at();



-- #############################################
-- 11. ORDERS TABLE + RLS + updated_at TRIGGER
-- #############################################

create table if not exists public.orders (
  order_id                     bigserial     primary key,
  customer_profile_id          uuid          references public.profiles(id) on delete set null,
  guest_customer_id            bigint        references public.guest_customers(guest_customer_id) on delete set null,
  customer_name_on_order       text          not null,
  customer_phone_on_order      text          not null,
  delivery_latitude            numeric       not null,
  delivery_longitude           numeric       not null,
  delivery_location_name       text          not null,
  delivery_type                public.delivery_type_enum not null,
  delivery_charge              numeric       not null default 0,
  items_subtotal               numeric       not null,
  total_amount                 numeric       not null,
  status                       public.order_status_enum not null default 'new',
  payment_method               text          not null default 'COD',
  customer_notes               text,
  internal_admin_notes         text,
  assigned_rider_profile_id    uuid          references public.profiles(id) on delete set null,
  ordered_at                   timestamptz   not null default now(),
  processed_at                 timestamptz,
  assigned_at                  timestamptz,
  out_for_delivery_at          timestamptz,
  delivered_at                 timestamptz,
  cancelled_at                 timestamptz,
  shop_location_at_order_time_lat  numeric    not null,
  shop_location_at_order_time_lon  numeric    not null,
  shop_location_name_at_order_time text       not null,
  updated_at                   timestamptz   not null default now()
);

alter table public.orders enable row level security;

-- 11.1. RLS: Customer can INSERT their own or service_role (guest)
create policy orders_insert_customer_or_service
  on public.orders
  for insert
  with check (
    (
      auth.uid() is not null
      and customer_profile_id = auth.uid()
    )
    OR
    (
      auth.role() = 'service_role'
    )
  );

-- 11.2. RLS: Customer can SELECT only their own
create policy orders_select_customer
  on public.orders
  for select
  using ( customer_profile_id = auth.uid() );

-- 11.3. RLS: Customer can UPDATE only to request cancellation
create policy orders_update_customer_cancel_request
  on public.orders
  for update
  using (
    customer_profile_id = auth.uid()
    AND status in ('new','processing')
  )
  with check (
    status = 'cancellation_requested'
    AND customer_profile_id = auth.uid()
  );

-- 11.4. RLS: Rider can SELECT only assigned orders
create policy orders_select_rider
  on public.orders
  for select
  using ( assigned_rider_profile_id = auth.uid() );

-- 11.5. RLS: Rider can UPDATE only valid status transitions, enforcing immutability
drop policy if exists orders_update_rider on public.orders;
create policy orders_update_rider
  on public.orders
  for update
  using (
    assigned_rider_profile_id = auth.uid()
    AND status in ('assigned_to_rider','out_for_delivery')
  )
  with check (
    assigned_rider_profile_id = auth.uid()
    AND (
      -- CASE 1: 'assigned_to_rider' → 'out_for_delivery'
      (
        (select status          from public.orders o2 where o2.order_id = order_id) = 'assigned_to_rider'
        AND status = 'out_for_delivery'
        AND out_for_delivery_at is not null
        AND delivered_at is null
        AND cancelled_at is null
        -- enforce immutability of all other fields
        AND customer_name_on_order             = (select customer_name_on_order             from public.orders o2 where o2.order_id = order_id)
        AND customer_phone_on_order            = (select customer_phone_on_order            from public.orders o2 where o2.order_id = order_id)
        AND delivery_latitude                  = (select delivery_latitude                  from public.orders o2 where o2.order_id = order_id)
        AND delivery_longitude                 = (select delivery_longitude                 from public.orders o2 where o2.order_id = order_id)
        AND delivery_location_name             = (select delivery_location_name             from public.orders o2 where o2.order_id = order_id)
        AND delivery_type                      = (select delivery_type                      from public.orders o2 where o2.order_id = order_id)
        AND delivery_charge                    = (select delivery_charge                    from public.orders o2 where o2.order_id = order_id)
        AND items_subtotal                     = (select items_subtotal                     from public.orders o2 where o2.order_id = order_id)
        AND total_amount                       = (select total_amount                       from public.orders o2 where o2.order_id = order_id)
        AND customer_notes                     = (select customer_notes                     from public.orders o2 where o2.order_id = order_id)
        AND internal_admin_notes               = (select internal_admin_notes               from public.orders o2 where o2.order_id = order_id)
        AND assigned_rider_profile_id          = (select assigned_rider_profile_id          from public.orders o2 where o2.order_id = order_id)
        AND shop_location_at_order_time_lat    = (select shop_location_at_order_time_lat    from public.orders o2 where o2.order_id = order_id)
        AND shop_location_at_order_time_lon    = (select shop_location_at_order_time_lon    from public.orders o2 where o2.order_id = order_id)
        AND shop_location_name_at_order_time   = (select shop_location_name_at_order_time   from public.orders o2 where o2.order_id = order_id)
        AND processed_at                       = (select processed_at                       from public.orders o2 where o2.order_id = order_id)
        AND out_for_delivery_at                = (select out_for_delivery_at                from public.orders o2 where o2.order_id = order_id)
        AND delivered_at                       = (select delivered_at                       from public.orders o2 where o2.order_id = order_id)
        AND cancelled_at                       = (select cancelled_at                       from public.orders o2 where o2.order_id = order_id)
      )
      OR
      -- CASE 2: 'out_for_delivery' → 'delivered'
      (
        (select status from public.orders o2 where o2.order_id = order_id) = 'out_for_delivery'
        AND status = 'delivered'
        AND delivered_at is not null
        AND cancelled_at is null
        AND out_for_delivery_at = (select out_for_delivery_at from public.orders o2 where o2.order_id = order_id)
        -- enforce immutability of all other fields
        AND customer_name_on_order             = (select customer_name_on_order             from public.orders o2 where o2.order_id = order_id)
        AND customer_phone_on_order            = (select customer_phone_on_order            from public.orders o2 where o2.order_id = order_id)
        AND delivery_latitude                  = (select delivery_latitude                  from public.orders o2 where o2.order_id = order_id)
        AND delivery_longitude                 = (select delivery_longitude                 from public.orders o2 where o2.order_id = order_id)
        AND delivery_location_name             = (select delivery_location_name             from public.orders o2 where o2.order_id = order_id)
        AND delivery_type                      = (select delivery_type                      from public.orders o2 where o2.order_id = order_id)
        AND delivery_charge                    = (select delivery_charge                    from public.orders o2 where o2.order_id = order_id)
        AND items_subtotal                     = (select items_subtotal                     from public.orders o2 where o2.order_id = order_id)
        AND total_amount                       = (select total_amount                       from public.orders o2 where o2.order_id = order_id)
        AND customer_notes                     = (select customer_notes                     from public.orders o2 where o2.order_id = order_id)
        AND internal_admin_notes               = (select internal_admin_notes               from public.orders o2 where o2.order_id = order_id)
        AND assigned_rider_profile_id          = (select assigned_rider_profile_id          from public.orders o2 where o2.order_id = order_id)
        AND shop_location_at_order_time_lat    = (select shop_location_at_order_time_lat    from public.orders o2 where o2.order_id = order_id)
        AND shop_location_at_order_time_lon    = (select shop_location_at_order_time_lon    from public.orders o2 where o2.order_id = order_id)
        AND shop_location_name_at_order_time   = (select shop_location_name_at_order_time   from public.orders o2 where o2.order_id = order_id)
        AND processed_at                       = (select processed_at                       from public.orders o2 where o2.order_id = order_id)
        AND out_for_delivery_at                = (select out_for_delivery_at                from public.orders o2 where o2.order_id = order_id)
        AND delivered_at                       = (select delivered_at                       from public.orders o2 where o2.order_id = order_id)
        AND cancelled_at                       = (select cancelled_at                       from public.orders o2 where o2.order_id = order_id)
      )
      OR
      -- CASE 3: 'out_for_delivery' → 'delivery_failed'
      (
        (select status from public.orders o2 where o2.order_id = order_id) = 'out_for_delivery'
        AND status = 'delivery_failed'
        AND delivered_at is null
        AND cancelled_at is null
        AND out_for_delivery_at = (select out_for_delivery_at from public.orders o2 where o2.order_id = order_id)
        -- Rider may append to internal_admin_notes
        AND internal_admin_notes LIKE (select internal_admin_notes from public.orders o2 where o2.order_id = order_id) || '%'
        -- enforce immutability of all other fields
        AND customer_name_on_order             = (select customer_name_on_order             from public.orders o2 where o2.order_id = order_id)
        AND customer_phone_on_order            = (select customer_phone_on_order            from public.orders o2 where o2.order_id = order_id)
        AND delivery_latitude                  = (select delivery_latitude                  from public.orders o2 where o2.order_id = order_id)
        AND delivery_longitude                 = (select delivery_longitude                 from public.orders o2 where o2.order_id = order_id)
        AND delivery_location_name             = (select delivery_location_name             from public.orders o2 where o2.order_id = order_id)
        AND delivery_type                      = (select delivery_type                      from public.orders o2 where o2.order_id = order_id)
        AND delivery_charge                    = (select delivery_charge                    from public.orders o2 where o2.order_id = order_id)
        AND items_subtotal                     = (select items_subtotal                     from public.orders o2 where o2.order_id = order_id)
        AND total_amount                       = (select total_amount                       from public.orders o2 where o2.order_id = order_id)
        AND assigned_rider_profile_id          = (select assigned_rider_profile_id          from public.orders o2 where o2.order_id = order_id)
        AND shop_location_at_order_time_lat    = (select shop_location_at_order_time_lat    from public.orders o2 where o2.order_id = order_id)
        AND shop_location_at_order_time_lon    = (select shop_location_at_order_time_lon    from public.orders o2 where o2.order_id = order_id)
        AND shop_location_name_at_order_time   = (select shop_location_name_at_order_time   from public.orders o2 where o2.order_id = order_id)
        AND processed_at                       = (select processed_at                       from public.orders o2 where o2.order_id = order_id)
        AND out_for_delivery_at                = (select out_for_delivery_at                from public.orders o2 where o2.order_id = order_id)
        AND delivered_at                       = (select delivered_at                       from public.orders o2 where o2.order_id = order_id)
        AND cancelled_at                       = (select cancelled_at                       from public.orders o2 where o2.order_id = order_id)
      )
    )
  );

-- 11.6. RLS: Admin can SELECT any order
create policy orders_select_admin
  on public.orders
  for select
  using (
    exists(
      select 1
      from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  );

-- 11.7. RLS: Admin can INSERT any order
create policy orders_insert_admin
  on public.orders
  for insert
  with check (
    exists(
      select 1
      from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  );

-- 11.8. RLS: Admin can UPDATE any order
create policy orders_update_admin
  on public.orders
  for update
  using (
    exists(
      select 1
      from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  )
  with check (
    exists(
      select 1
      from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  );

-- 11.9. RLS: Admin can DELETE any order
create policy orders_delete_admin
  on public.orders
  for delete
  using (
    exists(
      select 1
      from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  );

-- 11.10. Trigger: update updated_at on change
create trigger trg_orders_updated_at
  before update on public.orders
  for each row
  execute procedure public.handle_updated_at();

-- 11.11. Indexes for performance
create index if not exists idx_orders_status on public.orders(status);
create index if not exists idx_orders_customer on public.orders(customer_profile_id);
create index if not exists idx_orders_rider on public.orders(assigned_rider_profile_id);
create index if not exists idx_orders_ordered_at on public.orders(ordered_at);



-- #############################################
-- 12. ORDER_ITEMS TABLE + RLS + updated_at TRIGGER
-- #############################################

create table if not exists public.order_items (
  order_item_id            bigserial    primary key,
  order_id                 bigint        not null references public.orders(order_id) on delete cascade,
  product_id               bigint        not null references public.products(product_id),
  quantity                 integer       not null check (quantity > 0),
  price_at_purchase        numeric       not null,
  product_name_at_purchase text          not null,
  product_image_url_at_purchase text,
  product_price_string_at_purchase text,
  created_at               timestamptz   not null default now(),
  updated_at               timestamptz   not null default now()
);

alter table public.order_items enable row level security;

-- 12.1. RLS: Customer can SELECT items for their own orders
create policy order_items_select_customer
  on public.order_items
  for select
  using (
    exists(
      select 1
      from public.orders o
      where o.order_id = public.order_items.order_id
        and o.customer_profile_id = auth.uid()
    )
  );

-- 12.2. RLS: Rider can SELECT items for their assigned orders
create policy order_items_select_rider
  on public.order_items
  for select
  using (
    exists(
      select 1
      from public.orders o
      where o.order_id = public.order_items.order_id
        and o.assigned_rider_profile_id = auth.uid()
    )
  );

-- 12.3. RLS: Admin can SELECT any item
create policy order_items_select_admin
  on public.order_items
  for select
  using (
    exists(
      select 1
      from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  );

-- 12.4. RLS: service_role can INSERT items (via create_guest_order)
create policy order_items_insert_service
  on public.order_items
  for insert
  with check ( auth.role() = 'service_role' );

-- 12.5. RLS: Admin can UPDATE any item
create policy order_items_update_admin
  on public.order_items
  for update
  using (
    exists(
      select 1
      from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  )
  with check (
    exists(
      select 1
      from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  );

-- 12.6. RLS: Admin can DELETE any item
create policy order_items_delete_admin
  on public.order_items
  for delete
  using (
    exists(
      select 1
      from public.profiles p
      where p.id = auth.uid() and p.role = 'admin'
    )
  );

-- 12.7. Trigger: update updated_at on change
create trigger trg_order_items_updated_at
  before update on public.order_items
  for each row
  execute procedure public.handle_updated_at();

create index if not exists idx_order_items_order on public.order_items(order_id);



-- #############################################
-- 13. EDGE FUNCTION: calculate_delivery_charge
-- #############################################

drop function if exists public.calculate_delivery_charge(numeric, numeric);

create or replace function public.calculate_delivery_charge(
  p_customer_lat numeric,
  p_customer_lon numeric
) returns jsonb
language plpgsql
security definer
set role service_role
as $$
declare
  v_shop_lat numeric;
  v_shop_lon numeric;
  v_rate_per_km numeric;
  v_distance_km numeric;
  v_charge numeric;
begin
  select shop_location_latitude, shop_location_longitude, instant_delivery_rate_per_km
  into v_shop_lat, v_shop_lon, v_rate_per_km
  from public.shop_settings where setting_id = 1;

  -- Haversine formula:
  v_distance_km := (
    6371 * acos(
      cos(radians(v_shop_lat)) * cos(radians(p_customer_lat))
      * cos(radians(p_customer_lon) - radians(v_shop_lon))
      + sin(radians(v_shop_lat)) * sin(radians(p_customer_lat))
    )
  );

  v_charge := v_distance_km * v_rate_per_km;

  return jsonb_build_object(
    'delivery_charge', round(v_charge::numeric, 2),
    'estimated_distance_km', round(v_distance_km::numeric, 2)
  );
end;
$$;

grant execute on function public.calculate_delivery_charge(numeric, numeric) to public;



-- #############################################
-- 14. EDGE FUNCTION: get_available_delivery_options
-- #############################################

drop function if exists public.get_available_delivery_options();

create or replace function public.get_available_delivery_options()
returns jsonb
language plpgsql
security definer
set role service_role
as $$
declare
  v_now timestamptz := now() at time zone 'UTC';
  v_time time := v_now::time;
  v_cutoff_morning time;
  v_cutoff_evening time;
  v_start_morning time;
  v_start_evening time;
  v_offer jsonb := '[]'::jsonb;
  v_obj jsonb;
begin
  select
    morning_delivery_cutoff_time,
    evening_delivery_cutoff_time,
    morning_delivery_start_time,
    evening_delivery_start_time
  into
    v_cutoff_morning,
    v_cutoff_evening,
    v_start_morning,
    v_start_evening
  from public.shop_settings where setting_id = 1;

  -- Always include Instant
  v_offer := v_offer || jsonb_build_object(
    'type','instant',
    'charge_type','variable',
    'label','Instant Delivery (30–45 min)'
  );

  -- Morning Slot: if time ≥ start_morning OR time ≤ cutoff_morning
  if (v_time >= v_start_morning) OR (v_time <= v_cutoff_morning) then
    v_obj := jsonb_build_object(
      'type','morning',
      'charge', 0,
      'label','Morning Delivery (Tomorrow)'
    );
    v_offer := v_offer || v_obj;
  end if;

  -- Evening Slot: if start_evening ≤ time ≤ cutoff_evening
  if (v_time >= v_start_evening AND v_time <= v_cutoff_evening) then
    v_obj := jsonb_build_object(
      'type','evening',
      'charge', 0,
      'label','Evening Delivery (Today)'
    );
    v_offer := v_offer || v_obj;
  end if;

  return v_offer;
end;
$$;

grant execute on function public.get_available_delivery_options() to public;



-- #############################################
-- 15. EDGE FUNCTION: create_guest_order
-- #############################################

drop function if exists public.create_guest_order(
  text, text, numeric, numeric, text, public.delivery_type_enum, jsonb
);

create or replace function public.create_guest_order(
  p_name text,
  p_phone text,
  p_delivery_lat numeric,
  p_delivery_lon numeric,
  p_delivery_location_name text,
  p_delivery_type public.delivery_type_enum,
  p_cart jsonb
) returns jsonb
language plpgsql
security definer
set role service_role
as $$
declare
  v_guest_id bigint;
  v_order_id bigint;
  v_subtotal numeric := 0;
  v_shop_lat numeric;
  v_shop_lon numeric;
  v_shop_name text;
  v_row jsonb;
  v_charge_rec jsonb;
  v_delivery_charge numeric := 0;
  v_total_amount numeric := 0;
begin
  -- 15.1. Insert guest_customer
  insert into public.guest_customers (name, phone_number)
  values (p_name, p_phone)
  returning guest_customer_id into v_guest_id;

  -- 15.2. Fetch shop settings
  select shop_location_latitude, shop_location_longitude, shop_location_name
  into v_shop_lat, v_shop_lon, v_shop_name
  from public.shop_settings where setting_id = 1;

  -- 15.3. Compute items_subtotal
  for v_row in select * from jsonb_to_recordset(p_cart) as x(product_id bigint, quantity integer) loop
    declare v_price numeric;
    begin
      select numeric_price into v_price
      from public.products
      where product_id = v_row.product_id;
      v_subtotal := v_subtotal + (v_price * v_row.quantity);
    end;
  end loop;

  -- 15.4. Calculate delivery_charge if instant
  if p_delivery_type = 'instant' then
    v_charge_rec := public.calculate_delivery_charge(p_delivery_lat, p_delivery_lon);
    v_delivery_charge := (v_charge_rec ->> 'delivery_charge')::numeric;
    v_total_amount := v_subtotal + v_delivery_charge;
  else
    v_total_amount := v_subtotal;
  end if;

  -- 15.5. Insert order
  insert into public.orders (
    guest_customer_id,
    customer_name_on_order,
    customer_phone_on_order,
    delivery_latitude,
    delivery_longitude,
    delivery_location_name,
    delivery_type,
    delivery_charge,
    items_subtotal,
    total_amount,
    shop_location_at_order_time_lat,
    shop_location_at_order_time_lon,
    shop_location_name_at_order_time
  ) values (
    v_guest_id,
    p_name,
    p_phone,
    p_delivery_lat,
    p_delivery_lon,
    p_delivery_location_name,
    p_delivery_type,
    coalesce(v_delivery_charge,0),
    v_subtotal,
    v_total_amount,
    v_shop_lat,
    v_shop_lon,
    v_shop_name
  ) returning order_id into v_order_id;

  -- 15.6. Insert order_items
  for v_row in select * from jsonb_to_recordset(p_cart) as x(product_id bigint, quantity integer) loop
    declare p_rec record;
    begin
      select
        product_id,
        numeric_price,
        name     as product_name_at_purchase,
        image_url as product_image_url_at_purchase,
        price_string as product_price_string_at_purchase
      into p_rec
      from public.products
      where product_id = v_row.product_id;

      insert into public.order_items (
        order_id,
        product_id,
        quantity,
        price_at_purchase,
        product_name_at_purchase,
        product_image_url_at_purchase,
        product_price_string_at_purchase
      )
      values (
        v_order_id,
        p_rec.product_id,
        v_row.quantity,
        p_rec.numeric_price,
        p_rec.product_name_at_purchase,
        p_rec.product_image_url_at_purchase,
        p_rec.product_price_string_at_purchase
      );
    end;
  end loop;

  -- 15.7. Return summary
  return jsonb_build_object(
    'order_id', v_order_id,
    'items_subtotal', v_subtotal,
    'delivery_charge', coalesce(v_delivery_charge,0),
    'total_amount', v_total_amount
  );
end;
$$;

grant execute on function public.create_guest_order(
  text, text, numeric, numeric, text, public.delivery_type_enum, jsonb
) to public;



-- #############################################
-- 16. ENABLE REALTIME FOR ORDERS
-- #############################################

alter publication supabase_realtime
  add table public.orders;

-- (Add other tables here if desired, e.g. products, categories, etc.)



-- #############################################
-- END OF SCRIPT
-- #############################################









-- #############################################
-- EDGE FUNCTION STUB: create_authenticated_order (PL/pgSQL) - CORRECTED
-- For authenticated users.
-- IMPORTANT: If calling this via supabase.functions.invoke(), it's better
-- to write it as a Deno/Node.js Edge Function and include CORS headers
-- within that Deno/Node.js function code itself.
-- If calling this PL/pgSQL function via supabase.rpc(), ensure Supabase API (PostgREST)
-- CORS settings are correctly configured for your frontend origins.
-- #############################################

DROP FUNCTION IF EXISTS public.create_authenticated_order(numeric, numeric, text, public.delivery_type_enum, jsonb, text);

CREATE OR REPLACE FUNCTION public.create_authenticated_order(
  p_delivery_lat numeric,
  p_delivery_lon numeric,
  p_delivery_location_name text,
  p_delivery_type public.delivery_type_enum,
  p_cart jsonb, -- e.g., '[{"product_id": 1, "quantity": 2}, {"product_id": 3, "quantity": 1}]'
  p_customer_notes text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
AS $$
DECLARE
  v_profile_id uuid := auth.uid(); -- Get ID of the currently authenticated user
  v_customer_name text;
  v_customer_phone text;
  v_order_id bigint;
  v_subtotal numeric := 0;
  v_shop_lat numeric;
  v_shop_lon numeric;
  v_shop_name text;
  v_cart_item jsonb; -- Changed from v_row to avoid conflict if v_row is used elsewhere
  v_charge_rec jsonb;
  v_delivery_charge numeric := 0;
  v_total_amount numeric := 0;
  v_product_record record;
  v_min_order_value numeric;
BEGIN
  -- 1. Ensure user is authenticated
  IF v_profile_id IS NULL THEN
    RAISE EXCEPTION 'User must be authenticated to create an order.';
  END IF;

  -- 2. Get customer details from their profile
  SELECT full_name, phone_number
  INTO v_customer_name, v_customer_phone
  FROM public.profiles
  WHERE id = v_profile_id;

  IF NOT FOUND THEN -- Check if the profile was actually found
    RAISE EXCEPTION 'Customer profile not found for ID %.', v_profile_id;
  END IF;
  IF v_customer_name IS NULL OR v_customer_phone IS NULL THEN -- Or any other essential profile fields
    RAISE EXCEPTION 'Customer profile is incomplete (name or phone missing) for ID %.', v_profile_id;
  END IF;

  -- 3. Fetch shop settings
  SELECT
    shop_location_latitude,
    shop_location_longitude,
    shop_location_name,
    minimum_order_value
  INTO
    v_shop_lat,
    v_shop_lon,
    v_shop_name,
    v_min_order_value
  FROM public.shop_settings
  WHERE setting_id = 1; -- Assuming setting_id is always 1

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Shop settings not found. Please configure shop_settings.';
  END IF;

  -- 4. Compute items_subtotal and validate products
  FOR v_cart_item IN SELECT * FROM jsonb_array_elements(p_cart) LOOP
    SELECT numeric_price, name, image_url, price_string
    INTO v_product_record
    FROM public.products
    WHERE products.product_id = (v_cart_item->>'product_id')::bigint
      AND products.is_active = TRUE
      AND products.availability_status <> 'Out of Stock';

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Product ID % not found, is inactive, or out of stock.', (v_cart_item->>'product_id');
    END IF;
    IF (v_cart_item->>'quantity')::integer <= 0 THEN
        RAISE EXCEPTION 'Quantity for product ID % must be positive.', (v_cart_item->>'product_id');
    END IF;

    v_subtotal := v_subtotal + (v_product_record.numeric_price * (v_cart_item->>'quantity')::integer);
  END LOOP;

  -- 5. Check Minimum Order Value (Backend check)
  IF v_subtotal < v_min_order_value THEN
    RAISE EXCEPTION 'Order subtotal % is less than minimum order value %.', v_subtotal, v_min_order_value;
  END IF;

  -- 6. Calculate delivery_charge if instant
  IF p_delivery_type = 'instant' THEN
    -- Call the existing public.calculate_delivery_charge function
    v_charge_rec := public.calculate_delivery_charge(p_delivery_lat, p_delivery_lon);
    v_delivery_charge := (v_charge_rec ->> 'delivery_charge')::numeric;
    v_delivery_charge := COALESCE(v_delivery_charge, 0); -- Ensure it's not null
  ELSE
    v_delivery_charge := 0;
  END IF;
  v_total_amount := v_subtotal + v_delivery_charge;

  -- 7. Insert order
  INSERT INTO public.orders (
    customer_profile_id,
    -- guest_customer_id is NULL for authenticated users
    customer_name_on_order,
    customer_phone_on_order,
    delivery_latitude,
    delivery_longitude,
    delivery_location_name,
    delivery_type,
    delivery_charge,
    items_subtotal,
    total_amount,
    payment_method, -- Default 'COD' from table definition
    customer_notes,
    shop_location_at_order_time_lat,
    shop_location_at_order_time_lon,
    shop_location_name_at_order_time
    -- status default is 'new' from table definition
    -- ordered_at default is now() from table definition
    -- updated_at default is now() from table definition
  ) VALUES (
    v_profile_id,
    v_customer_name,
    v_customer_phone,
    p_delivery_lat,
    p_delivery_lon,
    p_delivery_location_name,
    p_delivery_type,
    v_delivery_charge,
    v_subtotal,
    v_total_amount,
    'COD', -- Explicitly set as per V2.0 spec, though table has default
    p_customer_notes,
    v_shop_lat,
    v_shop_lon,
    v_shop_name
  ) RETURNING orders.order_id INTO v_order_id; -- Specify orders.order_id for clarity

  -- 8. Insert order_items
  FOR v_cart_item IN SELECT * FROM jsonb_array_elements(p_cart) LOOP
    -- Fetch product details again to ensure they are captured at purchase time
    SELECT numeric_price, name, image_url, price_string
    INTO v_product_record
    FROM public.products
    WHERE products.product_id = (v_cart_item->>'product_id')::bigint;

    INSERT INTO public.order_items (
      order_id,
      product_id,
      quantity,
      price_at_purchase,
      product_name_at_purchase,
      product_image_url_at_purchase,
      product_price_string_at_purchase
      -- created_at default is now()
      -- updated_at default is now()
    ) VALUES (
      v_order_id,
      (v_cart_item->>'product_id')::bigint,
      (v_cart_item->>'quantity')::integer,
      v_product_record.numeric_price,
      v_product_record.name,
      v_product_record.image_url,
      v_product_record.price_string
    );
  END LOOP;

  -- 9. Return summary
  RETURN jsonb_build_object(
    'order_id', v_order_id,
    'items_subtotal', v_subtotal,
    'delivery_charge', v_delivery_charge,
    'total_amount', v_total_amount,
    'message', 'Order placed successfully for authenticated user.'
  );

EXCEPTION
  WHEN OTHERS THEN
    -- Consider logging more details if possible, or re-raising with more context
    RAISE WARNING 'Error in create_authenticated_order: %', SQLERRM; -- Log to PostgreSQL logs
    RETURN jsonb_build_object('error', SQLERRM, 'details', SQLSTATE);
END;
$$;

-- Grant execute permission to authenticated users
GRANT EXECUTE ON FUNCTION public.create_authenticated_order(numeric, numeric, text, public.delivery_type_enum, jsonb, text) TO authenticated;





