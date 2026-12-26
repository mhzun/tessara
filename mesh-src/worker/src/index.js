/**
 * mesh-relay — Cloudflare Worker 版：信令 + 中继兜底 + P2P 协助
 *
 *   GET  /                     -> {"service":"mesh-relay"}（设置了 APP_URL 时 302 过去）
 *   GET  /healthz              -> {"status":"ok"}
 *   ANY  /signal/{roomId}      -> 信令（WebSocket 升级，或 HTTP GET/POST 轮询信箱）
 *   ANY  /relay/{roomId}       -> 中继（WebSocket 升级，字节原样转发，最多两个端）
 *
 * roomId 是房间码的公开半段（2 × 4 位 base32）。秘密半段从不发给 Worker，只在端上参与 HKDF salt；
 * 音频与隧道负载都由两端端到端加密，这里只搬运密文。
 *
 * 部署：见同目录的 wrangler.toml（需要一个 Durable Object 绑定 ROOM_DO）。
 * 可选环境变量：
 *   STUN_SERVERS   逗号分隔的 STUN 地址（告诉端去哪里打洞；默认是三个国内可达的）
 *   APP_URL        访问根路径时跳转到的页面地址
 */

const MAX_PEERS = 2;
const RATE_LIMIT_PER_MIN = 60; // 每房间每分钟的 HTTP 请求数 -> 429
const SIGNAL_LIMIT_PER_MIN = 1200; // 每房间每分钟的信令消息数
const RELAY_LIMIT_PER_MIN = 30000; // 每房间每分钟的中继帧数（50 帧/秒的语音双向也够用）
const MAX_FRAME_BYTES = 1024 * 1024; // 单帧上限

// 与后端相同的字符集（去掉容易看错的 0/1/I/O）。
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const DEFAULT_STUN = ['stun:stun.hitv.com:3478', 'stun:stun.chat.bilibili.com:3478', 'stun:stun.cloudflare.com:3478'];

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'content-type',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
  'access-control-max-age': '86400',
};

function stunServers(env) {
  const raw = env && typeof env.STUN_SERVERS === 'string' ? env.STUN_SERVERS : '';
  const list = raw
    ? raw
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
    : DEFAULT_STUN;
  return list.map((urls) => ({ urls }));
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...CORS },
  });
}

/** 公开房间号：8 位 base32，分隔符可有可无。返回规范写法 XXXX-XXXX 或 null。 */
export function normalizeRoomId(raw) {
  if (!raw) return null;
  const c = String(raw).toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (c.length !== 8) return null;
  for (const ch of c) if (!ALPHABET.includes(ch)) return null;
  return `${c.slice(0, 4)}-${c.slice(4, 8)}`;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const p = url.pathname;

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (p === '/' || p === '') {
      if (env && env.APP_URL) return Response.redirect(env.APP_URL, 302);
      return json({ service: 'mesh-relay', runtime: 'cloudflare-workers', endpoints: ['/healthz', '/signal/{roomId}', '/relay/{roomId}'] });
    }
    if (p === '/healthz') return json({ status: 'ok', service: 'mesh-relay' });

    const m = p.match(/^\/(signal|relay)\/([A-Za-z0-9-]+)\/?$/);
    if (!m) return json({ error: 'not_found' }, 404);

    const kind = m[1];
    const room = normalizeRoomId(m[2]);
    if (!room) return json({ error: 'bad_room_id' }, 400);

    // 一个公开房间号对应一个 Durable Object 实例：同一个房间的两台设备一定落在同一个实例里。
    const id = env.ROOM_DO.idFromName(room);
    const stub = env.ROOM_DO.get(id);

    const inner = new URL(request.url);
    inner.pathname = `/${kind}`;
    inner.searchParams.set('room', room);
    return stub.fetch(new Request(inner.toString(), request));
  },
};

export class RoomDO {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.reqWindow = 0;
    this.reqCount = 0;
    this.signalWindow = 0;
    this.signalCount = 0;
    this.msgWindow = 0;
    this.msgCount = 0;
    this.httpPeers = new Map();
    this.mailbox = new Map();
    this.loaded = false;
  }

  // Durable Object 可能在两次事件之间休眠，所以轮询端和它们的信箱放在存储里，唤醒后第一次事件时读回来。
  async _load() {
    if (this.loaded) return;
    const stored = await this.state.storage.get('http');
    if (stored) {
      this.httpPeers = new Map(Object.entries(stored.peers || {}));
      this.mailbox = new Map(Object.entries(stored.mailbox || {}));
    }
    this.loaded = true;
  }

  async _save() {
    await this.state.storage.put('http', {
      peers: Object.fromEntries(this.httpPeers),
      mailbox: Object.fromEntries(this.mailbox),
    });
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (!this._allowRequest()) return json({ error: 'rate_limited', limitPerMin: RATE_LIMIT_PER_MIN }, 429);
    await this._load();

    const kind = url.pathname.startsWith('/relay') ? 'relay' : 'signal';
    const room = url.searchParams.get('room') || '';
    const upgrade = (request.headers.get('upgrade') || '').toLowerCase();

    if (upgrade === 'websocket') return await this._upgrade(request, url, kind, room);
    if (kind === 'signal') return this._signalHttp(request, url, room);
    return json({ error: 'not_found' }, 404);
  }

  // ── 限流 ────────────────────────────────────────────────────────────────
  _allowRequest() {
    const minute = Math.floor(Date.now() / 60000);
    if (minute !== this.reqWindow) {
      this.reqWindow = minute;
      this.reqCount = 0;
    }
    this.reqCount += 1;
    return this.reqCount <= RATE_LIMIT_PER_MIN;
  }

  _allowMessage(kind) {
    const minute = Math.floor(Date.now() / 60000);
    if (kind === 'relay') {
      if (minute !== this.msgWindow) {
        this.msgWindow = minute;
        this.msgCount = 0;
      }
      this.msgCount += 1;
      return this.msgCount <= RELAY_LIMIT_PER_MIN;
    }
    if (minute !== this.signalWindow) {
      this.signalWindow = minute;
      this.signalCount = 0;
    }
    this.signalCount += 1;
    return this.signalCount <= SIGNAL_LIMIT_PER_MIN;
  }

  // ── WebSocket ───────────────────────────────────────────────────────────
  async _upgrade(request, url, kind, room) {
    const peerId = url.searchParams.get('peer') || crypto.randomUUID();
    const sockets = this.state.getWebSockets();
    // 同一个端号重连（换了网络、网络抖动之后）：旧连接已经收不到东西，却还占着房间里的名额，
    // 不先清掉的话新连接会被当成「第三个端」拒绝（room_full），两端就再也连不上。
    for (const s of sockets) {
      const a = s.deserializeAttachment() || {};
      if (a.kind === kind && a.peerId === peerId) {
        try {
          s.close(4000, 'replaced');
        } catch (e) {
          /* ignore */
        }
      }
    }
    const mine = sockets.filter((s) => {
      const a = s.deserializeAttachment() || {};
      return a.kind === kind && a.peerId !== peerId;
    });
    if (mine.length >= MAX_PEERS) return json({ error: 'room_full', maxPeers: MAX_PEERS }, 409);

    // 角色只看同类型的已有端：先到者 host，后到者 guest；显式带了角色就照用（引擎固定 host、浏览器重连带上次的角色）。
    // 只判「有没有人」会把带 guest 角色重连进空房间的端和之后新加入的端都判成 guest，两端方向密钥对不上。
    const existing = mine.map((s) => (s.deserializeAttachment() || {}).role).concat([...this.httpPeers.values()].map((p) => p.role));
    const role = url.searchParams.get('role') || (existing.length === 0 ? 'host' : existing.includes('host') ? 'guest' : 'host');

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    server.serializeAttachment({ kind, peerId, role, joinedAt: Date.now(), lastSeen: Date.now() });
    this.state.acceptWebSocket(server);

    try {
      server.send(
        JSON.stringify({
          t: 'joined',
          room,
          peerId,
          role,
          peers: this._peers(kind),
          stun: stunServers(this.env),
          ts: Date.now(),
        }),
      );
    } catch (e) {
      /* socket already gone */
    }
    if (kind === 'signal') {
      await this._deliver({ t: 'peer-joined', peerId, role, peers: this._peers(kind) }, peerId, null);
    } else {
      this._broadcast(kind, { t: 'peer-joined', peerId, role, peers: this._peers(kind) }, server);
    }

    return new Response(null, { status: 101, webSocket: client });
  }

  _peers(kind) {
    const out = [];
    for (const s of this.state.getWebSockets()) {
      const a = s.deserializeAttachment() || {};
      if (a.kind === kind) {
        out.push({ peerId: a.peerId, role: a.role, joinedAt: a.joinedAt, lastSeen: a.lastSeen });
      }
    }

    // 轮询端收不到推送，但必须出现在名册里；超过一分钟没来轮询的视为离线。
    if (kind === 'signal') {
      const now = Date.now();
      for (const [peerId, peer] of this.httpPeers) {
        if (now - peer.lastSeen > 60000) {
          this.httpPeers.delete(peerId);
          continue;
        }
        out.push(peer);
      }
    }

    return out;
  }

  _broadcast(kind, obj, except) {
    const data = JSON.stringify(obj);
    for (const s of this.state.getWebSockets()) {
      const a = s.deserializeAttachment() || {};
      if (a.kind !== kind || s === except) continue;
      try {
        s.send(data);
      } catch (e) {
        /* ignore */
      }
    }
  }

  /**
   * 信令扇出：WebSocket 端立即收到；HTTP 端没有推送通道，消息留在它的信箱里等它下次轮询。
   * to 可以把投递范围收窄到一个端。
   */
  async _deliver(obj, exceptPeerId, to) {
    const data = JSON.stringify(obj);
    for (const s of this.state.getWebSockets()) {
      const a = s.deserializeAttachment() || {};
      if (a.kind !== 'signal' || a.peerId === exceptPeerId) continue;
      if (to && a.peerId !== to) continue;
      try {
        s.send(data);
      } catch (e) {
        /* ignore */
      }
    }

    for (const peerId of this.httpPeers.keys()) {
      if (peerId === exceptPeerId || (to && peerId !== to)) continue;
      const box = this.mailbox.get(peerId) || [];
      box.push({ m: obj, ts: Date.now() });
      while (box.length > 64) box.shift();
      this.mailbox.set(peerId, box);
    }

    if (this.httpPeers.size > 0) await this._save();
  }

  async webSocketMessage(ws, message) {
    const a = ws.deserializeAttachment() || {};
    a.lastSeen = Date.now();
    ws.serializeAttachment(a);
    await this._load();

    if (!this._allowMessage(a.kind)) {
      if (a.kind === 'signal') {
        try {
          ws.send(JSON.stringify({ t: 'error', code: 'rate_limited' }));
        } catch (e) {
          /* ignore */
        }
      }
      return;
    }

    // 中继：字节原样转发，从不看负载。
    if (a.kind === 'relay') {
      const size = typeof message === 'string' ? message.length : message.byteLength || 0;
      if (size > MAX_FRAME_BYTES) {
        try {
          ws.close(1009, 'frame_too_big');
        } catch (e) {
          /* ignore */
        }
        return;
      }
      for (const s of this.state.getWebSockets()) {
        const b = s.deserializeAttachment() || {};
        if (b.kind === 'relay' && s !== ws) {
          try {
            s.send(message);
          } catch (e) {
            /* ignore */
          }
        }
      }
      return;
    }

    // 信令：只有 JSON 控制消息，转发给另一个端。
    let data;
    try {
      data = JSON.parse(typeof message === 'string' ? message : new TextDecoder().decode(message));
    } catch (e) {
      return;
    }
    if (!data || typeof data.t !== 'string') return;

    if (data.t === 'ping') {
      try {
        ws.send(JSON.stringify({ t: 'pong', ts: Date.now(), peers: this._peers('signal') }));
      } catch (e) {
        /* ignore */
      }
      return;
    }
    if (data.t === 'leave') {
      try {
        ws.close(1000, 'leave');
      } catch (e) {
        /* ignore */
      }
      return;
    }
    await this._deliver({ ...data, from: a.peerId }, a.peerId, typeof data.to === 'string' ? data.to : null);
  }

  async webSocketClose(ws, code, reason, wasClean) {
    const a = ws.deserializeAttachment() || {};
    if (a.kind) await this._announceLeft(a, ws);
    try {
      ws.close(code, reason);
    } catch (e) {
      /* ignore */
    }
  }

  async webSocketError(ws, error) {
    const a = ws.deserializeAttachment() || {};
    if (a.kind) await this._announceLeft(a, ws);
    try {
      ws.close(1011, 'error');
    } catch (e) {
      /* ignore */
    }
  }

  async _announceLeft(a, gone) {
    // 被同一个端号的新连接顶替掉的旧连接：端还在，不算离开，别让对端收到假的「对端已离开」。
    const replaced = this.state.getWebSockets().some((s) => {
      const b = s.deserializeAttachment() || {};
      return s !== gone && b.kind === a.kind && b.peerId === a.peerId;
    });
    if (replaced) return;
    const message = { t: 'peer-left', peerId: a.peerId, peers: this._peers(a.kind) };
    if (a.kind === 'signal') await this._deliver(message, a.peerId, null);
    else this._broadcast(a.kind, message, null);
  }

  // ── HTTP 信令（WebSocket 被挡时的轮询兜底）─────────────────────────────────
  async _signalHttp(request, url, room) {
    const stun = stunServers(this.env);

    if (request.method === 'GET') {
      const peerId = url.searchParams.get('peer') || '';
      const me = this.httpPeers.get(peerId);
      if (me) {
        me.lastSeen = Date.now();
        await this._save();
      }

      const messages = this.mailbox.get(peerId) || [];
      if (peerId) this.mailbox.delete(peerId);
      const peers = this._peers('signal');
      if (peerId && messages.length > 0) await this._save();
      return json({
        room,
        peers,
        count: peers.length,
        stun,
        messages: messages.map((entry) => entry.m),
        ts: Date.now(),
      });
    }
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

    let body;
    try {
      body = await request.json();
    } catch (e) {
      return json({ error: 'bad_json' }, 400);
    }
    const t = body && body.t;

    if (t === 'join') {
      const peerId = String(body.peerId || crypto.randomUUID());
      const existing = this._peers('signal').map((p) => p.role);
      const role = String(body.role || (existing.length === 0 ? 'host' : existing.includes('host') ? 'guest' : 'host'));
      this.httpPeers.set(peerId, { peerId, role, lastSeen: Date.now() });
      await this._save();
      await this._deliver({ t: 'peer-joined', peerId, role, peers: this._peers('signal') }, peerId, null);
      return json({ ok: true, room, peerId, role, peers: this._peers('signal'), stun });
    }
    if (t === 'leave') {
      const peerId = String(body.peerId || '');
      this.httpPeers.delete(peerId);
      this.mailbox.delete(peerId);
      await this._save();
      await this._deliver({ t: 'peer-left', peerId, peers: this._peers('signal') }, peerId, null);
      return json({ ok: true });
    }
    if (t === 'send') {
      const peerId = String(body.peerId || '');
      const me = this.httpPeers.get(peerId);
      if (me) {
        me.lastSeen = Date.now();
        await this._save();
      }
      await this._deliver({ ...(body.payload || {}), from: peerId }, peerId, typeof body.to === 'string' ? body.to : null);
      return json({ ok: true });
    }
    return json({ error: 'unknown_type' }, 400);
  }
}
