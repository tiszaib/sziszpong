-- =====================================================================
--  SZISZpong · 005: Profilképek
--  Futtasd le egyszer a Supabase SQL Editorban (a 004_bajnoksag.sql után).
--  Nem nyúl a meglévő adatokhoz. Többször is lefuttatható.
-- =====================================================================

-- Egy játékosnak egy képe lehet: 128×128-as, a telefonon kicsinyített webp vagy jpeg (kb. 5–7 KB).
-- A törölt kép sora megmarad üres képpel, hogy a telefonok tudják: le kell venni.
create table if not exists public.avatars (
  player_id  uuid primary key references public.players (id) on delete cascade,
  img        text check (img is null or (length(img) <= 16000 and img ~ '^data:image/(webp|jpeg);base64,[A-Za-z0-9+/]+={0,2}$')),
  updated_at timestamptz not null default clock_timestamp()
);
create index if not exists avatars_updated_idx on public.avatars (updated_at);

alter table public.avatars enable row level security;
drop policy if exists "mindenki olvashatja" on public.avatars;
create policy "mindenki olvashatja" on public.avatars for select using (true);
revoke all on public.avatars from anon, authenticated;
grant select on public.avatars to anon, authenticated;

-- Az azóta változott képek (a telefon csak ezeket kéri le). p_after = null: az összes.
create or replace function public.avatars_since(p_after timestamptz default null)
returns jsonb
language sql stable security definer set search_path = public, extensions as $$
  select coalesce(jsonb_agg(jsonb_build_object('p', a.player_id, 'img', a.img, 'at', a.updated_at) order by a.updated_at), '[]'::jsonb)
  from public.avatars a
  where p_after is null or a.updated_at > p_after;
$$;

-- Saját kép beállítása
create or replace function public.avatar_set(p_token uuid, p_img text)
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  me public.players := public._session_player(p_token);
begin
  if p_img is null or length(p_img) > 16000 then
    return jsonb_build_object('error', 'Túl nagy a kép, próbáld újra.');
  end if;
  if p_img !~ '^data:image/(webp|jpeg);base64,[A-Za-z0-9+/]+={0,2}$' then
    return jsonb_build_object('error', 'Ezt a képet nem tudom elmenteni.');
  end if;
  insert into public.avatars (player_id, img, updated_at) values (me.id, p_img, clock_timestamp())
  on conflict (player_id) do update set img = excluded.img, updated_at = excluded.updated_at;
  return jsonb_build_object('ok', true);
end $$;

-- Kép törlése: a sajátod, vagy adminként bárkié
create or replace function public.avatar_clear(p_token uuid, p_player uuid)
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  me public.players := public._session_player(p_token);
begin
  if p_player is distinct from me.id and not me.is_admin then
    return jsonb_build_object('error', 'Csak a saját képedet törölheted.');
  end if;
  update public.avatars set img = null, updated_at = clock_timestamp() where player_id = p_player and img is not null;
  return jsonb_build_object('ok', true);
end $$;

revoke execute on function
  public.avatars_since(timestamptz),
  public.avatar_set(uuid, text),
  public.avatar_clear(uuid, uuid)
from public, anon, authenticated;
grant execute on function
  public.avatars_since(timestamptz),
  public.avatar_set(uuid, text),
  public.avatar_clear(uuid, uuid)
to anon, authenticated;

-- Élő frissítés: az új kép a többieknél is azonnal megjelenik
do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'avatars') then
    alter publication supabase_realtime add table public.avatars;
  end if;
end $$;

-- Kész! 📸
