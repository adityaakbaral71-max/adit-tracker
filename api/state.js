// Backend: Vercel Serverless Function + Upstash Redis (REST, tanpa dependency)
const DB_URL = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const DB_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
const PIN = process.env.PARENT_PIN || '1234';
const TZ = process.env.APP_TZ || 'Asia/Jakarta';
const PR = ['subuh', 'dzuhur', 'ashar', 'maghrib', 'isya'];
const APPS = ['tiktok', 'ig', 'yt'];

async function cmd(c) {
  const r = await fetch(DB_URL, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + DB_TOKEN },
    body: JSON.stringify(c),
  });
  const j = await r.json();
  if (j.error) throw new Error(j.error);
  return j.result;
}
const get = async (k) => { const v = await cmd(['GET', k]); return v ? JSON.parse(v) : null; };
const set = (k, v) => cmd(['SET', k, JSON.stringify(v)]);
const dk = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: TZ });
const emptyDay = () => ({ done: {}, sc: { tiktok: 0, ig: 0, yt: 0 } });
const getDay = async (k) => (await get('adit:day:' + k)) || emptyDay();
const getSettings = async () =>
  (await get('adit:settings')) || { limit: 180, ibu: ['Cuci piring', 'Sapu rumah'] };

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (!DB_URL || !DB_TOKEN)
      return res.status(500).json({ error: 'Database belum terhubung (env Upstash belum ada)' });

    const now = Date.now();
    const today = dk(now);
    const st = await getSettings();
    const isParent = req.headers['x-pin'] === PIN;
    const wantOrtu = req.query.view === 'ortu';
    const b = req.body && typeof req.body === 'object' ? req.body : {};

    if (wantOrtu && !isParent) return res.status(401).json({ error: 'PIN salah' });

    if (req.method === 'POST') {
      const a = b.action;
      if (a === 'settings') {
        if (!isParent) return res.status(401).json({ error: 'PIN salah' });
        const limit = parseInt(b.limit, 10);
        const ibu = Array.isArray(b.ibu) ? b.ibu.map((s) => String(s).trim().slice(0, 40)).filter(Boolean).slice(0, 10) : st.ibu;
        await set('adit:settings', { limit: limit > 0 && limit <= 1440 ? limit : st.limit, ibu: ibu.length ? ibu : st.ibu });
      } else {
        const d = await getDay(today);
        let run = await get('adit:running');
        const stop = async () => {
          if (!run) return;
          const el = Math.max(0, Math.floor((now - run.start) / 1000));
          const dd = run.day === today ? d : await getDay(run.day);
          dd.sc[run.app] = (dd.sc[run.app] || 0) + el;
          if (dd !== d) await set('adit:day:' + run.day, dd);
          await cmd(['DEL', 'adit:running']);
          run = null;
        };
        if (a === 'toggle') {
          const ok = PR.concat(['kamar'], st.ibu.map((_, i) => 'ibu' + i));
          if (!ok.includes(b.id)) return res.status(400).json({ error: 'id salah' });
          d.done[b.id] = !d.done[b.id];
        } else if (a === 'start') {
          if (!APPS.includes(b.app)) return res.status(400).json({ error: 'app salah' });
          await stop();
          await set('adit:running', { app: b.app, start: now, day: today });
        } else if (a === 'stop') {
          await stop();
        } else if (a === 'addmin') {
          const m = parseInt(b.min, 10);
          if (!APPS.includes(b.app) || !(m > 0 && m <= 180)) return res.status(400).json({ error: 'input salah' });
          d.sc[b.app] += m * 60;
        } else return res.status(400).json({ error: 'action salah' });
        await set('adit:day:' + today, d);
      }
    }

    const st2 = await getSettings();
    const run = await get('adit:running');

    if (!wantOrtu) {
      const d = await getDay(today);
      return res.json({ now, date: today, settings: st2, done: d.done, sc: d.sc, running: run });
    }

    const ids = (st2.ibu.length + 6);
    const days = [];
    for (let i = 0; i < 7; i++) days.push(dk(now - i * 86400000));
    const rows = await Promise.all(days.map((k) => getDay(k)));
    const hist = rows.map((d, i) => {
      const sc = { ...d.sc };
      if (run && run.day === days[i]) sc[run.app] += Math.max(0, Math.floor((now - run.start) / 1000));
      const ok = PR.concat(['kamar'], st2.ibu.map((_, j) => 'ibu' + j));
      return { date: days[i], done: d.done, count: ok.filter((x) => d.done[x]).length, total: ids, sc };
    });
    return res.json({ now, date: today, settings: st2, running: run, hist });
  } catch (e) {
    return res.status(500).json({ error: String(e.message || e) });
  }
};
