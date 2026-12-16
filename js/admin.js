// SZISZpong · Admin oldal
import { $app, activePlayers, busy, byName, dateTime, enhanceSelect, esc, kindLabel, kindSwitch, modal, nameOf, namesOf, playerById, rpc, signed, state, toast } from './core.js';
import { gamesOf, loadAll } from './data.js';
import { scoreHTML } from './matches.js';
import { avHTML, avatarUrl, loadAvatars } from './avatar.js';
import { loadPushConfig, makeVapidKeys } from './push.js';

/* ---------- Admin ---------- */
export function renderAdmin() {
  const n = state.news || {};
  const act = activePlayers().sort(byName);
  const inactive = state.players.filter((p) => !p.active).sort(byName);
  const ms = state.matches.slice(0, state.adminMatchLimit);

  $app.innerHTML = `
    <h1 class="page-title">👑 Admin</h1>
    <p class="page-sub">Csak te látod ezt az oldalt.</p>

    <div class="section-title">Hír és quote</div>
    <form class="card" id="news-form">
      <label class="field"><span>Szöveg (a ranglisták tetején jelenik meg)</span>
        <textarea class="textarea" name="text" maxlength="500" placeholder="pl. Pénteken 20:00-kor kolis bajnokság! 🏆">${esc(n.text || '')}</textarea>
      </label>
      <label class="field"><span>Lejárat (nem kötelező, ezután a nap után eltűnik)</span>
        <input class="input" type="date" name="expires" value="${esc(n.expires_on || '')}">
      </label>
      <div class="btn-row">
        <button class="btn primary" type="submit" style="flex:1">Mentés</button>
        <button class="btn danger" type="button" id="news-clear">Doboz törlése</button>
      </div>
    </form>

    <div class="section-title">Kolis kód</div>
    <form class="card" id="code-form">
      <label class="field"><span>Új regisztrációs kód</span>
        <input class="input" name="code" autocomplete="off" autocapitalize="characters" placeholder="pl. M94" required>
      </label>
      <button class="btn" type="submit">Kód cseréje</button>
      <p class="hint">Csak az új regisztrációkhoz kell, a már bent lévőket nem érinti.</p>
    </form>

    ${state.push.enabled ? `
    <div class="section-title">Értesítések</div>
    <div class="card" id="push-admin">
      <p class="hint" style="margin-top:0">${state.push.key ? '✅ Be van állítva. Új kulcspárt csak akkor készíts, ha a régi elveszett: utána mindenkinek újra be kell kapcsolnia az értesítést.' : 'Még nincs beállítva. Készíts egy kulcspárt, és kövesd a PR leírását.'}</p>
      <button class="btn block" type="button" id="vapid-make">🔑 Kulcspár készítése</button>
      <div id="vapid-out" hidden>
        <label class="field"><span>VAPID_PUBLIC_KEY (nyilvános)</span><input class="input mono" id="vapid-pub" readonly></label>
        <label class="field"><span>VAPID_PRIVATE_KEY (privát, SOHA ne küldd el senkinek)</span><input class="input mono" id="vapid-priv" readonly></label>
        <div class="btn-row">
          <button class="btn small" type="button" data-copy="vapid-pub">Nyilvános másolása</button>
          <button class="btn small" type="button" data-copy="vapid-priv">Privát másolása</button>
        </div>
        <p class="hint">1. Mindkettőt tedd be a Supabase-ben: Edge Functions → Secrets, ezekkel a nevekkel.<br>2. Utána nyomd meg ezt: a nyilvános kulcs az appba kerül, a privát sehova nem mentődik, ha elhagyod az oldalt, eltűnik.</p>
        <button class="btn primary block" type="button" id="vapid-save">Nyilvános kulcs mentése az appba</button>
      </div>
    </div>` : ''}

    <div class="section-title">Játékosok (${act.length})</div>
    <div class="card" style="padding:4px 16px">
      ${act.map((p) => `
        <div class="admin-row">
          <div class="who"><b>${esc(p.name)}${p.is_admin ? ' 👑' : ''}</b><small>${p.elo} egyéni · ${p.elo_doubles} páros · ${gamesOf(p.id, 'singles') + gamesOf(p.id, 'doubles')} meccs</small></div>
          <div class="btn-row">
            <button class="btn small" data-act="rename" data-id="${p.id}">Átnevez</button>
            <button class="btn small" data-act="pin" data-id="${p.id}">PIN</button>
            ${avatarUrl(p.id) ? `<button class="btn small" data-act="av-del" data-id="${p.id}" title="Profilkép törlése">📷✕</button>` : ''}
            ${p.id === state.me.id ? '' : `<button class="btn small danger" data-act="remove" data-id="${p.id}">✕</button>`}
          </div>
        </div>`).join('') || '<div class="empty">Nincs játékos.</div>'}
    </div>
    ${inactive.length ? `
      <div class="section-title">Elrejtett játékosok</div>
      <div class="card" style="padding:4px 16px">
        ${inactive.map((p) => `
          <div class="admin-row">
            <div class="who"><b>${esc(p.name)}</b><small>a meccsei megmaradtak</small></div>
            <button class="btn small" data-act="restore" data-id="${p.id}">Visszaállítás</button>
          </div>`).join('')}
      </div>` : ''}

    <div class="section-title">Meccs felvétele</div>
    <div id="am-box"></div>

    <div class="section-title">Meccsek</div>
    <div class="card" style="padding:4px 16px">
      ${ms.map((m) => `
        <div class="admin-row">
          <div class="who"><b>🏆 ${esc(namesOf(m.winners))} – ${esc(namesOf(m.losers))}</b>
            <small>${kindLabel(m.kind)} · ${m.scoreW != null ? scoreHTML(m) + ' · ' : ''}${dateTime(m.at)}</small></div>
          <div class="btn-row">
            <button class="btn small" data-act="edit-match" data-id="${m.id}">Javít</button>
            <button class="btn small danger" data-act="del-match" data-id="${m.id}">✕</button>
          </div>
        </div>`).join('') || '<div class="empty">Még nincs meccs.</div>'}
    </div>
    ${state.matches.length > ms.length ? '<button class="btn block" id="more-matches" style="margin-top:10px">Korábbi meccsek</button>' : ''}
  `;

  const refresh = async (msg) => { await loadAll({ full: true }); renderAdmin(); if (msg) toast(msg, 'ok'); };

  const nf = $app.querySelector('#news-form');
  nf.onsubmit = (e) => {
    e.preventDefault();
    busy(nf.querySelector('[type=submit]'), async () => {
      await rpc('admin_set_news', { p_token: state.token, p_text: nf.elements.text.value, p_expires_on: nf.elements.expires.value || null });
      await refresh('Hír elmentve.');
    });
  };
  $app.querySelector('#news-clear').onclick = (e) => busy(e.currentTarget, async () => {
    await rpc('admin_set_news', { p_token: state.token, p_text: null, p_expires_on: null });
    await refresh('A doboz eltűnt a ranglistáról.');
  });

  const cf = $app.querySelector('#code-form');
  cf.onsubmit = (e) => {
    e.preventDefault();
    busy(cf.querySelector('[type=submit]'), async () => {
      await rpc('admin_set_reg_code', { p_token: state.token, p_code: cf.elements.code.value });
      cf.reset();
      toast('Új kolis kód beállítva.', 'ok');
    });
  };

  const vm = $app.querySelector('#vapid-make');
  if (vm) vm.onclick = () => busy(vm, async () => {
    const k = await makeVapidKeys();
    $app.querySelector('#vapid-pub').value = k.publicKey;
    $app.querySelector('#vapid-priv').value = k.privateKey;
    $app.querySelector('#vapid-out').hidden = false;
  });
  $app.querySelectorAll('[data-copy]').forEach((b) => {
    b.onclick = async () => {
      const v = $app.querySelector('#' + b.dataset.copy).value;
      try { await navigator.clipboard.writeText(v); toast('Kimásolva.', 'ok'); } catch { $app.querySelector('#' + b.dataset.copy).select(); toast('Jelöld ki és másold ki kézzel.'); }
    };
  });
  const vs = $app.querySelector('#vapid-save');
  if (vs) vs.onclick = () => busy(vs, async () => {
    await rpc('admin_set_push_key', { p_token: state.token, p_key: $app.querySelector('#vapid-pub').value });
    await loadPushConfig();
    toast('Elmentve. Most már bekapcsolható az értesítés.', 'ok');
    renderAdmin();
  });

  renderAdminMatchForm($app.querySelector('#am-box'), refresh);

  const more = $app.querySelector('#more-matches');
  if (more) more.onclick = () => { state.adminMatchLimit += 30; renderAdmin(); };

  $app.querySelectorAll('[data-act]').forEach((b) => {
    b.onclick = () => adminAction(b.dataset.act, b.dataset.id, refresh);
  });
}

export function adminAction(act, id, refresh) {
  const t = state.token;
  if (act === 'rename') {
    const p = playerById(id);
    modal({
      title: 'Átnevezés',
      body: `<label class="field"><span>Új név</span><input class="input" name="name" maxlength="20" value="${esc(p.name)}" required></label>`,
      onOk: async (f) => { await rpc('admin_rename_player', { p_token: t, p_player_id: id, p_name: f.elements.name.value }); await refresh('Átnevezve.'); },
    });
  } else if (act === 'pin') {
    modal({
      title: `Új PIN: ${nameOf(id)}`,
      text: 'Add meg az új PIN-t, és mondd meg neki.',
      body: '<label class="field"><span>Új 4 jegyű PIN</span><input class="input pin" name="pin" inputmode="numeric" maxlength="4" pattern="\\d{4}" autocomplete="off" required></label>',
      onOk: async (f) => { await rpc('admin_reset_pin', { p_token: t, p_player_id: id, p_pin: f.elements.pin.value }); toast('PIN beállítva.', 'ok'); },
    });
  } else if (act === 'remove') {
    const hasGames = gamesOf(id, 'singles') + gamesOf(id, 'doubles') > 0;
    modal({
      title: `${nameOf(id)} eltávolítása`,
      text: hasGames
        ? 'Már játszott meccset, ezért csak elrejtjük a ranglistáról. A meccsei megmaradnak, és bármikor visszaállíthatod.'
        : 'Még nem játszott, ezért a fiókja véglegesen törlődik.',
      okText: 'Eltávolítás', danger: true,
      onOk: async () => { await rpc('admin_remove_player', { p_token: t, p_player_id: id }); await refresh('Eltávolítva.'); },
    });
  } else if (act === 'av-del') {
    modal({
      title: `${nameOf(id)} profilképe`,
      body: `<div class="av-current">${avHTML(id, 'xl')}</div>`,
      text: 'Ha nem odaillő, törölheted. Utána a kezdőbetűje látszik, és bármikor feltehet egy újat.',
      okText: 'Kép törlése', danger: true,
      onOk: async () => { await rpc('avatar_clear', { p_token: t, p_player: id }); await loadAvatars(); await refresh('Profilkép törölve.'); },
    });
  } else if (act === 'restore') {
    busy(null, async () => { await rpc('admin_restore_player', { p_token: t, p_player_id: id }); await refresh('Visszaállítva.'); });
  } else if (act === 'del-match') {
    const m = state.matches.find((x) => x.id === id);
    modal({
      title: 'Meccs törlése',
      text: `${namesOf(m.winners)} – ${namesOf(m.losers)}${m.scoreW != null ? ' (' + scoreHTML(m) + ')' : ''}. A törlés után minden ELO-pont újraszámolódik.`,
      okText: 'Törlés', danger: true,
      onOk: async () => { await rpc('admin_delete_match', { p_token: t, p_match_id: id }); await refresh('Meccs törölve, pontok újraszámolva.'); },
    });
  } else if (act === 'edit-match') {
    const m = state.matches.find((x) => x.id === id);
    let winner = m.winnerSide;
    const form = modal({
      title: 'Meccs javítása',
      text: 'Mentés után minden ELO-pont újraszámolódik.',
      body: `
        <div class="field"><span>Eredmény (nem kötelező)</span>
          <div class="score-row">
            <input class="input score-in" name="s1" type="number" inputmode="numeric" min="0" max="99" placeholder="–" value="${m.score1 ?? ''}">
            <b>:</b>
            <input class="input score-in" name="s2" type="number" inputmode="numeric" min="0" max="99" placeholder="–" value="${m.score2 ?? ''}">
          </div>
          <div class="score-names"><span>${esc(namesOf(m.side1))}</span><span>${esc(namesOf(m.side2))}</span></div>
        </div>
        <div class="field"><span>Ki nyert?</span>
          <div class="winner-pick">${[1, 2].map((s) => `
            <button type="button" class="wp ${s === winner ? 'active' : ''}" data-s="${s}">${esc(namesOf(s === 1 ? m.side1 : m.side2))}</button>`).join('')}</div>
        </div>
        <label class="field"><span>Megjegyzés</span><textarea class="textarea" name="note" maxlength="300" rows="2">${esc(m.note || '')}</textarea></label>`,
      onOk: async (f) => {
        const a = f.elements.s1.value === '' ? null : Number(f.elements.s1.value);
        const b = f.elements.s2.value === '' ? null : Number(f.elements.s2.value);
        if (a != null && b != null && a !== b) winner = a > b ? 1 : 2;
        await rpc('admin_update_match', { p_token: t, p_match_id: id, p_winner_side: winner, p_score_1: a, p_score_2: b, p_note: f.elements.note.value || null });
        await refresh('Meccs javítva, pontok újraszámolva.');
      },
    });
    form.querySelectorAll('.wp').forEach((b) => {
      b.onclick = () => { winner = +b.dataset.s; form.querySelectorAll('.wp').forEach((x) => x.classList.toggle('active', x === b)); };
    });
  }
}

/* ---------- Meccs felvétele kód/PIN nélkül, saját dátummal ---------- */
// datetime-local mező értéke helyi időben (pl. 2026-12-16T17:25)
const localInput = (d = new Date()) => {
  const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return z.toISOString().slice(0, 16);
};

function renderAdminMatchForm(box, refresh) {
  const am = state.adminMatch || (state.adminMatch = { open: false, kind: 'singles' });
  if (!am.open) {
    box.innerHTML = `
      <div class="card">
        <p class="hint" style="margin-top:0">Régi vagy elfelejtett meccs pótlása: nem kell hozzá PIN, és te adod meg, mikor játszották. Mentés után minden ELO-pont újraszámolódik.</p>
        <button class="btn primary block" type="button" id="am-open">➕ Meccs felvétele</button>
      </div>`;
    box.querySelector('#am-open').onclick = () => { am.open = true; renderAdminMatchForm(box, refresh); };
    return;
  }

  const kind = am.kind;
  const dbl = kind === 'doubles';
  // a teljes névsor, az elrejtett játékosok is (régi meccsekhez)
  const list = [...state.players].sort(byName);
  const f = { sides: dbl ? [['', ''], ['', '']] : [[''], ['']] };
  const chosen = () => f.sides.flat().filter(Boolean);
  const slot = (s, i) => `<select class="select" data-side="${s}" data-slot="${i}" aria-label="${s + 1}. oldal, ${i + 1}. játékos"></select>`;

  box.innerHTML = `
    ${kindSwitch(kind, 'am-kind')}
    <form class="card" id="am-form">
      <div class="field"><span>${dbl ? '1. csapat' : 'Játékos 1'}</span><div class="slots">${f.sides[0].map((_, i) => slot(0, i)).join('')}</div></div>
      <div class="vs-badge">VS</div>
      <div class="field"><span>${dbl ? '2. csapat' : 'Játékos 2'}</span><div class="slots">${f.sides[1].map((_, i) => slot(1, i)).join('')}</div></div>

      <div class="field"><span>Eredmény</span>
        <div class="score-row">
          <input class="input score-in" name="s1" type="number" inputmode="numeric" min="0" max="99" placeholder="–">
          <b>:</b>
          <input class="input score-in" name="s2" type="number" inputmode="numeric" min="0" max="99" placeholder="–">
        </div>
        <div class="score-names"><span id="am-sn1"></span><span id="am-sn2"></span></div>
      </div>

      <label class="field"><span>Mikor játszották?</span>
        <input class="input" type="datetime-local" name="at" max="${localInput()}" value="${esc(am.at || localInput())}" required>
      </label>

      <label class="field"><span>Megjegyzés (nem kötelező)</span>
        <textarea class="textarea" name="note" maxlength="300" rows="2"></textarea>
      </label>

      <div class="btn-row">
        <button class="btn ghost" type="button" id="am-close" style="flex:1">Mégse</button>
        <button class="btn primary" type="submit" id="am-save" style="flex:1">Rögzítés</button>
      </div>
      <p class="hint">Nem kell PIN, nem kihívás és nem kupameccs. A dátum szerinti helyére kerül a meccsek közé.</p>
    </form>`;

  box.querySelectorAll('#am-kind .tab').forEach((t) => {
    t.onclick = () => { if (am.kind !== t.dataset.kind) { am.kind = t.dataset.kind; renderAdminMatchForm(box, refresh); } };
  });
  box.querySelector('#am-close').onclick = () => { am.open = false; renderAdminMatchForm(box, refresh); };

  const form = box.querySelector('#am-form');
  const selects = [...form.querySelectorAll('select[data-side]')];
  const s1 = form.elements.s1; const s2 = form.elements.s2;
  const sideName = (s) => (f.sides[s].every(Boolean) ? namesOf(f.sides[s]) : (dbl ? `${s + 1}. csapat` : `Játékos ${s + 1}`));
  const update = () => {
    for (const sel of selects) {
      const mine = f.sides[+sel.dataset.side][+sel.dataset.slot];
      const taken = new Set(chosen().filter((id) => id !== mine));
      sel.innerHTML = '<option value="">Válassz…</option>' + list.filter((p) => !taken.has(p.id))
        .map((p) => `<option value="${p.id}" ${p.id === mine ? 'selected' : ''}>${esc(p.name)}${p.active ? '' : ' (elrejtett)'}</option>`).join('');
    }
    selects.forEach(enhanceSelect);
    form.querySelector('#am-sn1').textContent = sideName(0);
    form.querySelector('#am-sn2').textContent = sideName(1);
  };
  selects.forEach((sel) => { sel.onchange = () => { f.sides[+sel.dataset.side][+sel.dataset.slot] = sel.value; update(); }; });
  const jump = (from, to) => () => { if (from.value.length >= 2 && to.value === '') to.focus(); };
  s1.oninput = jump(s1, s2); s2.oninput = jump(s2, s1);
  form.elements.at.onchange = () => { am.at = form.elements.at.value; };
  update();

  form.onsubmit = (e) => {
    e.preventDefault();
    if (!f.sides.every((side) => side.every(Boolean))) { toast(dbl ? 'Válassz 4 játékost.' : 'Válassz 2 játékost.', 'error'); return; }
    const a = s1.value === '' ? null : Number(s1.value);
    const b = s2.value === '' ? null : Number(s2.value);
    if (a == null || b == null) { toast('Írd be mindkét pontszámot.', 'error'); return; }
    if (a === b) { toast('Döntetlen nem lehet.', 'error'); return; }
    if (Math.min(a, b) >= 10 && Math.abs(a - b) !== 2) { toast('10:10 után kettővel kell nyerni (pl. 12:10).', 'error'); return; }
    const at = new Date(form.elements.at.value);
    if (Number.isNaN(at.getTime())) { toast('Add meg, mikor játszották.', 'error'); return; }
    if (at.getTime() > Date.now() + 5 * 60000) { toast('A meccs nem lehet a jövőben.', 'error'); return; }
    const win = a > b ? 0 : 1;
    const W = f.sides[win]; const L = f.sides[1 - win];
    busy(form.querySelector('#am-save'), async () => {
      const r = await rpc('admin_record_match', {
        p_token: state.token, p_kind: kind, p_winners: W, p_losers: L,
        p_score_w: Math.max(a, b), p_score_l: Math.min(a, b),
        p_played_at: at.toISOString(), p_note: form.elements.note.value || null,
      });
      am.open = false;
      await refresh(`Rögzítve (${dateTime(at.toISOString())}): ${namesOf(W)} ${signed(r.delta ?? 0)}. Pontok újraszámolva.`);
    });
  };
}
