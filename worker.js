const STATUSES = ["አዲስ", "ተረጋግጧል", "ደርሷል", "ተሰርዟል"];
const json = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export default {
  async fetch(req, env) {
    if (!["/api/orders", "/api/stock", "/api/telegram"].includes(new URL(req.url).pathname)) return new Response("Not found", { status: 404 });
    return env.ORDERS.get(env.ORDERS.idFromName("main")).fetch(req);
  }
};

export class Orders {
  constructor(state, env) { this.db = state.storage; this.env = env; this.hits = new Map(); }

  limited(key, max) {
    const now = Date.now(), a = (this.hits.get(key) || []).filter(t => now - t < 600000);
    this.hits.set(key, a);
    if (a.length >= max) return true;
    a.push(now);
    return false;
  }

  async tg(method, data) {
    const r = await fetch("https://api.telegram.org/bot" + this.env.TG_TOKEN + "/" + method, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data || {}), signal: AbortSignal.timeout(5000)
    });
    return r.json();
  }

  async fetch(req) {
    const ip = req.headers.get("cf-connecting-ip") || "?";
    const isStock = new URL(req.url).pathname === "/api/stock";
    if (isStock && req.method === "GET") return json((await this.db.get("stock")) || {});
    let body = {};
    if (req.method !== "GET") {
      const text = await req.text();
      if (text.length > 8000) return json({ error: "too big" }, 413);
      try { body = JSON.parse(text || "{}") || {}; } catch { return json({ error: "bad json" }, 400); }
    }

    const isTg = new URL(req.url).pathname === "/api/telegram";
    if (req.method === "POST" && !isStock && !isTg) {
      const s = (v, n) => String(v || "").trim().slice(0, n);
      const o = { name: s(body.name, 80), phone: s(body.phone, 20), address: s(body.address, 200), pay: s(body.pay, 60), text: s(body.text, 3000), total: Number(body.total) || 0 };
      o.items = (Array.isArray(body.items) ? body.items : []).slice(0, 50)
        .map(i => ({ id: String(i && i.id).slice(0, 80), q: Math.min(999, Math.max(1, Math.floor(i && i.q) || 1)) }));
      if (!o.name || !o.phone || !o.address || !o.text) return json({ error: "missing" }, 400);
      if (this.limited("post:" + ip, 30)) return json({ error: "too many" }, 429);
      const last = [...(await this.db.list({ prefix: "o:", reverse: true, limit: 20 })).values()];
      if (last.some(p => p.text === o.text && Date.now() - p.at < 120000)) return json({ ok: true });
      const at = Date.now(), id = "o:" + at + "-" + crypto.randomUUID().slice(0, 8);
      await this.db.put(id, { ...o, id, at, status: STATUSES[0] });
      try {
        const chat = this.env.TG_TOKEN && await this.db.get("chat");
        if (chat) await this.tg("sendMessage", { chat_id: chat, text: "🔔 አዲስ ትዕዛዝ\n\n" + o.text });
      } catch {} // the order is saved even if Telegram is unreachable
      return json({ ok: true });
    }

    // Everything below is for the shop owner only
    const key = this.env.ADMIN_KEY;
    if (!key) return json({ error: "no key set" }, 503);
    if (req.headers.get("x-key") !== key) {
      return this.limited("bad:" + ip, 10) ? json({ error: "too many" }, 429) : json({ error: "wrong key" }, 401);
    }
    if (isTg) {
      if (req.method !== "POST") return json({ error: "method" }, 405);
      if (!this.env.TG_TOKEN) return json({ error: "no token" }, 424);
      const me = await this.tg("getMe");
      if (!me.ok) return json({ why: "ቶከኑ ትክክል አይደለም። TG_TOKEN እንደገና ያስገቡ።" }, 400);
      const bot = "@" + me.result.username;
      const u = await this.tg("getUpdates");
      if (!u.ok) return json({ why: u.error_code === 409 ? bot + " ከሌላ አገልግሎት ጋር ተያይዟል። አዲስ bot ይፍጠሩ።" : "ቴሌግራም፦ " + u.description }, 400);
      const m = (u.result || []).map(x => x.message).filter(x => x && x.chat.type === "private").pop();
      if (!m) return json({ why: "ቶከኑ የ " + bot + " ነው፤ መልእክት አልደረሰውም። ወደ " + bot + " ሰላም ይላኩና እንደገና ይንኩ።" }, 404);
      await this.db.put("chat", m.chat.id);
      await this.tg("sendMessage", { chat_id: m.chat.id, text: "✅ የDilla Mart ትዕዛዝ ማሳወቂያ ተገናኝቷል።" });
      return json({ name: m.chat.first_name || "" });
    }
    if (isStock) {
      const n = Number(body.n), id = String(body.id || "").slice(0, 80);
      if (req.method !== "PATCH" || !id) return json({ error: "bad request" }, 400);
      const stock = (await this.db.get("stock")) || {};
      if (body.n === "" || !Number.isFinite(n)) delete stock[id];
      else stock[id] = Math.max(0, Math.floor(n));
      await this.db.put("stock", stock);
      return json({ ok: true });
    }
    if (req.method === "GET") return json([...(await this.db.list({ prefix: "o:", reverse: true, limit: 300 })).values()]);
    if (req.method === "DELETE") {
      if (!String(body.id).startsWith("o:")) return json({ error: "bad request" }, 400);
      await this.db.delete(body.id);
      return json({ ok: true });
    }
    if (req.method === "PATCH") {
      const o = String(body.id).startsWith("o:") && await this.db.get(body.id);
      if (!o || !STATUSES.includes(body.status)) return json({ error: "bad request" }, 400);
      o.status = body.status;
      // Count down once when confirmed or delivered; give back if reopened or cancelled
      const take = o.status === STATUSES[1] || o.status === STATUSES[2];
      if (take !== !!o.taken) {
        const stock = (await this.db.get("stock")) || {};
        for (const i of o.items || []) {
          if (stock[i.id] !== undefined) stock[i.id] += take ? -i.q : i.q;
        }
        await this.db.put("stock", stock);
        o.taken = take;
      }
      await this.db.put(o.id, o);
      return json({ ok: true });
    }
    return json({ error: "method" }, 405);
  }
}
