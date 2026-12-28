const STATUSES = ["አዲስ", "ተረጋግጧል", "ደርሷል", "ተሰርዟል"];
const json = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export default {
  async fetch(req, env) {
    const u = new URL(req.url);
    if (u.pathname === "/s") {
      const d = await (await env.ASSETS.fetch(new URL("/products.json", u))).json();
      const p = d.products.find(x => String(x.id) === u.searchParams.get("p"));
      if (!p) return Response.redirect(u.origin + "/", 302);
      const e = v => String(v ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
      const to = "/?p=" + encodeURIComponent(p.id);
      const title = e(p.n + " · " + Number(p.p).toLocaleString("en-US") + " ብር");
      const img = p.img ? e(new URL(p.img, u.origin + "/").href) : u.origin + "/icon-512.jpg";
      return new Response(`<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><meta name="robots" content="noindex"><meta property="og:type" content="website"><meta property="og:site_name" content="Dilla Mart"><meta property="og:title" content="${title}"><meta property="og:description" content="${e(p.d || "Dilla Mart ላይ ይዘዙ").slice(0, 200)}"><meta property="og:image" content="${img}"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:image" content="${img}"><script>location.replace(${JSON.stringify(to)})</script></head><body><a href="${e(to)}">${title}</a></body></html>`, { headers: { "content-type": "text/html; charset=utf-8" } });
    }
    if (u.pathname === "/sitemap.xml") {
      const d = await (await env.ASSETS.fetch(new URL("/products.json", u))).json();
      const locs = ["/", ...d.products.map(p => "/?p=" + encodeURIComponent(p.id))];
      return new Response('<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + locs.map(l => "<url><loc>" + u.origin + l + "</loc></url>").join("") + "</urlset>", { headers: { "content-type": "application/xml" } });
    }
    if (!["/api/orders", "/api/stock", "/api/telegram", "/api/status", "/api/reviews", "/api/hit"].includes(new URL(req.url).pathname)) return new Response("Not found", { status: 404 });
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

  async price(items, url) {
    try {
      const d = await (await this.env.ASSETS.fetch(new URL("/products.json", url))).json();
      let sum = 0;
      for (const i of items) {
        const [pid, size] = i.id.split("|"), p = d.products.find(x => x.id === pid);
        const unit = p && (size ? (p.opts || []).find(o => o.n === size)?.p : p.p);
        if (!unit) return null;
        sum += unit * i.q;
      }
      const fee = d.settings?.fee;
      return items.length ? sum + (fee == null ? 100 : Number(fee)) : null;
    } catch { return null; }
  }

  async warnLow(items, stock, url) {
    try {
      const chat = this.env.TG_TOKEN && await this.db.get("chat");
      const low = [...new Set(items.map(i => i.id))].filter(id => stock[id] !== undefined && stock[id] <= 2);
      if (!chat || !low.length) return;
      let products = [];
      try { products = (await (await this.env.ASSETS.fetch(new URL("/products.json", url))).json()).products; } catch {}
      const lines = low.map(id => {
        const [pid, size] = id.split("|"), p = products.find(x => x.id === pid);
        const name = (p ? p.n : pid) + (size ? " (" + size + ")" : "");
        return stock[id] <= 0 ? "❌ " + name + " አልቋል" : "⚠️ " + name + "፦ " + stock[id] + " ብቻ ቀረ";
      });
      await this.tg("sendMessage", { chat_id: chat, text: lines.join("\n") });
    } catch {} // the status change is saved even if Telegram is unreachable
  }

  blocked(ip) { return (this.hits.get("bad:" + ip) || []).filter(t => Date.now() - t < 600000).length >= 10; }

  async extra(req, url, ip) {
    const reviews = url.pathname === "/api/reviews", owner = req.headers.has("x-key");
    let b = {};
    if (req.method !== "GET") {
      const t = await req.text();
      if (t.length > 2000) return json({ error: "too big" }, 413);
      try { b = JSON.parse(t) || {}; } catch { return json({ error: "bad json" }, 400); }
    }
    const pid = v => /^[\w|\- \u1200-\u137f]{1,80}$/.test(v || "") ? v : null;
    if (owner) {
      if (this.blocked(ip)) return json({ error: "too many" }, 429);
      if (!this.env.ADMIN_KEY || req.headers.get("x-key") !== this.env.ADMIN_KEY) { this.limited("bad:" + ip, 10); return json({ error: "wrong key" }, 401); }
      if (url.searchParams.has("fav")) return json((await this.db.get("favs")) || {});
      if (!reviews && req.method === "DELETE") {
        for (const k of (await this.db.list({ prefix: "h:" })).keys()) await this.db.delete(k);
        return json({ ok: true });
      }
      if (!reviews) return json([...(await this.db.list({ prefix: "h:", reverse: true, limit: 14 }))]);
      if (req.method === "GET") return json([...(await this.db.list({ prefix: "v:", reverse: true, limit: 200 })).values()]);
      const r = String(b.id).startsWith("v:") && await this.db.get(b.id);
      if (!r) return json({ error: "bad request" }, 400);
      if (req.method === "DELETE") await this.db.delete(r.id);
      else await this.db.put(r.id, { ...r, ok: true });
      return json({ ok: true });
    }
    if (reviews && req.method === "GET") {
      const p = pid(url.searchParams.get("p"));
      const all = [...(await this.db.list({ prefix: "v:", reverse: true, limit: 1000 })).values()];
      return json(all.filter(r => r.ok && r.p === p).slice(0, 20).map(r => ({ name: r.name, stars: r.stars, text: r.text })));
    }
    if (req.method !== "POST") return json({ error: "method" }, 405);
    if (reviews) {
      const r = { p: pid(b.p), name: String(b.name || "").trim().slice(0, 40), text: String(b.text || "").trim().slice(0, 400), stars: Math.min(5, Math.max(1, Math.floor(b.stars) || 5)), ok: false };
      if (!r.p || !r.name || !r.text) return json({ error: "missing" }, 400);
      if (this.limited("rev:" + ip, 5)) return json({ error: "too many" }, 429);
      r.id = "v:" + Date.now() + "-" + crypto.randomUUID().slice(0, 8);
      await this.db.put(r.id, r);
      try {
        const chat = this.env.TG_TOKEN && await this.db.get("chat");
        if (chat) await this.tg("sendMessage", { chat_id: chat, text: "💬 አዲስ አስተያየት (" + r.stars + "★)\n" + r.name + "፦ " + r.text + "\n\nለማጽደቅ orders.html ይክፈቱ።" });
      } catch {}
      return json({ ok: true });
    }
    if (this.limited("hit:" + ip, 200)) return json({ ok: true });
    const f = pid(b.f);
    if (f) {
      const favs = (await this.db.get("favs")) || {};
      if (favs[f] || Object.keys(favs).length < 1000) favs[f] = Math.max(0, (favs[f] || 0) + (b.d === -1 ? -1 : 1));
      await this.db.put("favs", favs);
      return json({ ok: true });
    }
    const day = "h:" + new Date(Date.now() + 10800000).toISOString().slice(0, 10);
    const h = (await this.db.get(day)) || { visitors: 0, p: {} };
    if (b.visit) h.visitors++;
    const p = pid(b.p);
    if (p && (h.p[p] || Object.keys(h.p).length < 1000)) h.p[p] = (h.p[p] || 0) + 1;
    await this.db.put(day, h);
    return json({ ok: true });
  }

  async fetch(req) {
    const ip = req.headers.get("cf-connecting-ip") || "?";
    const url = new URL(req.url);
    if (url.pathname === "/api/reviews" || url.pathname === "/api/hit") return this.extra(req, url, ip);
    const isStock = new URL(req.url).pathname === "/api/stock";
    if (isStock && req.method === "GET") return json((await this.db.get("stock")) || {});
    let body = {};
    if (req.method !== "GET") {
      const text = await req.text();
      if (text.length > 8000) return json({ error: "too big" }, 413);
      try { body = JSON.parse(text || "{}") || {}; } catch { return json({ error: "bad json" }, 400); }
    }

    const isTg = new URL(req.url).pathname === "/api/telegram";
    if (req.method === "POST" && new URL(req.url).pathname === "/api/status") {
      // Public: the random reference is known only to the phone that sent the order
      const out = {};
      for (const ref of (Array.isArray(body.refs) ? body.refs : []).slice(0, 10)) {
        const id = /^[a-z0-9]{16,40}$/.test(ref) && await this.db.get("r:" + ref);
        const o = id && await this.db.get(id);
        if (o) out[ref] = { status: o.status, total: o.total, at: o.at };
      }
      return json(out);
    }
    if (req.method === "POST" && !isStock && !isTg) {
      const s = (v, n) => String(v || "").trim().slice(0, n);
      const o = { name: s(body.name, 80), phone: s(body.phone, 20), address: s(body.address, 200), pay: s(body.pay, 60), text: s(body.text, 3000), total: Number(body.total) || 0 };
      o.items = (Array.isArray(body.items) ? body.items : []).slice(0, 50)
        .map(i => ({ id: String(i && i.id).slice(0, 80), q: Math.min(999, Math.max(1, Math.floor(i && i.q) || 1)) }));
      if (!o.name || !o.phone || !o.address || !o.text) return json({ error: "missing" }, 400);
      if (this.limited("post:" + ip, 30)) return json({ error: "too many" }, 429);
      // the price comes from products.json, not from the customer's phone
      const real = await this.price(o.items, req.url);
      if (real === null) o.text += "\n\n⚠️ ዋጋው አልተረጋገጠም፤ እራስዎ ያመሳክሩ።";
      else {
        if (real !== o.total) o.text += "\n\n⚠️ ትክክለኛው ጠቅላላ፦ " + real + " ብር (የተላከው፦ " + o.total + " ብር)";
        o.total = real;
      }
      // warn (don't reject: the customer's Telegram message is sent either way) when stock is short
      const stock = (await this.db.get("stock")) || {}, want = {};
      for (const i of o.items) want[i.id] = (want[i.id] || 0) + i.q;
      for (const [id, q] of Object.entries(want)) {
        if (stock[id] !== undefined && q > stock[id]) o.text += "\n\n⚠️ ክምችት አይበቃም፦ " + id + " (የታዘዘ፦ " + q + "፣ ያለ፦ " + Math.max(0, stock[id]) + ")";
      }
      const last = [...(await this.db.list({ prefix: "o:", reverse: true, limit: 20 })).values()];
      const ref = /^[a-z0-9]{16,40}$/.test(body.ref) ? body.ref : null;
      const same = last.find(p => p.text === o.text && Date.now() - p.at < 120000);
      if (same) { if (ref) await this.db.put("r:" + ref, same.id); return json({ ok: true }); }
      const at = Date.now(), id = "o:" + at + "-" + crypto.randomUUID().slice(0, 8);
      await this.db.put(id, { ...o, id, at, status: STATUSES[0] });
      if (ref) await this.db.put("r:" + ref, id);
      try {
        const chat = this.env.TG_TOKEN && await this.db.get("chat");
        if (chat) await this.tg("sendMessage", { chat_id: chat, text: "🔔 አዲስ ትዕዛዝ\n\n" + o.text });
      } catch {} // the order is saved even if Telegram is unreachable
      return json({ ok: true });
    }

    // Everything below is for the shop owner only
    const key = this.env.ADMIN_KEY;
    if (!key) return json({ error: "no key set" }, 503);
    if (this.blocked(ip)) return json({ error: "too many" }, 429);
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
        if (take) await this.warnLow(o.items || [], stock, req.url);
      }
      await this.db.put(o.id, o);
      return json({ ok: true });
    }
    return json({ error: "method" }, 405);
  }
}
