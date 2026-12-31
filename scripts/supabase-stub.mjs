// Version minimale de ce que Supabase fournit (schémas auth et storage, rôles), pour les tests SQL.
export const A = '11111111-1111-1111-1111-111111111111';
export const B = '22222222-2222-2222-2222-222222222222';
export const ADULT = { consent_version: 1, consent_at: '2026-12-01', age_group: 'adult' };

export const supabaseStub = `
  create schema auth;
  create table auth.users (id uuid primary key, raw_user_meta_data jsonb);
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  do $$ begin
    if to_regrole('authenticated') is null then create role authenticated nologin; end if;
    if to_regrole('anon') is null then create role anon nologin; end if;
  end $$;
  create schema storage;
  create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint,
    allowed_mime_types text[]);
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text,
    metadata jsonb);
  alter table storage.objects enable row level security;
  grant select, insert, update, delete on storage.objects to authenticated;
  create function storage.foldername(name text) returns text[] language sql immutable as $$
    select string_to_array(name, '/') $$;
  grant usage on schema public, auth, storage to authenticated, anon;
  grant execute on function auth.uid() to authenticated, anon;
  insert into auth.users values ('${A}', '${JSON.stringify(ADULT)}'), ('${B}', '${JSON.stringify(ADULT)}');
`;
