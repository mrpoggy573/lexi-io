// Lexi.Io game server: serves the page and runs every room (server) of the game.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;

// ---------- config ----------
const ROOM_NAMES = ['Meadow', 'Garden', 'Orchard', 'Valley'];
const MAX_PLAYERS = 10;   // real players per room
const TARGET_BEES = 8;    // bots fill up to this many bees, leaving open slots
const TICK = 50;          // ms per tick (20 per second)
const WORLD = 2800;
const FLOWER_COUNT = 110;
const WASP_COUNT = 6;
const ROUND_TIME = 180;
const BREAK_TIME = 10;
const CLAIM_TIME = 1.1;
const BEE_SPEED = 210;
const DASH_SPEED = 560;
const DASH_TIME = 0.25;
const DASH_COOLDOWN = 2.5;
const STUN_TIME = 1.6;
const FLOWER_R = 26;

const COLORS = ['#ff5d73', '#4dabf7', '#b197fc', '#ff922b', '#20c997', '#f06595', '#fcc419', '#74c0fc', '#e64980', '#94d82d'];
const BOT_NAMES = ['Buzz', 'Honey', 'Pip', 'Clover', 'Dot', 'Maple', 'Sunny', 'Fizz', 'Nectar', 'Poppy', 'Bumble', 'Daisy', 'Juno', 'Milo'];

const CHAT_MAX = 80;
// words hidden in chat (add more if needed)
const BLOCKED = ['fuck', 'shit', 'bitch', 'cunt', 'dick', 'pussy', 'nigger', 'nigga', 'faggot', 'retard', 'whore', 'slut'];
const BLOCKED_RE = new RegExp(BLOCKED.join('|'), 'gi');
const cleanText = t => t.replace(BLOCKED_RE, w => '*'.repeat(w.length));

const rand = (a, b) => a + Math.random() * (b - a);
const dist2 = (a, b) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

let nextId = 1;

class Room {
  constructor(name) {
    this.name = name;
    this.bees = [];
    this.flowers = [];
    this.wasps = [];
    this.clients = new Set();
    this.phase = 'play';
    this.timeLeft = ROUND_TIME;
    this.results = null;
    this.makeMap();
    this.fillBots();
  }

  get humans() { return this.bees.filter(b => !b.bot); }

  makeMap() {
    this.flowers = [];
    for (let i = 0; i < FLOWER_COUNT; i++) {
      for (let t = 0; t < 30; t++) {
        const f = { x: Math.round(rand(80, WORLD - 80)), y: Math.round(rand(80, WORLD - 80)) };
        if (!this.flowers.some(o => dist2(o, f) < 110 * 110)) {
          f.petals = 5 + (Math.random() * 3 | 0);
          f.spin = +rand(0, 6.28).toFixed(2);
          f.owner = null; f.claim = 0; f.claimer = null; f.honeyTimer = rand(0, 1);
          this.flowers.push(f);
          break;
        }
      }
    }
    this.wasps = [];
    for (let i = 0; i < WASP_COUNT; i++) {
      this.wasps.push({ x: rand(0, WORLD), y: rand(0, WORLD), a: rand(0, 6.28), turn: 0, chase: null, chaseT: 0 });
    }
  }

  freeColor(prefer) {
    const used = new Set(this.bees.map(b => b.color));
    if (prefer && COLORS.includes(prefer)) return prefer;
    return COLORS.find(c => !used.has(c)) || COLORS[Math.random() * COLORS.length | 0];
  }

  makeBee(name, color, bot) {
    return {
      id: nextId++, name, color, bot,
      x: rand(200, WORLD - 200), y: rand(200, WORLD - 200),
      vx: 0, vy: 0, angle: 0,
      honey: 0, dashT: 0, dashCd: 0, stun: 0, owned: 0,
      input: { a: 0, m: 0 }, target: null, thinkT: 0, flee: null,
      skill: rand(0.6, 1),
    };
  }

  fillBots() {
    // keep bees at TARGET_BEES using bots, but never let bots use a player's slot
    let bots = this.bees.filter(b => b.bot);
    const want = Math.max(0, TARGET_BEES - this.humans.length);
    while (bots.length > want) {
      const b = bots.pop();
      this.removeBee(b);
    }
    while (bots.length < want) {
      const usedNames = new Set(this.bees.map(b => b.name));
      const name = BOT_NAMES.find(n => !usedNames.has(n)) || 'Bee';
      const b = this.makeBee(name, this.freeColor(), true);
      this.bees.push(b);
      bots.push(b);
    }
  }

  removeBee(b) {
    this.bees = this.bees.filter(x => x !== b);
    for (const f of this.flowers) {
      if (f.owner === b) f.owner = null;
      if (f.claimer === b) { f.claimer = null; f.claim = 0; }
    }
    for (const w of this.wasps) if (w.chase === b) w.chase = null;
  }

  addPlayer(ws, name, color) {
    const b = this.makeBee(name, this.freeColor(color), false);
    this.bees.push(b);
    ws.bee = b;
    ws.room = this;
    this.clients.add(ws);
    this.fillBots();
    send(ws, {
      t: 'welcome', id: b.id, room: this.name, world: WORLD, claimTime: CLAIM_TIME, dashCd: DASH_COOLDOWN,
      flowers: this.flowers.map(f => [f.x, f.y, f.petals, f.spin]),
    });
    this.broadcast({ t: 'chat', sys: 1, text: b.name + ' joined' });
  }

  removePlayer(ws) {
    this.clients.delete(ws);
    if (ws.bee) {
      this.removeBee(ws.bee);
      this.broadcast({ t: 'chat', sys: 1, text: ws.bee.name + ' left' });
    }
    ws.bee = null; ws.room = null;
    this.fillBots();
  }

  broadcast(obj) {
    const s = JSON.stringify(obj);
    for (const ws of this.clients) send(ws, s);
  }

  chat(ws, raw) {
    const now = Date.now();
    if (now - (ws.lastChat || 0) < 1000) return; // one message per second
    let text = String(raw || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, CHAT_MAX);
    if (!text) return;
    ws.lastChat = now;
    text = cleanText(text);
    this.broadcast({ t: 'chat', id: ws.bee.id, n: ws.bee.name, c: ws.bee.color, text });
  }

  event(b, text, color) {
    if (b.bot) return;
    for (const ws of this.clients) if (ws.bee === b) send(ws, { t: 'e', x: Math.round(b.x), y: Math.round(b.y), text, color });
  }

  dash(b) {
    if (b.dashCd <= 0 && b.stun <= 0) { b.dashT = DASH_TIME; b.dashCd = DASH_COOLDOWN; }
  }

  newRound() {
    this.phase = 'play';
    this.timeLeft = ROUND_TIME;
    this.results = null;
    for (const f of this.flowers) { f.owner = null; f.claim = 0; f.claimer = null; }
    for (const b of this.bees) {
      b.honey = 0; b.stun = 0; b.dashT = 0; b.dashCd = 0;
      b.x = rand(200, WORLD - 200); b.y = rand(200, WORLD - 200);
    }
  }

  botThink(b) {
    let danger = null, dd = 260 * 260;
    for (const w of this.wasps) { const d = dist2(w, b); if (d < dd) { dd = d; danger = w; } }
    if (danger && Math.random() < b.skill) {
      b.flee = danger;
      if (dd < 140 * 140 && Math.random() < 0.5) this.dash(b);
      return;
    }
    b.flee = null;
    let best = null, bestScore = -Infinity;
    const leader = this.bees.reduce((a, c) => (c.honey > a.honey ? c : a), this.bees[0]);
    for (const f of this.flowers) {
      if (f.owner === b) continue;
      let s = -Math.sqrt(dist2(f, b));
      if (f.owner === null) s += 150;
      if (f.owner === leader && leader !== b) s += 80;
      for (const w of this.wasps) if (dist2(w, f) < 150 * 150) s -= 300 * b.skill;
      s += rand(-60, 60);
      if (s > bestScore) { bestScore = s; best = f; }
    }
    b.target = best;
  }

  sting(b, w) {
    b.stun = STUN_TIME;
    const ang = Math.atan2(b.y - w.y, b.x - w.x);
    b.vx = Math.cos(ang) * 300; b.vy = Math.sin(ang) * 300;
    w.chase = null; w.chaseT = 1.5; w.a += Math.PI;
    const mine = this.flowers.filter(f => f.owner === b).sort(() => Math.random() - 0.5).slice(0, 3);
    mine.forEach(f => { f.owner = null; });
    this.event(b, mine.length ? 'Stung! -' + mine.length + ' flowers' : 'Stung!', '#ff8787');
  }

  update(dt) {
    if (this.phase === 'break') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) this.newRound();
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) {
      this.phase = 'break';
      this.timeLeft = BREAK_TIME;
      this.results = this.bees.slice().sort((a, b) => b.honey - a.honey)
        .map(b => ({ id: b.id, n: b.name, c: b.color, h: Math.floor(b.honey), bot: b.bot }));
      return;
    }

    for (const b of this.bees) {
      if (b.stun > 0) continue;
      if (!b.bot) {
        const sp = b.dashT > 0 ? DASH_SPEED : BEE_SPEED * b.input.m;
        b.vx = Math.cos(b.input.a) * sp; b.vy = Math.sin(b.input.a) * sp;
        continue;
      }
      b.thinkT -= dt;
      if (b.thinkT <= 0 || (b.target && b.target.owner === b)) { this.botThink(b); b.thinkT = rand(0.5, 1.2); }
      let tx, ty;
      const sp = b.dashT > 0 ? DASH_SPEED : BEE_SPEED * (0.85 + 0.15 * b.skill);
      if (b.flee) { tx = b.x - (b.flee.x - b.x); ty = b.y - (b.flee.y - b.y); }
      else if (b.target) { tx = b.target.x; ty = b.target.y; }
      else continue;
      const dx = tx - b.x, dy = ty - b.y, len = Math.hypot(dx, dy);
      if (len > 6) {
        const s = b.flee ? sp : sp * clamp(len / 60, 0.1, 1);
        b.vx += (dx / len * s - b.vx) * Math.min(1, dt * 5);
        b.vy += (dy / len * s - b.vy) * Math.min(1, dt * 5);
      } else { b.vx *= 0.8; b.vy *= 0.8; }
    }

    for (const b of this.bees) {
      if (b.dashT > 0) b.dashT -= dt;
      if (b.dashCd > 0) b.dashCd -= dt;
      if (b.stun > 0) { b.stun -= dt; b.vx *= 0.9; b.vy *= 0.9; }
      b.x = clamp(b.x + b.vx * dt, 20, WORLD - 20);
      b.y = clamp(b.y + b.vy * dt, 20, WORLD - 20);
      if (Math.hypot(b.vx, b.vy) > 10) b.angle = Math.atan2(b.vy, b.vx);
    }

    for (const f of this.flowers) {
      const here = this.bees.filter(b => b.stun <= 0 && dist2(b, f) < (FLOWER_R + 14) ** 2);
      const claimers = here.filter(b => b !== f.owner);
      if (claimers.length === 1 && !(f.owner && here.includes(f.owner))) {
        const c = claimers[0];
        if (f.claimer !== c) { f.claimer = c; f.claim = 0; }
        f.claim += dt;
        if (f.claim >= CLAIM_TIME) {
          f.owner = c; f.claim = 0; f.claimer = null;
          this.event(c, 'Claimed', '#ffffff');
        }
      } else if (claimers.length === 0) {
        f.claim = Math.max(0, f.claim - dt * 2);
        if (f.claim === 0) f.claimer = null;
      }
      if (f.owner) {
        f.honeyTimer -= dt;
        if (f.honeyTimer <= 0) { f.honeyTimer += 1; f.owner.honey += 1; }
      }
    }
    for (const b of this.bees) b.owned = 0;
    for (const f of this.flowers) if (f.owner) f.owner.owned++;

    for (const w of this.wasps) {
      w.chaseT -= dt;
      if (w.chaseT <= 0) {
        w.chase = null;
        let nd = 300 * 300;
        for (const b of this.bees) { const d = dist2(b, w); if (d < nd && b.stun <= 0) { nd = d; w.chase = b; } }
        w.chaseT = rand(1, 2.5);
      }
      if (w.chase) {
        const ta = Math.atan2(w.chase.y - w.y, w.chase.x - w.x);
        let da = ta - w.a; while (da > Math.PI) da -= 6.283; while (da < -Math.PI) da += 6.283;
        w.a += clamp(da, -2.2 * dt, 2.2 * dt);
      } else {
        w.turn += rand(-3, 3) * dt; w.turn = clamp(w.turn, -1.2, 1.2); w.a += w.turn * dt;
      }
      const sp = w.chase ? 175 : 90;
      w.x += Math.cos(w.a) * sp * dt; w.y += Math.sin(w.a) * sp * dt;
      if (w.x < 30 || w.x > WORLD - 30) { w.a = Math.PI - w.a; w.x = clamp(w.x, 30, WORLD - 30); }
      if (w.y < 30 || w.y > WORLD - 30) { w.a = -w.a; w.y = clamp(w.y, 30, WORLD - 30); }
      for (const b of this.bees) {
        if (b.stun > 0 || b.dashT > 0) continue;
        if (dist2(b, w) < 30 * 30) this.sting(b, w);
      }
    }

    for (const a of this.bees) {
      if (a.dashT <= 0) continue;
      for (const b of this.bees) {
        if (a === b || b.stun > 0 || b.dashT > 0) continue;
        if (dist2(a, b) < 28 * 28) {
          b.stun = 0.9; b.vx = a.vx * 0.6; b.vy = a.vy * 0.6;
          this.event(a, 'Bonk', '#ffe066');
          this.event(b, 'Bonked', '#ff8787');
        }
      }
    }
  }

  snapshot() {
    return JSON.stringify({
      t: 's',
      ph: this.phase,
      tl: Math.ceil(this.timeLeft * 10) / 10,
      b: this.bees.map(b => [
        b.id, b.name, b.color, Math.round(b.x), Math.round(b.y), Math.round(b.angle * 100) / 100,
        b.stun > 0 ? 1 : 0, b.dashT > 0 ? 1 : 0, Math.floor(b.honey), b.owned, b.bot ? 1 : 0,
        Math.max(0, Math.round(b.dashCd * 10) / 10),
      ]),
      w: this.wasps.map(w => [Math.round(w.x), Math.round(w.y), Math.round(w.a * 100) / 100]),
      f: this.flowers.map(f => (f.owner ? f.owner.id : 0)),
      c: this.flowers.map((f, i) => (f.claimer && f.claim > 0 ? [i, f.claimer.id, Math.round(f.claim / CLAIM_TIME * 100)] : null)).filter(Boolean),
      r: this.results,
    });
  }

  info() {
    return { name: this.name, players: this.humans.length, max: MAX_PLAYERS, bots: this.bees.length - this.humans.length };
  }
}

const rooms = ROOM_NAMES.map(n => new Room(n));

function send(ws, obj) {
  if (ws.readyState === 1) ws.send(typeof obj === 'string' ? obj : JSON.stringify(obj));
}

// ---------- web server ----------
const PAGE = path.join(__dirname, 'index.html');

const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/api/servers') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(rooms.map(r => r.info())));
    return;
  }
  if (url === '/health') { res.writeHead(200); res.end('ok'); return; }
  if (url !== '/' && url !== '/index.html') { res.writeHead(404); res.end('Not found'); return; }
  fs.readFile(PAGE, (err, data) => {
    if (err) { res.writeHead(500); res.end('Missing page'); return; }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(data);
  });
});

// ---------- sockets ----------
const wss = new WebSocketServer({ server, maxPayload: 2048 });

wss.on('connection', ws => {
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  ws.on('message', raw => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m !== 'object') return;

    if (m.t === 'join') {
      if (ws.room) ws.room.removePlayer(ws);
      const room = rooms.find(r => r.name === m.room);
      if (!room) return send(ws, { t: 'err', msg: 'That server does not exist.' });
      if (room.humans.length >= MAX_PLAYERS) return send(ws, { t: 'err', msg: 'That server is full.' });
      const name = String(m.name || '').replace(/[^\w .\-!?]/g, '').trim().slice(0, 12) || 'Bee';
      room.addPlayer(ws, name, typeof m.color === 'string' ? m.color : null);
    } else if (m.t === 'in' && ws.bee) {
      const a = Number(m.a), mag = Number(m.m);
      if (Number.isFinite(a)) ws.bee.input.a = a;
      if (Number.isFinite(mag)) ws.bee.input.m = clamp(mag, 0, 1);
      if (m.d && ws.room.phase === 'play') ws.room.dash(ws.bee);
    } else if (m.t === 'chat' && ws.bee) {
      ws.room.chat(ws, m.text);
    } else if (m.t === 'leave' && ws.room) {
      ws.room.removePlayer(ws);
    }
  });
  ws.on('close', () => { if (ws.room) ws.room.removePlayer(ws); });
});

// drop dead connections
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) { ws.terminate(); continue; }
    ws.alive = false;
    ws.ping();
  }
}, 15000);

// game loop
let last = Date.now();
setInterval(() => {
  const now = Date.now();
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  for (const r of rooms) {
    r.update(dt);
    if (r.clients.size) {
      const snap = r.snapshot();
      for (const ws of r.clients) send(ws, snap);
    }
  }
}, TICK);

server.listen(PORT, () => console.log('Lexi.Io running on port ' + PORT));
