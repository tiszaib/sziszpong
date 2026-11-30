// SZISZpong · send-push (Supabase Edge Function)
// Az adatbázis szól ide, amikor új értesítés került a push_outbox táblába: elküldi a számát és egy jelszót.
// A függvény ezekkel elkéri az üzenetet és a címzett eszközöket (push_claim), kiküldi, majd jelenti az eredményt (push_report).
// Egy üzenetet csak egyszer lehet elkérni, ezért ha valaki kívülről hívogatná a függvényt, akkor sem tudna vele senkinek üzenetet küldeni.
//
// Beállítás (Supabase → Edge Functions → Secrets):
//   VAPID_PUBLIC_KEY   a nyilvános kulcs (B betűvel kezdődik)
//   VAPID_PRIVATE_KEY  a privát kulcs (SOHA ne küldd el senkinek, ne írd a kódba)
// A függvénynél a JWT-ellenőrzést ki kell kapcsolni ("Verify JWT" / "Enforce JWT verification": off),
// mert az adatbázis kulcs nélkül hívja.
import webpush from 'npm:web-push@3.6.7';

const env = (k) => Deno.env.get(k) || '';
const PUBLISHABLE = 'sb_publishable_l3em3UvEYB9Xdcw-Zfb8yg_bHCMMZX8';   // nyilvános kulcs (ugyanaz, mint a config.js-ben)

function apiKey() {
  if (env('SUPABASE_ANON_KEY')) return env('SUPABASE_ANON_KEY');
  try { const k = JSON.parse(env('SUPABASE_PUBLISHABLE_KEYS')); const v = Object.values(k)[0]; if (v) return v; } catch { /* nincs */ }
  return PUBLISHABLE;
}

async function rpc(fn, args) {
  const key = apiKey();
  const headers = { 'content-type': 'application/json', apikey: key };
  if (key.startsWith('eyJ')) headers.authorization = `Bearer ${key}`;
  const res = await fetch(`${env('SUPABASE_URL')}/rest/v1/rpc/${fn}`, { method: 'POST', headers, body: JSON.stringify(args) });
  if (!res.ok) throw new Error(`${fn}: ${res.status} ${await res.text()}`);
  return res.json();
}

const reply = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });

export async function handle(req) {
  if (req.method !== 'POST') return reply({ ok: true, info: 'SZISZpong send-push' });
  let body;
  try { body = await req.json(); } catch { return reply({ error: 'bad json' }, 400); }
  const id = Number(body?.id);
  const secret = String(body?.secret || '');
  if (!Number.isInteger(id) || id <= 0 || !/^[0-9a-f-]{36}$/i.test(secret)) return reply({ error: 'bad request' }, 400);
  if (!env('VAPID_PUBLIC_KEY') || !env('VAPID_PRIVATE_KEY')) return reply({ error: 'Hiányzik a VAPID_PUBLIC_KEY vagy a VAPID_PRIVATE_KEY a Secrets közül.' }, 500);

  const job = await rpc('push_claim', { p_id: id, p_secret: secret });
  if (!job) return reply({ skipped: true });     // már elküldve, vagy nincs ilyen

  webpush.setVapidDetails('https://tiszaib.github.io/sziszpong/', env('VAPID_PUBLIC_KEY'), env('VAPID_PRIVATE_KEY'));
  const payload = JSON.stringify(job.msg);
  const ok = []; const gone = []; const failed = [];
  await Promise.all((job.subs || []).map(async (s) => {
    try {
      await webpush.sendNotification(s, payload, { TTL: 24 * 3600, urgency: 'high' });
      ok.push(s.endpoint);
    } catch (e) {
      const code = e?.statusCode;
      if (code === 404 || code === 410) gone.push(s.endpoint);        // az eszköz leiratkozott
      else { failed.push(s.endpoint); console.error('push hiba', code, e?.body || e?.message); }
    }
  }));
  await rpc('push_report', { p_id: id, p_secret: secret, p_ok: ok, p_gone: gone, p_failed: failed });
  return reply({ ok: ok.length, gone: gone.length, failed: failed.length });
}

Deno.serve((req) => handle(req).catch((e) => { console.error(e); return reply({ error: String(e?.message || e) }, 500); }));
