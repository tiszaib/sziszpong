-- =====================================================================
--  SZISZpong – 8. frissítés: meccs felvétele az Admin oldalon, kód és PIN nélkül, saját dátummal
--  Másold be az egészet a Supabase "SQL Editor"-ába, és nyomd meg a Run gombot.
--  FONTOS: előbb ezt futtasd le, és csak utána mergeld az app frissítését.
--  (A mostani app ezzel az SQL-lel is működik tovább.)
--
--  Mi változik:
--   - Új függvény: admin_record_match. Csak admin hívhatja. Egyéni és páros meccset is
--     felvehet, nem kell hozzá PIN, és megadható, mikor játszották (visszamenőleg is).
--   - Mivel a meccs a múltba is kerülhet, mentés után az összes ELO újraszámolódik
--     az elejétől, a megadott időpont szerinti sorrendben (pár másodperc).
--   - Az így felvett meccs sima (1x) meccs: nem kihívás és nem kupameccs.
-- =====================================================================

create or replace function public.admin_record_match(
  p_token uuid, p_kind text, p_winners uuid[], p_losers uuid[],
  p_score_w integer, p_score_l integer, p_played_at timestamptz,
  p_note text default null)
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  admin public.players := public._require_admin(p_token);
  n integer := case when p_kind = 'doubles' then 2 else 1 end;
  ids uuid[] := coalesce(p_winners, '{}') || coalesce(p_losers, '{}');
  err text;
  v_match uuid;
  d integer;
begin
  if p_kind not in ('singles', 'doubles') then
    return jsonb_build_object('error', 'Ismeretlen meccstípus.');
  end if;
  if coalesce(array_length(p_winners, 1), 0) <> n or coalesce(array_length(p_losers, 1), 0) <> n
     or (select count(distinct x) from unnest(ids) x where x is not null) <> 2 * n then
    return jsonb_build_object('error', case when n = 2 then 'Válassz 4 különböző játékost.' else 'Válassz két különböző játékost.' end);
  end if;
  if p_score_w is null or p_score_l is null then
    return jsonb_build_object('error', 'Írd be mindkét pontszámot.');
  end if;
  err := public._score_error(p_score_w, p_score_l);
  if err is not null then return jsonb_build_object('error', err); end if;
  if p_played_at is null then
    return jsonb_build_object('error', 'Add meg, mikor játszották.');
  end if;
  if p_played_at > now() + interval '5 minutes' then
    return jsonb_build_object('error', 'A meccs nem lehet a jövőben.');
  end if;
  -- elrejtett játékos is lehet benne (régi meccs pótlásához), csak létezzen
  if (select count(*) from public.players where id = any(ids)) <> 2 * n then
    return jsonb_build_object('error', 'Ismeretlen játékos.');
  end if;

  insert into public.matches (kind, played_at, winner_side, score_1, score_2, note, recorded_by, multiplier)
  values (p_kind, p_played_at, 1, p_score_w, p_score_l, public._clean_note(p_note), admin.id, 1)
  returning id into v_match;
  -- az ELO-t a teljes újraszámolás tölti ki, addig csak helykitöltő
  insert into public.match_players (match_id, player_id, side, elo_before, elo_after)
  select v_match, x, case when x = any(p_winners) then 1 else 2 end, 1000, 1000 from unnest(ids) x;

  perform public._recompute_all();
  select elo_after - elo_before into d from public.match_players
   where match_id = v_match and side = 1 limit 1;
  return jsonb_build_object('match_id', v_match, 'delta', d);
end $$;

-- ---------- Jogosultságok ----------
revoke execute on function
  public.admin_record_match(uuid, text, uuid[], uuid[], integer, integer, timestamptz, text)
from public, anon, authenticated;
grant execute on function
  public.admin_record_match(uuid, text, uuid[], uuid[], integer, integer, timestamptz, text)
to anon, authenticated;

-- Kész! 🗓️
