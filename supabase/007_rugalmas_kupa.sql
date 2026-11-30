-- =====================================================================
--  SZISZpong – 7. frissítés: rugalmas létszámú Lánchíd Kupa (Rakpart), döntő 2x nélkül
--  Másold be az egészet a Supabase "SQL Editor"-ába, és nyomd meg a Run gombot.
--  FONTOS: előbb ezt futtasd le, és csak utána mergeld az app frissítését.
--  (A mostani app ezzel az SQL-lel is működik tovább.)
--
--  Mi változik:
--   - Nincs fix létszám: 4–32 fő nevezhet. A kiíró adhat felső korlátot (pl. 12 fő).
--   - A híd mindig 4/8/16/32 fős. Ha többen vannak, a leggyengébbek előbb a Rakparton
--     játszanak egy meccset a hídra jutásért (az adatbázisban ez az első kör, ahol a
--     legerősebbek erőnyerők, ugyanúgy, mint eddig).
--   - A döntő ezentúl rendes (1x) pontot ér, és a régi döntők is 1x-re állnak:
--     a végén az összes ELO újraszámolódik az elejétől (pár másodperc).
-- =====================================================================

-- ---------- Létszám: 4–32 (jelentkezéskor ez a korlát, sorsolás után a híd mérete) ----------
do $$
declare c text;
begin
  for c in select conname from pg_constraint
            where conrelid = 'public.tournaments'::regclass and contype = 'c' and pg_get_constraintdef(oid) ilike '%size%' loop
    execute format('alter table public.tournaments drop constraint %I', c);
  end loop;
  alter table public.tournaments add constraint tournaments_size_check check (size between 4 and 32);
end $$;

-- Hány fordulós a kupa (4 → 2, 8 → 3, 16 → 4, 32 → 5)
create or replace function public._tour_rounds(p_size integer)
returns integer language sql immutable as $$
  select case when p_size <= 4 then 2 when p_size <= 8 then 3 when p_size <= 16 then 4 else 5 end;
$$;

-- Van-e Rakpart: az első körben vannak erőnyerők, de valódi meccsek is
create or replace function public._tour_has_rakpart(p_tour uuid)
returns boolean
language sql stable security definer set search_path = public, extensions as $$
  select exists (select 1 from public.tournament_games where tournament_id = p_tour and round = 0 and (a is null or b is null))
     and exists (select 1 from public.tournament_games where tournament_id = p_tour and round = 0 and a is not null and b is not null);
$$;

-- A forduló neve az értesítésekhez
create or replace function public._tour_round_label(p_tour uuid, p_round integer)
returns text
language sql stable security definer set search_path = public, extensions as $$
  select case
    when p_round = -1 then 'a bronzmeccs'
    when p_round = 0 and public._tour_has_rakpart(p_tour) then 'a Rakpart'
    when p_round = public._tour_rounds(t.size) - 1 then 'a döntő'
    when p_round = public._tour_rounds(t.size) - 2 then 'az elődöntő'
    when p_round = public._tour_rounds(t.size) - 3 then 'a negyeddöntő'
    when p_round = public._tour_rounds(t.size) - 4 then 'a nyolcaddöntő'
    else 'a következő meccsed' end
  from public.tournaments t where t.id = p_tour;
$$;

-- ---------- Kiírás: p_size = létszámkorlát (0 vagy üres = nincs korlát, legfeljebb 32) ----------
create or replace function public.tournament_create(
  p_token uuid, p_size integer, p_bronze boolean default true, p_message text default null, p_reg_days integer default 2)
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  me public.players := public._session_player(p_token);
  v_id uuid;
  v_size integer := coalesce(nullif(p_size, 0), 32);
begin
  perform public._tour_tick();
  if v_size not between 4 and 32 then return jsonb_build_object('error', 'A létszámkorlát 4 és 32 fő között lehet.'); end if;
  if p_reg_days not in (1, 2, 3) then return jsonb_build_object('error', 'A jelentkezés 1–3 napig tarthat.'); end if;
  if exists (select 1 from public.tournaments where status in ('reg', 'running')) then
    return jsonb_build_object('error', 'Már fut egy Lánchíd Kupa, egyszerre csak egy lehet.');
  end if;
  insert into public.tournaments (size, bronze, message, created_by, reg_until)
  values (v_size, coalesce(p_bronze, true), nullif(left(trim(coalesce(p_message, '')), 140), ''), me.id,
          now() + make_interval(days => p_reg_days))
  returning id into v_id;
  insert into public.tournament_entries (tournament_id, player_id) values (v_id, me.id);
  return jsonb_build_object('tournament_id', v_id);
exception when unique_violation then
  return jsonb_build_object('error', 'Már fut egy Lánchíd Kupa, egyszerre csak egy lehet.');
end $$;

-- ---------- Meccsrögzítés: a döntő is rendes (1x) pontot ér ----------
create or replace function public.record_match(
  p_token uuid, p_winner uuid, p_loser uuid,
  p_score_w integer default null, p_score_l integer default null, p_note text default null,
  p_pin_player uuid default null, p_pin text default null, p_challenge uuid default null,
  p_tournament uuid default null)
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  recorder public.players := public._session_player(p_token);
  w public.players;
  l public.players;
  c public.challenges;
  t public.tournaments;
  g public.tournament_games;
  err text;
  d integer;
  mult numeric := 1;
  v_match uuid;
begin
  if p_winner is null or p_loser is null or p_winner = p_loser then
    return jsonb_build_object('error', 'Válassz két különböző játékost.');
  end if;
  if p_challenge is not null and p_tournament is not null then
    return jsonb_build_object('error', 'Egy meccs nem lehet egyszerre kihívás és kupameccs.');
  end if;
  err := public._score_error(p_score_w, p_score_l);
  if err is not null then return jsonb_build_object('error', err); end if;

  perform 1 from public.players where id in (p_winner, p_loser) order by id for update;
  select * into w from public.players where id = p_winner and active;
  select * into l from public.players where id = p_loser and active;
  if w.id is null or l.id is null then
    return jsonb_build_object('error', 'Ismeretlen játékos.');
  end if;

  if recorder.id not in (w.id, l.id) then
    if p_pin_player is null or p_pin_player not in (w.id, l.id) then
      return jsonb_build_object('error', 'Az egyik játékos PIN-je kell.');
    end if;
    err := public._check_pin(p_pin_player, p_pin);
    if err is not null then return jsonb_build_object('error', err); end if;
  end if;

  if exists (
    select 1 from public.matches m
    where m.recorded_by = recorder.id and m.kind = 'singles' and m.played_at > now() - interval '15 seconds'
      and (select count(*) from public.match_players mp
           where mp.match_id = m.id and mp.player_id in (w.id, l.id)) = 2
  ) then
    return jsonb_build_object('error', 'Ezt a meccset épp most rögzítetted.');
  end if;

  if p_challenge is not null then
    select * into c from public.challenges where id = p_challenge for update;
    if c.id is null or c.status <> 'accepted' or c.play_by <= now()
       or not ((c.challenger = w.id and c.challenged = l.id) or (c.challenger = l.id and c.challenged = w.id)) then
      return jsonb_build_object('error', 'Ez a kihívás már lejárt, vagy nem ennek a két játékosnak szól.');
    end if;
    mult := 1.5;
  end if;

  if p_tournament is not null then
    select * into t from public.tournaments where id = p_tournament for update;
    select * into g from public.tournament_games
     where tournament_id = p_tournament and winner is null
       and ((a = w.id and b = l.id) or (a = l.id and b = w.id))
     order by round desc limit 1 for update;
    if t.id is null or t.status <> 'running' or g.tournament_id is null then
      return jsonb_build_object('error', 'Ennek a két játékosnak most nincs kupameccse.');
    end if;
  end if;

  d := public._elo_delta(w.elo, l.elo, mult);
  insert into public.matches (kind, winner_side, score_1, score_2, note, recorded_by, multiplier, challenge_id, tournament_id)
  values ('singles', 1, p_score_w, p_score_l, public._clean_note(p_note), recorder.id, mult, c.id, t.id)
  returning id into v_match;
  insert into public.match_players (match_id, player_id, side, elo_before, elo_after) values
    (v_match, w.id, 1, w.elo, w.elo + d),
    (v_match, l.id, 2, l.elo, l.elo - d);
  update public.players set elo = elo + d where id = w.id;
  update public.players set elo = elo - d where id = l.id;
  if c.id is not null then
    update public.challenges set status = 'played', match_id = v_match where id = c.id;
  end if;
  if g.tournament_id is not null then
    update public.tournament_games
       set winner = w.id, match_id = v_match,
           score_a = case when a = w.id then p_score_w else p_score_l end,
           score_b = case when b = w.id then p_score_w else p_score_l end
     where tournament_id = g.tournament_id and round = g.round and slot = g.slot;
    perform public._tour_advance(g.tournament_id, g.round, g.slot);
  end if;
  return jsonb_build_object('match_id', v_match, 'delta', d,
    'tournament', case when g.tournament_id is null then null
                       else jsonb_build_object('round', g.round, 'slot', g.slot,
                              'final', g.round = public._tour_rounds(t.size) - 1) end);
end $$;

-- ---------- Értesítések: Rakpart a szövegekben, „2x” nélkül ----------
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
          case when public._tour_has_rakpart(new.id) then 'A Rakparton kezdesz, a hídra jutásért. Ellenfeled: '
               else 'Az első ellenfeled: ' end || (select name from public.players where id = opp) || '.', '#/bajnoksag', 'cup-' || new.id);
      else
        select * into g from public.tournament_games
         where tournament_id = new.id and round = 1 and (a = e.player_id or b = e.player_id);
        opp := case when g.a = e.player_id then g.b else g.a end;
        perform public._push(e.player_id, 'cup', 'Kisorsolták a hidat 🎲',
          case when opp is null then 'Egyenesen a hídra léptél, a Rakpart győztesét várod.'
               else 'Egyenesen a hídra léptél. Az első ellenfeled: ' || (select name from public.players where id = opp) || '.' end,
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
  rn := public._tour_round_label(t.id, new.round);
  final := new.round = public._tour_rounds(t.size) - 1;
  head := 'Jön ' || rn || '!' || case when final then ' 🏆' when new.round = -1 then ' 🥉' else '' end;
  perform public._push(new.a, 'cup', head, 'Ellenfeled: ' || (select name from public.players where id = new.b) || '.'
    , '#/bajnoksag', 'cup-' || t.id);
  perform public._push(new.b, 'cup', head, 'Ellenfeled: ' || (select name from public.players where id = new.a) || '.'
    , '#/bajnoksag', 'cup-' || t.id);
  return null;
end $$;

-- ---------- Jogosultságok ----------
revoke execute on function
  public._tour_has_rakpart(uuid),
  public._tour_round_label(uuid, integer)
from public, anon, authenticated;

-- ---------- A régi döntők 1x-re, és minden ELO újraszámolása ----------
update public.matches set multiplier = 1 where tournament_id is not null and multiplier = 2;
select public._recompute_all();

-- Kész! 🌉
