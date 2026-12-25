const STATUSES = ["አዲስ", "ተረጋግጧል", "ደርሷል", "ተሰርዟል"];
const json = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export default {
  async fetch(req, env) {
    if (new URL(req.url).pathname !== "/api/orders") return new Response("Not found", { status: 404 });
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

  async fetch(req) {
    const ip = req.headers.get("cf-connecting-ip") || "?";
    let body = {};
    if (req.method !== "GET") {
      const text = await req.text();
      if (text.length > 8000) return json({ error: "too big" }, 413);
      try { body = JSON.parse(text) || {}; } catch { return json({ error: "bad json" }, 400); }
    }

    if (req.method === "POST") {
      const s = (v, n) => String(v || "").trim().slice(0, n);
      const o = { name: s(body.name, 80), phone: s(body.phone, 20), address: s(body.address, 200), pay: s(body.pay, 60), text: s(body.text, 3000), total: Number(body.total) || 0 };
      if (!o.name || !o.phone || !o.address || !o.text) return json({ error: "missing" }, 400);
      if (this.limited("post:" + ip, 30)) return json({ error: "too many" }, 429);
      const last = [...(await this.db.list({ prefix: "o:", reverse: true, limit: 20 })).values()];
      if (last.some(p => p.text === o.text && Date.now() - p.at < 120000)) return json({ ok: true });
      const at = Date.now(), id = "o:" + at + "-" + crypto.randomUUID().slice(0, 8);
      await this.db.put(id, { ...o, id, at, status: STATUSES[0] });
      return json({ ok: true });
    }

    // Everything below is for the shop owner only
    const key = this.env.ADMIN_KEY;
    if (!key) return json({ error: "no key set" }, 503);
    if (req.headers.get("x-key") !== key) {
      return this.limited("bad:" + ip, 10) ? json({ error: "too many" }, 429) : json({ error: "wrong key" }, 401);
    }
    if (req.method === "GET") return json([...(await this.db.list({ prefix: "o:", reverse: true, limit: 300 })).values()]);
    if (req.method === "PATCH") {
      const o = String(body.id).startsWith("o:") && await this.db.get(body.id);
      if (!o || !STATUSES.includes(body.status)) return json({ error: "bad request" }, 400);
      o.status = body.status;
      await this.db.put(o.id, o);
      return json({ ok: true });
    }
    return json({ error: "method" }, 405);
  }
}
