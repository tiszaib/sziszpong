// SZISZpong · Profilképek
// A képek aprók (128×128, kb. 5–7 KB). A telefon elmenti őket, és csak az azóta változottakat kéri le.
// Ha a 005_profilkep.sql még nem futott le, minden marad a régi (kezdőbetűs kör, nincs feltöltés).
import { $modal, closeModal, esc, playerById, rpc, sb, state, store, toast } from './core.js';

const CACHE_KEY = 'sziszpong.avatars.v1';
const SIZE = 128;            // a mentett kép mérete (pixel)
const MAX_LEN = 14000;       // a szerver 16 000 karaktert enged, ennél kisebbre tömörítünk
const VIEW = 260;            // a kivágó mérete a képernyőn

state.av = { imgs: new Map(), urls: new Map(), at: null, enabled: true };

// data:image/...;base64 → rövid blob: cím (így a listákban nem ismétlődik a hosszú szöveg)
function toUrl(img) {
  try {
    const comma = img.indexOf(',');
    const bin = atob(img.slice(comma + 1));
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return URL.createObjectURL(new Blob([u8], { type: img.slice(5, img.indexOf(';')) }));
  } catch { return img; }
}
function put(id, img) {
  const old = state.av.urls.get(id);
  if (old?.startsWith('blob:')) URL.revokeObjectURL(old);
  if (img) { state.av.imgs.set(id, img); state.av.urls.set(id, toUrl(img)); }
  else { state.av.imgs.delete(id); state.av.urls.delete(id); }
}
const save = () => store.set(CACHE_KEY, JSON.stringify({ at: state.av.at, imgs: Object.fromEntries(state.av.imgs) }));

export function readAvatarCache() {
  try {
    const c = JSON.parse(store.get(CACHE_KEY));
    if (!c || typeof c.imgs !== 'object') return;
    for (const [id, img] of Object.entries(c.imgs)) put(id, img);
    state.av.at = c.at || null;
  } catch { /* nincs */ }
}

// Az azóta változott képek. true, ha volt változás.
export async function loadAvatars() {
  if (!state.av.enabled) return false;
  const { data, error } = await sb.rpc('avatars_since', { p_after: state.av.at });
  if (error) {
    if (/avatars_since|function|schema cache/i.test(error.message || '')) state.av.enabled = false;
    return false;
  }
  const rows = data || [];
  for (const r of rows) {
    if ((state.av.imgs.get(r.p) || null) !== (r.img || null)) put(r.p, r.img);
    state.av.at = r.at;      // a szerver szövegét tároljuk (mikroszekundum pontosan)
  }
  if (rows.length) save();
  return rows.length > 0;
}

export const avatarUrl = (id) => state.av.urls.get(id) || null;
const initial = (id) => (playerById(id)?.name || '?').trim().charAt(0).toUpperCase();

// Kerek kép, vagy ha nincs, a kezdőbetű
export function avHTML(id, cls = '') {
  const u = avatarUrl(id);
  return `<span class="av ${cls} ${u ? 'pic' : ''}" aria-hidden="true">${u ? `<img src="${u}" alt="" decoding="async">` : `<b>${esc(initial(id))}</b>`}</span>`;
}

/* ---------- Saját kép beállítása: kiválasztás, kivágás, mentés ---------- */
export function openAvatarMenu(onDone) {
  const id = state.me.id;
  const has = !!avatarUrl(id);
  $modal.innerHTML = `
    <div class="modal-box av-box" role="dialog" aria-modal="true">
      <h3>Profilkép</h3>
      <div class="av-current">${avHTML(id, 'xl')}</div>
      <label class="btn primary block av-pick">📷 ${has ? 'Új kép választása' : 'Kép választása'}
        <input type="file" accept="image/*" hidden>
      </label>
      ${has ? '<button type="button" class="btn danger block" data-av-del>Kép törlése</button>' : ''}
      <button type="button" class="btn ghost block" data-close>Mégse</button>
      <p class="hint">Mindenki látja a ranglistán és a kupában. Csak olyan képet tegyél fel, amit vállalsz. 🙂</p>
    </div>`;
  $modal.hidden = false;
  $modal.onclick = (e) => { if (e.target === $modal || e.target.closest('[data-close]')) closeModal(); };
  $modal.querySelector('input[type=file]').onchange = (e) => { const f = e.target.files?.[0]; if (f) openCropper(f, onDone); };
  const del = $modal.querySelector('[data-av-del]');
  if (del) del.onclick = async () => {
    del.disabled = true;
    try {
      await rpc('avatar_clear', { p_token: state.token, p_player: id });
      put(id, null); save(); closeModal(); toast('Töröltem a képed.', 'ok'); onDone?.();
    } catch (err) { toast(err.message, 'error'); del.disabled = false; }
  };
}

async function decode(file) {
  if (window.createImageBitmap) {
    try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { /* régi böngésző: alább */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const im = new Image(); im.src = url; await im.decode();
    return im;
  } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
}

async function openCropper(file, onDone) {
  let img;
  try { img = await decode(file); } catch { toast('Ezt a képet nem tudom megnyitni, próbálj egy másikat.', 'error'); return; }
  const w = img.width; const h = img.height;
  const base = Math.max(VIEW / w, VIEW / h);       // ennyinél tölti ki a kört
  let zoom = 1; let ox = 0; let oy = 0;            // ox, oy: a kép közepe a kör közepéhez képest
  const clamp = () => {
    const s = base * zoom;
    const mx = Math.max(0, (w * s - VIEW) / 2); const my = Math.max(0, (h * s - VIEW) / 2);
    ox = Math.min(mx, Math.max(-mx, ox)); oy = Math.min(my, Math.max(-my, oy));
  };
  const paint = (ctx, size) => {
    const k = size / VIEW; const s = base * zoom * k;
    ctx.fillStyle = '#1b1b2b'; ctx.fillRect(0, 0, size, size);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, size / 2 + ox * k - (w * s) / 2, size / 2 + oy * k - (h * s) / 2, w * s, h * s);
  };

  $modal.innerHTML = `
    <div class="modal-box av-box" role="dialog" aria-modal="true">
      <h3>Igazítsd a körbe</h3>
      <div class="av-crop"><canvas width="${VIEW * 2}" height="${VIEW * 2}"></canvas><i class="av-ring"></i></div>
      <label class="av-zoom"><span>−</span><input type="range" min="1" max="4" step="0.01" value="1" aria-label="Nagyítás"><span>+</span></label>
      <p class="hint" style="text-align:center;margin-top:0">Húzd ujjal, a csúszkával nagyíts.</p>
      <div class="btn-row">
        <button type="button" class="btn ghost" data-close style="flex:1">Mégse</button>
        <button type="button" class="btn primary" data-av-save style="flex:1">Mentés</button>
      </div>
    </div>`;
  $modal.hidden = false;
  const cv = $modal.querySelector('.av-crop canvas'); const ctx = cv.getContext('2d');
  const draw = () => { clamp(); ctx.setTransform(1, 0, 0, 1, 0, 0); paint(ctx, VIEW * 2); };
  draw();

  // húzás (egy ujj) és csípés (két ujj)
  const zr = $modal.querySelector('.av-zoom input');
  const pts = new Map(); let pinch = null;
  const setZoom = (z) => { zoom = Math.min(4, Math.max(1, z)); zr.value = zoom; draw(); };
  cv.style.touchAction = 'none';
  cv.onpointerdown = (e) => { cv.setPointerCapture(e.pointerId); pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); pinch = null; };
  cv.onpointermove = (e) => {
    const p = pts.get(e.pointerId); if (!p) return;
    const scale = VIEW / cv.getBoundingClientRect().width;
    if (pts.size === 1) { ox += (e.clientX - p.x) * scale; oy += (e.clientY - p.y) * scale; draw(); }
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 2) {
      const [a, b] = [...pts.values()]; const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinch) setZoom(pinch.z * (d / pinch.d)); else pinch = { d, z: zoom };
    }
  };
  cv.onpointerup = cv.onpointercancel = (e) => { pts.delete(e.pointerId); pinch = null; };
  cv.onwheel = (e) => { e.preventDefault(); setZoom(zoom * (e.deltaY < 0 ? 1.08 : 1 / 1.08)); };
  zr.oninput = () => setZoom(+zr.value);

  $modal.onclick = (e) => { if (e.target === $modal || e.target.closest('[data-close]')) closeModal(); };
  const btn = $modal.querySelector('[data-av-save]');
  btn.onclick = async () => {
    btn.disabled = true;
    try {
      const out = document.createElement('canvas'); out.width = out.height = SIZE;
      paint(out.getContext('2d'), SIZE);
      const data = encode(out);
      await rpc('avatar_set', { p_token: state.token, p_img: data });
      put(state.me.id, data); save();
      closeModal(); toast('Kész, mindenki látja az új képed!', 'ok'); onDone?.();
    } catch (err) { toast(err.message, 'error'); btn.disabled = false; }
  };
}

// webp, ha a böngésző tud ilyet (Safari régebben nem), különben jpeg; addig tömörítünk, amíg belefér
function encode(canvas) {
  for (const q of [0.82, 0.7, 0.58, 0.45, 0.35]) {
    let d = canvas.toDataURL('image/webp', q);
    if (!d.startsWith('data:image/webp')) d = canvas.toDataURL('image/jpeg', q);
    if (d.length <= MAX_LEN) return d;
  }
  throw new Error('Túl nagy a kép, próbálj egy másikat.');
}
