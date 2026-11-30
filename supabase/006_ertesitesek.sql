-- =====================================================================
--  SZISZpong · 006: Értesítések (push)
--  Futtasd le egyszer a Supabase SQL Editorban (a 005_profilkep.sql után).
--  Nem nyúl a meglévő adatokhoz. Többször is lefuttatható.
--
--  Hogyan működik:
--   1. Egy esemény (kihívás, kupa) egy sort ír a push_outbox táblába.
--   2. A sor beírásakor az adatbázis (pg_net) szól a send-push Edge Functionnek: "van új üzenet, ez a száma és a jelszava".
--   3. A függvény a számmal és a jelszóval elkéri az üzenetet és a címzett eszközöket (push_claim), kiküldi,
--      majd jelenti, mi sikerült (push_report). Minden üzenet csak egyszer kérhető el, ezért a függvényt
--      hiába hívogatná valaki kívülről, nem tudna vele senkinek üzenetet küldeni.
--   4. 10 percenként egy időzítő (pg_cron) lefuttatja a kupa és a kihívások karbantartását
--      (így a határidős sorsolás magától megtörténik), és újraküldi, ami elakadt.
-- =====================================================================

create extension if not exists pgcrypto with schema extensions;

-- ---------- Beállítások: a nyilvános VAPID kulcs és a küldő függvény címe ----------
alter table public.app_settings add column if not exists push_public_key text;
alter table public.app_settings add column if not exists push_url text;
update public.app_settings set push_url = coalesce(push_url, 'https://eznrkdvavpfyxwoghwdr.supabase.co/functions/v1/send-push') where id = 1;

-- ---------- Feliratkozott eszközök (egy embernek több telefonja is lehet) ----------
create table if not exists public.push_subscriptions (
  endpoint    text primary key check (endpoint ~ '^https://' and length(endpoint) <= 1000),
  player_id   uuid not null references public.players (id) on delete cascade,
  p256dh      text not null check (length(p256dh) <= 200),
  auth        text not null check (length(auth) <= 100),
  ch          boolean not null default true,     -- kihívások
  cup         boolean not null default true,     -- Lánchíd Kupa
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  last_ok_at  timestamptz,
  fails       integer not null default 0
);
create index if not exists push_subscriptions_player_idx on public.push_subscriptions (player_id);

-- ---------- Kimenő értesítések ----------
-- player_id = null: mindenkinek, akinél a téma be van kapcsolva (kivéve exclude_id-t)
create table if not exists public.push_outbox (
  id          bigint generated always as identity primary key,
  player_id   uuid references public.players (id) on delete cascade,
  exclude_id  uuid,
  topic       text not null check (topic in ('ch', 'cup', 'test')),
  title       text not null,
  body        text not null,
  url         text not null default '#/',
  tag         text,
  secret      uuid not null default extensions.gen_random_uuid(),
  created_at  timestamptz not null default now(),
  kicks       integer not null default 0,
  sent_at     timestamptz,
  result      text
);
create index if not exists push_outbox_pending_idx on public.push_outbox (created_at) where sent_at is null;

-- kintről senki sem olvashatja és írhatja ezeket, csak a lenti függvények
alter table public.push_subscriptions enable row level security;
alter table public.push_outbox enable row level security;
revoke all on public.push_subscriptions, public.push_outbox from anon, authenticated;

-- =====================================================================
--  Belső segédfüggvények
-- =====================================================================

-- Szól a send-push függvénynek (ha a pg_net nincs bekapcsolva, csendben kimarad; az időzítő később újrapróbálja)
create or replace function public._push_kick(p_id bigint)
returns void
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_url text := (select push_url from public.app_settings where id = 1);
  v_secret uuid;
begin
  update public.push_outbox set kicks = kicks + 1 where id = p_id and sent_at is null returning secret into v_secret;
  if v_secret is null or v_url is null then return; end if;
  begin
    execute 'select net.http_post(url := $1, body := $2)' using v_url, jsonb_build_object('id', p_id, 'secret', v_secret);
  exception when others then
    null;
  end;
end $$;

-- Egy értesítés felvétele. Csak akkor kerül be, ha az értesítések be vannak állítva, és van kinek küldeni.
create or replace function public._push(
  p_player uuid, p_topic text, p_title text, p_body text, p_url text default '#/', p_tag text default null, p_exclude uuid default null)
returns void
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_id bigint;
begin
  if (select push_public_key from public.app_settings where id = 1) is null then return; end if;
  if not exists (
    select 1 from public.push_subscriptions s join public.players p on p.id = s.player_id and p.active
     where (p_player is null or s.player_id = p_player)
       and (p_exclude is null or s.player_id <> p_exclude)
       and case p_topic when 'ch' then s.ch when 'cup' then s.cup else true end
  ) then return; end if;
  insert into public.push_outbox (player_id, exclude_id, topic, title, body, url, tag)
  values (p_player, p_exclude, p_topic, p_title, p_body, coalesce(p_url, '#/'), p_tag)
  returning id into v_id;
  perform public._push_kick(v_id);
end $$;

-- Karbantartás 10 percenként: ami elakadt (1 percnél régebbi, még el nem küldött), azt újra jelezzük
-- (legfeljebb 3-szor), a 30 napnál régebbi sorokat töröljük.
create or replace function public._push_sweep()
returns void
language plpgsql security definer set search_path = public, extensions as $$
declare
  r record;
begin
  for r in select id from public.push_outbox
            where sent_at is null and kicks < 3
              and created_at < now() - interval '1 minute' and created_at > now() - interval '1 day'
            order by id limit 20 loop
    perform public._push_kick(r.id);
  end loop;
  delete from public.push_outbox where created_at < now() - interval '30 days';
end $$;

-- A kupa körének neve névelővel (pl. "az elődöntő", "a döntő")
create or replace function public._tour_round_name(p_size integer, p_round integer)
returns text language sql immutable as $$
  select case
    when p_round = -1 then 'a bronzmeccs'
    when p_round = public._tour_rounds(p_size) - 1 then 'a döntő'
    when p_round = public._tour_rounds(p_size) - 2 then 'az elődöntő'
    when p_round = public._tour_rounds(p_size) - 3 then 'a negyeddöntő'
    else 'a nyolcaddöntő' end;
$$;

-- =====================================================================
--  Események → értesítések
-- =====================================================================

-- Kihívás: a kihívott kap egyet, elfogadáskor a kihívó
create or replace function public._push_challenge()
returns trigger
language plpgsql security definer set search_path = public, extensions as $$
begin
  if tg_op = 'INSERT' then
    perform public._push(new.challenged, 'ch', 'Kihívtak! ⚔️',
      (select name from public.players where id = new.challenger) || ' párbajra hívott. Vállalod?', '#/', 'ch-' || new.id);
  elsif old.status = 'pending' and new.status = 'accepted' then
    perform public._push(new.challenger, 'ch', 'Elfogadta! ⚔️',
      (select name from public.players where id = new.challenged) || ' vállalta a párbajt. Hajrá!', '#/', 'ch-' || new.id);
  end if;
  return null;
end $$;
drop trigger if exists push_challenge on public.challenges;
create trigger push_challenge after insert or update of status on public.challenges
  for each row execute function public._push_challenge();

-- Új kupa: mindenkinek (a kiírón kívül)
create or replace function public._push_cup_new()
returns trigger
language plpgsql security definer set search_path = public, extensions as $$
begin
  perform public._push(null, 'cup', 'Új Lánchíd Kupa! 🏆',
    (select name from public.players where id = new.created_by) || ' kupát írt ki. Nevezel?', '#/bajnoksag', 'cup-' || new.id, new.created_by);
  return null;
end $$;
drop trigger if exists push_cup_new on public.tournaments;
create trigger push_cup_new after insert on public.tournaments
  for each row execute function public._push_cup_new();

-- Sorsolás, elmaradás, új bajnok. A sorsolásnál a tranzakció végén nézzük meg a hidat
-- (addigra az erőnyerők is továbbjutottak), ezért késleltetett trigger.
create or replace function public._push_cup_status()
returns trigger
language plpgsql security definer set search_path = public, extensions as $$
declare
  e record;
  g public.tournament_games;
  opp uuid;
  n integer;
  champ text;
begin
  if old.status = 'reg' and new.status = 'running' then
    -- ha a kiírás óta 1 órán belül betelt, mindenki ott van: nem kell értesítés
    if new.started_at - new.created_at < interval '1 hour' then return null; end if;
    for e in select player_id from public.tournament_entries where tournament_id = new.id loop
      select * into g from public.tournament_games
       where tournament_id = new.id and round = 0 and (a = e.player_id or b = e.player_id);
      if g.a is not null and g.b is not null then
        opp := case when g.a = e.player_id then g.b else g.a end;
        perform public._push(e.player_id, 'cup', 'Kisorsolták a hidat 🎲',
          'Az első ellenfeled: ' || (select name from public.players where id = opp) || '.', '#/bajnoksag', 'cup-' || new.id);
      else
        select * into g from public.tournament_games
         where tournament_id = new.id and round = 1 and (a = e.player_id or b = e.player_id);
        opp := case when g.a = e.player_id then g.b else g.a end;
        perform public._push(e.player_id, 'cup', 'Kisorsolták a hidat 🎲',
          case when opp is null then 'Erőnyerő vagy, a 2. körben kezdesz.'
               else 'Erőnyerő vagy. Az első ellenfeled a 2. körben: ' || (select name from public.players where id = opp) || '.' end,
          '#/bajnoksag', 'cup-' || new.id);
      end if;
    end loop;

  elsif old.status in ('reg', 'running') and new.status = 'cancelled' then
    select count(*) into n from public.tournament_entries where tournament_id = new.id;
    for e in select player_id from public.tournament_entries where tournament_id = new.id loop
      perform public._push(e.player_id, 'cup', 'Elmaradt a Lánchíd Kupa',
        case when old.status = 'running' then 'A kupát lefújták.'
             when now() >= old.reg_until and n < 4 then 'Nem jött össze elég nevező. Legközelebb!'
             else 'A kiírást visszavonták.' end,
        '#/bajnoksag', 'cup-' || new.id);
    end loop;

  elsif old.status = 'running' and new.status = 'done' and new.champion is not null then
    champ := (select name from public.players where id = new.champion);
    perform public._push(null, 'cup', 'Új bajnok! 👑', champ || ' nyerte a Lánchíd Kupát.', '#/bajnoksag/csarnok', 'cup-' || new.id, new.champion);
    perform public._push(new.champion, 'cup', 'Te vagy a bajnok! 👑',
      'Tiéd a Lánchíd Kupa. A neved már beégett a Csarnokba.', '#/bajnoksag/csarnok', 'cup-' || new.id);
  end if;
  return null;
end $$;
drop trigger if exists push_cup_status on public.tournaments;
create constraint trigger push_cup_status after update of status on public.tournaments
  deferrable initially deferred
  for each row execute function public._push_cup_status();

-- Megvan a következő ellenfél (a sorsoláskor összeálló meccseket a sorsolás értesítése már elmondja)
create or replace function public._push_cup_game()
returns trigger
language plpgsql security definer set search_path = public, extensions as $$
declare
  t public.tournaments;
  rn text;
  final boolean;
  head text;
begin
  select * into t from public.tournaments where id = new.tournament_id;
  if t.status <> 'running' or new.ready_at = t.started_at then return null; end if;
  rn := public._tour_round_name(t.size, new.round);
  final := new.round = public._tour_rounds(t.size) - 1;
  head := 'Jön ' || rn || '!' || case when final then ' 🏆' when new.round = -1 then ' 🥉' else '' end;
  perform public._push(new.a, 'cup', head, 'Ellenfeled: ' || (select name from public.players where id = new.b) || '.'
    || case when final then ' A döntő 2x pontot ér.' else '' end, '#/bajnoksag', 'cup-' || t.id);
  perform public._push(new.b, 'cup', head, 'Ellenfeled: ' || (select name from public.players where id = new.a) || '.'
    || case when final then ' A döntő 2x pontot ér.' else '' end, '#/bajnoksag', 'cup-' || t.id);
  return null;
end $$;
drop trigger if exists push_cup_game on public.tournament_games;
create trigger push_cup_game after update of ready_at on public.tournament_games
  for each row when (old.ready_at is null and new.ready_at is not null and new.a is not null and new.b is not null)
  execute function public._push_cup_game();

-- =====================================================================
--  Az app függvényei
-- =====================================================================

-- A nyilvános kulcs (ezzel iratkozik fel a telefon). null: még nincs beállítva.
create or replace function public.push_config()
returns jsonb
language sql stable security definer set search_path = public, extensions as $$
  select jsonb_build_object('key', push_public_key) from public.app_settings where id = 1;
$$;

-- Admin: a nyilvános kulcs mentése (a privát kulcs SOHA nem kerül ide, az a Supabase Secrets-be megy)
create or replace function public.admin_set_push_key(p_token uuid, p_key text)
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
begin
  perform public._require_admin(p_token);
  if p_key !~ '^B[A-Za-z0-9_-]{86}$' then
    return jsonb_build_object('error', 'Ez nem egy nyilvános VAPID kulcs (B betűvel kezdődik, 87 karakter).');
  end if;
  update public.app_settings set push_public_key = p_key where id = 1;
  return jsonb_build_object('ok', true);
end $$;

-- Feliratkozás (ugyanaz a telefon más névvel belépve: átkerül az új névhez)
create or replace function public.push_subscribe(
  p_token uuid, p_endpoint text, p_p256dh text, p_auth text, p_ch boolean default true, p_cup boolean default true)
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  me public.players := public._session_player(p_token);
begin
  if p_endpoint !~ '^https://' or length(p_endpoint) > 1000
     or p_p256dh !~ '^[A-Za-z0-9_=-]{20,200}$' or p_auth !~ '^[A-Za-z0-9_=-]{8,100}$' then
    return jsonb_build_object('error', 'Hibás feliratkozás, próbáld újra.');
  end if;
  insert into public.push_subscriptions (endpoint, player_id, p256dh, auth, ch, cup)
  values (p_endpoint, me.id, p_p256dh, p_auth, coalesce(p_ch, true), coalesce(p_cup, true))
  on conflict (endpoint) do update
    set player_id = excluded.player_id, p256dh = excluded.p256dh, auth = excluded.auth,
        ch = excluded.ch, cup = excluded.cup, updated_at = now(), fails = 0;
  -- egy embernek legfeljebb 5 eszköze lehet: a legrégebbi kiesik
  delete from public.push_subscriptions
   where player_id = me.id and endpoint in (
     select endpoint from public.push_subscriptions where player_id = me.id order by updated_at desc offset 5);
  return jsonb_build_object('ok', true);
end $$;

-- Témák ki-be kapcsolása ezen az eszközön
create or replace function public.push_prefs(p_token uuid, p_endpoint text, p_ch boolean, p_cup boolean)
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  me public.players := public._session_player(p_token);
begin
  update public.push_subscriptions set ch = p_ch, cup = p_cup, updated_at = now()
   where endpoint = p_endpoint and player_id = me.id;
  if not found then return jsonb_build_object('error', 'Ez az eszköz nincs feliratkozva.'); end if;
  return jsonb_build_object('ok', true);
end $$;

-- Leiratkozás (kijelentkezéskor is; az eszköz címét csak maga az eszköz ismeri)
create or replace function public.push_unsubscribe(p_endpoint text)
returns jsonb
language sql security definer set search_path = public, extensions as $$
  delete from public.push_subscriptions where endpoint = p_endpoint;
  select jsonb_build_object('ok', true);
$$;

-- Próba-értesítés magadnak (percenként egy)
create or replace function public.push_test(p_token uuid)
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  me public.players := public._session_player(p_token);
begin
  if (select push_public_key from public.app_settings where id = 1) is null then
    return jsonb_build_object('error', 'Az értesítések még nincsenek beállítva.');
  end if;
  if not exists (select 1 from public.push_subscriptions where player_id = me.id) then
    return jsonb_build_object('error', 'Ez az eszköz nincs feliratkozva.');
  end if;
  if exists (select 1 from public.push_outbox where player_id = me.id and topic = 'test' and created_at > now() - interval '1 minute') then
    return jsonb_build_object('error', 'Egy perc múlva küldhetsz újat.');
  end if;
  perform public._push(me.id, 'test', 'Működik! 🏓', 'Így fogsz értesítést kapni a kihívásokról és a kupáról.', '#/profil', 'test');
  return jsonb_build_object('ok', true);
end $$;

-- =====================================================================
--  A send-push függvény hívja: üzenet elkérése (egyszer) és jelentés
-- =====================================================================
create or replace function public.push_claim(p_id bigint, p_secret uuid)
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  m public.push_outbox;
begin
  update public.push_outbox set sent_at = now()
   where id = p_id and secret = p_secret and sent_at is null and created_at > now() - interval '1 day'
  returning * into m;
  if m.id is null then return null; end if;
  return jsonb_build_object(
    'msg', jsonb_build_object('title', m.title, 'body', m.body, 'url', m.url, 'tag', m.tag),
    'subs', coalesce((
      select jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'keys', jsonb_build_object('p256dh', s.p256dh, 'auth', s.auth)))
        from public.push_subscriptions s join public.players p on p.id = s.player_id and p.active
       where (m.player_id is null or s.player_id = m.player_id)
         and (m.exclude_id is null or s.player_id <> m.exclude_id)
         and case m.topic when 'ch' then s.ch when 'cup' then s.cup else true end), '[]'::jsonb));
end $$;

-- gone: megszűnt eszközök (törlés), ok: sikeres, failed: hiba (10 hiba után törlés)
create or replace function public.push_report(p_id bigint, p_secret uuid, p_ok text[], p_gone text[], p_failed text[])
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
begin
  if not exists (select 1 from public.push_outbox where id = p_id and secret = p_secret and sent_at is not null and result is null) then
    return jsonb_build_object('error', 'nincs ilyen');
  end if;
  update public.push_outbox
     set result = format('ok %s, megszűnt %s, hiba %s', coalesce(cardinality(p_ok), 0), coalesce(cardinality(p_gone), 0), coalesce(cardinality(p_failed), 0))
   where id = p_id;
  delete from public.push_subscriptions where endpoint = any(coalesce(p_gone, '{}'));
  update public.push_subscriptions set last_ok_at = now(), fails = 0 where endpoint = any(coalesce(p_ok, '{}'));
  update public.push_subscriptions set fails = fails + 1 where endpoint = any(coalesce(p_failed, '{}'));
  delete from public.push_subscriptions where fails >= 10;
  return jsonb_build_object('ok', true);
end $$;

-- =====================================================================
--  Jogosultságok
-- =====================================================================
revoke execute on function
  public._push_kick(bigint),
  public._push(uuid, text, text, text, text, text, uuid),
  public._push_sweep(),
  public._tour_round_name(integer, integer),
  public._push_challenge(),
  public._push_cup_new(),
  public._push_cup_status(),
  public._push_cup_game(),
  public.push_config(),
  public.admin_set_push_key(uuid, text),
  public.push_subscribe(uuid, text, text, text, boolean, boolean),
  public.push_prefs(uuid, text, boolean, boolean),
  public.push_unsubscribe(text),
  public.push_test(uuid),
  public.push_claim(bigint, uuid),
  public.push_report(bigint, uuid, text[], text[], text[])
from public, anon, authenticated;
grant execute on function
  public.push_config(),
  public.admin_set_push_key(uuid, text),
  public.push_subscribe(uuid, text, text, text, boolean, boolean),
  public.push_prefs(uuid, text, boolean, boolean),
  public.push_unsubscribe(text),
  public.push_test(uuid),
  public.push_claim(bigint, uuid),
  public.push_report(bigint, uuid, text[], text[], text[])
to anon, authenticated;

-- =====================================================================
--  Bővítmények: pg_net (szólni a függvénynek) és pg_cron (10 perces időzítő)
--  Ha valamelyik nem kapcsolható be innen, a Supabase-ben a Database → Extensions alatt
--  kell bekapcsolni (pg_net, pg_cron), és utána ezt a fájlt újra lefuttatni.
-- =====================================================================
do $$ begin
  create extension if not exists pg_net with schema extensions;
exception when others then
  raise notice 'A pg_net nem kapcsolható be innen (%). Kapcsold be: Database → Extensions → pg_net.', sqlerrm;
end $$;

do $$ begin
  create extension if not exists pg_cron;
  execute $q$ select cron.schedule('sziszpong-10perc', '*/10 * * * *',
    'select public._tour_tick(); select public._expire_challenges(); select public._push_sweep();') $q$;
exception when others then
  raise notice 'A pg_cron nem kapcsolható be innen (%). Kapcsold be: Database → Extensions → pg_cron.', sqlerrm;
end $$;

-- Kész! 🔔
