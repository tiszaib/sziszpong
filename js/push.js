// SZISZpong · Értesítések (push)
// A telefon csak akkor enged értesítést, ha a felhasználó egyszer rányom egy gombra és jóváhagyja.
// Ezért bejelentkezés után egy kártya megkérdezi (legfeljebb kétszer, 7 nap különbséggel), és a profilon ki-be kapcsolható.
// Ha a 006_ertesitesek.sql még nem futott le, vagy az admin még nem állította be a kulcsot, semmi nem látszik belőle.
import { esc, rpc, sb, state, store, toast } from './core.js';

const KEY = 'sziszpong.push';
const WEEK = 7 * 86400000;
state.push = { enabled: true, key: null };
try { state.push.key = JSON.parse(store.get(KEY))?.cfgKey || null; } catch { /* nincs */ }

const local = () => { try { return JSON.parse(store.get(KEY)) || {}; } catch { return {}; } };
const save = (o) => store.set(KEY, JSON.stringify({ ...local(), ...o }));

export const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
export const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = () => window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
const needsInstall = () => isIOS() && !standalone();
// be van-e állítva (SQL + kulcs)
export const pushReady = () => state.push.enabled && !!state.push.key;

export function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('sw.js').catch(() => { /* nem baj, az app enélkül is megy */ });
  // ha a koppintásnál a böngésző nem tud odanavigálni, üzenetben kérjük
  navigator.serviceWorker.addEventListener('message', (e) => { if (e.data?.type === 'nav' && e.data.hash) location.hash = e.data.hash; });
}

export async function loadPushConfig() {
  const { data, error } = await sb.rpc('push_config');
  if (error) {
    if (/push_config|function|schema cache/i.test(error.message || '')) state.push.enabled = false;
    return;
  }
  state.push.key = data?.key || null;
  save({ cfgKey: state.push.key });
}

const toU8 = (b64u) => {
  const b = atob(b64u.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64u.length % 4)) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};
async function registration() {
  await navigator.serviceWorker.register('sw.js');
  return navigator.serviceWorker.ready;
}
async function currentSub() {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return reg ? reg.pushManager.getSubscription() : null;
}
async function sendSub(sub, prefs) {
  const j = sub.toJSON();
  await rpc('push_subscribe', { p_token: state.token, p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth, p_ch: prefs.ch, p_cup: prefs.cup });
  save({ on: true, ch: prefs.ch, cup: prefs.cup, key: state.push.key, who: state.me.id, at: Date.now() });
}

// Bekapcsolás (gombnyomásra; itt kéri a telefon az engedélyt)
export async function enablePush(prefs = { ch: true, cup: true }) {
  if (!pushSupported()) throw new Error('Ez a böngésző nem tud értesítést fogadni.');
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') {
    throw new Error(perm === 'denied' ? 'A telefon letiltotta az értesítéseket. A beállításaiban tudod engedélyezni.' : 'Nem engedélyezted az értesítéseket.');
  }
  const reg = await registration();
  let sub = await reg.pushManager.getSubscription();
  if (sub && local().key && local().key !== state.push.key) { await sub.unsubscribe().catch(() => {}); sub = null; }   // új kulcs: újra fel kell iratkozni
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toU8(state.push.key) });
  await sendSub(sub, prefs);
}

export async function disablePush() {
  const sub = await currentSub();
  if (sub) {
    const ep = sub.endpoint;
    await sub.unsubscribe().catch(() => {});
    await rpc('push_unsubscribe', { p_endpoint: ep }).catch(() => {});
  }
  save({ on: false });
}

export async function setPrefs(ch, cup) {
  const sub = await currentSub();
  if (!sub) throw new Error('Ez az eszköz nincs feliratkozva.');
  await rpc('push_prefs', { p_token: state.token, p_endpoint: sub.endpoint, p_ch: ch, p_cup: cup });
  save({ ch, cup });
}

export const pushTest = () => rpc('push_test', { p_token: state.token });

// Indításkor: ha ezen az eszközön be van kapcsolva, frissítjük a szerveren (másik név, új kulcs, vagy egy hete nem volt)
export async function pushSync() {
  if (!pushReady() || !state.me || !pushSupported() || Notification.permission !== 'granted') return;
  const l = local(); if (!l.on) return;
  const sub = await currentSub();
  if (!sub) { save({ on: false }); return; }
  if (l.key !== state.push.key) { await enablePush({ ch: l.ch !== false, cup: l.cup !== false }); return; }
  if (l.who !== state.me.id || Date.now() - (l.at || 0) > WEEK) await sendSub(sub, { ch: l.ch !== false, cup: l.cup !== false });
}

// Kijelentkezéskor ez az eszköz ne kapjon tovább értesítést a kilépett ember nevében
export async function pushOnLogout() {
  try {
    const sub = await currentSub();
    if (sub) { await rpc('push_unsubscribe', { p_endpoint: sub.endpoint }).catch(() => {}); await sub.unsubscribe().catch(() => {}); }
  } catch { /* nem baj */ }
  save({ on: false });
}

/* ---------- Kérdező kártya a ranglista tetején ---------- */
// Legfeljebb kétszer kérdez: először, és ha akkor a „Később” gombot nyomta, 7 nap múlva még egyszer.
function shouldAsk() {
  if (!pushReady() || !pushSupported() || needsInstall() || !state.me) return false;
  if (Notification.permission === 'denied') return false;
  const l = local();
  if (l.on) return false;
  const asks = l.asks || 0;
  return asks === 0 || (asks === 1 && Date.now() - (l.lastAsk || 0) >= WEEK);
}
export const pushAskHTML = () => (shouldAsk() ? `
  <div class="push-ask" id="push-ask">
    <span class="push-ic">🔔</span>
    <div class="push-tx"><b>Kérsz értesítést?</b><span>Szólunk, ha kihívnak, vagy Lánchíd Kupa indul.</span></div>
    <div class="push-btns"><button type="button" class="btn primary" data-push-yes>Igen</button><button type="button" class="btn ghost" data-push-later>Később</button></div>
  </div>` : '');
export function bindPushAsk(root) {
  const card = root.querySelector('#push-ask'); if (!card) return;
  const done = () => { card.classList.add('gone'); setTimeout(() => card.remove(), 300); };
  card.querySelector('[data-push-later]').onclick = () => { save({ asks: (local().asks || 0) + 1, lastAsk: Date.now() }); done(); };
  card.querySelector('[data-push-yes]').onclick = async (e) => {
    e.currentTarget.disabled = true;
    try { await enablePush(); toast('Bekapcsolva! 🔔 A profilodon bármikor kikapcsolhatod.', 'ok'); done(); }
    catch (err) { toast(err.message, 'error'); if (Notification.permission === 'denied') done(); else e.currentTarget.disabled = false; }
  };
}

/* ---------- Beállítások a saját profilon ---------- */
export const pushCardHTML = () => (pushReady() ? '<div class="card push-card" id="push-card"><div class="push-h"><span>🔔</span><b>Értesítések</b></div><div class="push-body"><span class="spinner" style="width:18px;height:18px;border-width:2px"></span></div></div>' : '');

export async function bindPushCard(root) {
  const card = root.querySelector('#push-card'); if (!card) return;
  const body = card.querySelector('.push-body');
  const draw = async () => {
    if (!pushSupported() && !needsInstall()) { body.innerHTML = '<p class="hint">Ez a böngésző nem tud értesítést fogadni.</p>'; return; }
    if (needsInstall()) {
      body.innerHTML = '<p class="hint">iPhone-on akkor kapsz értesítést, ha az app a főképernyőn van: a Safariban koppints a <b>Megosztás</b> gombra, majd a <b>Főképernyőhöz adás</b>-ra, és onnan nyisd meg az appot.</p>';
      return;
    }
    if (Notification.permission === 'denied') {
      body.innerHTML = '<p class="hint">A telefon beállításaiban le vannak tiltva az értesítések ennél az oldalnál. Ott tudod újra engedélyezni.</p>';
      return;
    }
    const l = local(); const on = !!(l.on && (await currentSub()));
    const sw = (id, label, sub, val) => `<button type="button" class="ch-toggle push-sw ${val ? '' : 'off'}" id="${id}" role="switch" aria-checked="${val}"><span><b>${label}</b><small>${esc(sub)}</small></span><span class="sw"></span></button>`;
    body.innerHTML = `
      ${sw('push-main', on ? 'Bekapcsolva' : 'Kikapcsolva', on ? 'ezen az eszközön' : 'koppints a bekapcsoláshoz', on)}
      ${on ? `
        ${sw('push-ch', '⚔️ Kihívások', 'ha kihívnak, vagy elfogadják a kihívásod', l.ch !== false)}
        ${sw('push-cup', '🏆 Lánchíd Kupa', 'új kupa, sorsolás, következő ellenfél, bajnok', l.cup !== false)}
        <button type="button" class="btn block" id="push-test">Próba-értesítés küldése</button>` : ''}`;
    const run = (btn, fn) => async () => { btn.disabled = true; try { await fn(); } catch (err) { toast(err.message, 'error'); } await draw(); };
    const main = body.querySelector('#push-main');
    main.onclick = run(main, async () => { if (on) { await disablePush(); toast('Kikapcsolva.'); } else { await enablePush(); toast('Bekapcsolva! 🔔', 'ok'); } });
    const ch = body.querySelector('#push-ch'); const cup = body.querySelector('#push-cup');
    if (ch) ch.onclick = run(ch, () => setPrefs(!(l.ch !== false), l.cup !== false));
    if (cup) cup.onclick = run(cup, () => setPrefs(l.ch !== false, !(l.cup !== false)));
    const t = body.querySelector('#push-test');
    if (t) t.onclick = async () => { t.disabled = true; try { await pushTest(); toast('Elküldtem, pár másodpercen belül megjön.', 'ok'); } catch (err) { toast(err.message, 'error'); } t.disabled = false; };
  };
  try { await draw(); } catch { body.innerHTML = '<p class="hint">Most nem érem el a beállításokat.</p>'; }
}

/* ---------- Admin: VAPID kulcspár előállítása a böngészőben ---------- */
// A privát kulcs csak ezen a képernyőn létezik: innen másolod a Supabase Secrets-be, és sehova nem mentjük.
export async function makeVapidKeys() {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
  const b64u = (u8) => btoa(String.fromCharCode(...u8)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return { publicKey: b64u(raw), privateKey: jwk.d };
}
