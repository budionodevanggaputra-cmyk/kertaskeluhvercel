-- ============================================================
-- Kertas Keluh — skema database Supabase (PostgreSQL)
--
-- Cara pakai:
--   1. Buka Supabase Dashboard -> SQL Editor -> New query.
--   2. Tempel seluruh isi file ini, lalu klik Run.
--   3. File ini idempotent: boleh dijalankan ulang kapan saja.
--
-- Model keamanan singkat:
--   * Tabel kk_notes hanya boleh DIBACA publik (papan cerita memang publik).
--   * Semua penulisan lewat fungsi RPC yang memeriksa token rahasia
--     milik tiap pengguna, sehingga orang lain tidak bisa mengubah /
--     menghapus cerita yang bukan miliknya.
--   * PIN tidak pernah disimpan mentah dan tidak pernah dikirim balik
--     ke browser (disimpan sebagai hash + salt di kk_users yang terkunci).
-- ============================================================

-- ------------------------------------------------------------
-- 1. Tabel
-- ------------------------------------------------------------

create table if not exists public.kk_users (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  name_lower text not null unique,
  pin_hash text,
  created_at timestamptz not null default now(),
  constraint kk_users_name_len check (char_length(name) between 2 and 24)
);

create table if not exists public.kk_tokens (
  token_hash text primary key,
  user_id uuid not null references public.kk_users (id) on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists kk_tokens_user_idx on public.kk_tokens (user_id);

create table if not exists public.kk_notes (
  id uuid primary key default gen_random_uuid(),
  html text not null default '',
  image text,
  color text not null default 'butter',
  rotation numeric(4, 1) not null default 0,
  seed integer not null default 0,
  paid boolean not null default true,
  author_id text not null default 'anonymous',
  author_name text not null default 'Anonim',
  created_at timestamptz not null default now(),
  updated_at timestamptz,
  constraint kk_notes_color_valid check (color in ('butter', 'rose', 'sky', 'sage', 'lilac')),
  constraint kk_notes_html_len check (char_length(html) <= 6000),
  constraint kk_notes_image_len check (image is null or char_length(image) <= 1500000),
  constraint kk_notes_author_len check (char_length(author_name) <= 40)
);
create index if not exists kk_notes_created_idx on public.kk_notes (created_at desc);

-- ------------------------------------------------------------
-- 2. Kunci akses tabel
--    anon = pengunjung biasa (publishable key), authenticated = user Supabase Auth.
-- ------------------------------------------------------------

alter table public.kk_users enable row level security;
alter table public.kk_tokens enable row level security;
alter table public.kk_notes enable row level security;

revoke all on public.kk_users from anon, authenticated;
revoke all on public.kk_tokens from anon, authenticated;
revoke all on public.kk_notes from anon, authenticated;

grant select on public.kk_notes to anon, authenticated;

drop policy if exists "kk_notes_public_read" on public.kk_notes;
create policy "kk_notes_public_read"
  on public.kk_notes
  for select
  to anon, authenticated
  using (true);

-- ------------------------------------------------------------
-- 3. Fungsi bantu
-- ------------------------------------------------------------

-- Hash SHA-256 (hex). Dipakai untuk token & PIN, tanpa perlu pgcrypto.
create or replace function public.kk_hash(p_value text)
returns text
language sql
immutable
set search_path = ''
as $$
  select encode(sha256(convert_to(coalesce(p_value, ''), 'UTF8')), 'hex');
$$;

-- Ubah token rahasia menjadi user id (null kalau token tidak dikenal).
create or replace function public.kk_user_from_token(p_token text)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
begin
  if p_token is null or char_length(p_token) < 24 then
    return null;
  end if;

  select t.user_id
    into v_uid
    from public.kk_tokens t
   where t.token_hash = public.kk_hash(p_token)
   limit 1;

  return v_uid;
end;
$$;

-- ------------------------------------------------------------
-- 4. Masuk / buat akun
--    p_token dibuat di browser (acak) dan disimpan sebagai hash.
-- ------------------------------------------------------------

create or replace function public.kk_login(p_name text, p_pin text, p_token text)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text := btrim(coalesce(p_name, ''));
  v_pin text := coalesce(p_pin, '');
  v_id uuid;
  v_pin_hash text;
  v_salt text;
  v_final_name text;
begin
  if char_length(v_name) < 2 or char_length(v_name) > 24 then
    raise exception 'NAMA_TIDAK_VALID' using errcode = 'P0001';
  end if;

  if p_token is null or char_length(p_token) < 24 then
    raise exception 'TOKEN_TIDAK_VALID' using errcode = 'P0001';
  end if;

  select u.id, u.pin_hash
    into v_id, v_pin_hash
    from public.kk_users u
   where u.name_lower = lower(v_name)
   limit 1;

  if v_id is null then
    if v_pin <> '' then
      v_salt := replace(gen_random_uuid()::text, '-', '');
      v_pin_hash := v_salt || ':' || public.kk_hash(v_salt || ':' || v_pin);
    else
      v_pin_hash := null;
    end if;

    insert into public.kk_users (name, name_lower, pin_hash)
    values (v_name, lower(v_name), v_pin_hash)
    returning id, name into v_id, v_final_name;
  else
    if v_pin_hash is not null then
      if v_pin = ''
         or public.kk_hash(split_part(v_pin_hash, ':', 1) || ':' || v_pin)
            <> split_part(v_pin_hash, ':', 2) then
        raise exception 'PIN_SALAH' using errcode = 'P0001';
      end if;
    end if;

    select u.name into v_final_name from public.kk_users u where u.id = v_id;
  end if;

  -- Simpan token perangkat ini (boleh banyak perangkat sekaligus).
  insert into public.kk_tokens (token_hash, user_id)
  values (public.kk_hash(p_token), v_id)
  on conflict (token_hash) do update
    set user_id = excluded.user_id,
        created_at = now();

  -- Bersihkan token yang sudah lama tidak dipakai.
  delete from public.kk_tokens where created_at < now() - interval '180 days';

  return json_build_object('id', v_id, 'name', v_final_name);
end;
$$;

-- ------------------------------------------------------------
-- 5. Tulis cerita
-- ------------------------------------------------------------

create or replace function public.kk_publish_note(
  p_token text,
  p_html text,
  p_image text,
  p_color text,
  p_rotation numeric,
  p_seed integer
)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.kk_user_from_token(p_token);
  v_id uuid;
  v_author_id text;
  v_author_name text;
  v_recent bigint;
begin
  if p_color is null or p_color not in ('butter', 'rose', 'sky', 'sage', 'lilac') then
    raise exception 'WARNA_TIDAK_VALID' using errcode = 'P0001';
  end if;

  if v_uid is null then
    v_author_id := 'anonymous';
    v_author_name := 'Anonim';
  else
    v_author_id := v_uid::text;

    select u.name into v_author_name from public.kk_users u where u.id = v_uid;

    -- Batas wajar anti-spam: maksimal 12 cerita per jam per akun.
    select count(*)
      into v_recent
      from public.kk_notes n
     where n.author_id = v_author_id
       and n.created_at > now() - interval '1 hour';

    if v_recent >= 12 then
      raise exception 'TERLALU_SERING' using errcode = 'P0001';
    end if;
  end if;

  insert into public.kk_notes (html, image, color, rotation, seed, author_id, author_name)
  values (
    left(coalesce(p_html, ''), 6000),
    nullif(left(coalesce(p_image, ''), 1500000), ''),
    p_color,
    round(greatest(-3, least(3, coalesce(p_rotation, 0)))::numeric, 1),
    coalesce(p_seed, 0),
    v_author_id,
    left(coalesce(v_author_name, 'Anonim'), 40)
  )
  returning id into v_id;

  return (select to_json(n) from public.kk_notes n where n.id = v_id);
end;
$$;

create or replace function public.kk_update_note(
  p_token text,
  p_id uuid,
  p_html text,
  p_image text,
  p_color text
)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.kk_user_from_token(p_token);
  v_owner text;
begin
  if v_uid is null then
    raise exception 'PERLU_MASUK' using errcode = 'P0001';
  end if;

  if p_color is null or p_color not in ('butter', 'rose', 'sky', 'sage', 'lilac') then
    raise exception 'WARNA_TIDAK_VALID' using errcode = 'P0001';
  end if;

  select n.author_id into v_owner from public.kk_notes n where n.id = p_id;

  if v_owner is null then
    raise exception 'TIDAK_DITEMUKAN' using errcode = 'P0001';
  end if;

  if v_owner <> v_uid::text then
    raise exception 'BUKAN_MILIKMU' using errcode = 'P0001';
  end if;

  update public.kk_notes
     set html = left(coalesce(p_html, ''), 6000),
         image = nullif(left(coalesce(p_image, ''), 1500000), ''),
         color = p_color,
         updated_at = now()
   where id = p_id;

  return (select to_json(n) from public.kk_notes n where n.id = p_id);
end;
$$;

create or replace function public.kk_delete_note(p_token text, p_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.kk_user_from_token(p_token);
  v_owner text;
begin
  if v_uid is null then
    raise exception 'PERLU_MASUK' using errcode = 'P0001';
  end if;

  select n.author_id into v_owner from public.kk_notes n where n.id = p_id;

  if v_owner is null then
    return false;
  end if;

  if v_owner <> v_uid::text then
    raise exception 'BUKAN_MILIKMU' using errcode = 'P0001';
  end if;

  delete from public.kk_notes where id = p_id;
  return true;
end;
$$;

-- ------------------------------------------------------------
-- 6. Hak eksekusi fungsi
-- ------------------------------------------------------------

revoke all on function public.kk_hash(text) from public, anon, authenticated;
revoke all on function public.kk_user_from_token(text) from public, anon, authenticated;

grant execute on function public.kk_login(text, text, text) to anon, authenticated;
grant execute on function public.kk_publish_note(text, text, text, text, numeric, integer) to anon, authenticated;
grant execute on function public.kk_update_note(text, uuid, text, text, text) to anon, authenticated;
grant execute on function public.kk_delete_note(text, uuid) to anon, authenticated;

-- ------------------------------------------------------------
-- 7. (Opsional) contoh isi awal — 3 cerita pembuka.
--    Hapus tanda komentar di bawah kalau ingin papan langsung terisi.
-- ------------------------------------------------------------
-- insert into public.kk_notes (html, color, rotation, seed, author_id, author_name)
-- values
--   ('<p>Hari ini berat, tapi aku bertahan. Itu sudah cukup.</p>', 'butter', -1.4, 101, 'starter', 'Kertas Keluh'),
--   ('<p>Terima kasih untuk diriku yang tidak menyerah.</p>', 'sky', 1.8, 202, 'starter', 'Kertas Keluh'),
--   ('<p>Semoga besok ada secercah tenang.</p>', 'rose', -2.0, 303, 'starter', 'Kertas Keluh');
