'use strict';

const http = require('http');
const crypto = require('crypto');
const WebSocket = require('ws');

const PORT = process.env.PORT || 10000;
const PROTOCOL = 1;
const MAX_PLAYERS = 8;

const rooms = new Map();
const clients = new Map();

const server = http.createServer((req, res) => {
  if (req.url === '/' || req.url === '/health') {
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8'
    });

    return res.end(JSON.stringify({
      ok: true,
      game: 'Fish Fish Fruits',
      protocol: PROTOCOL,
      players: clients.size,
      rooms: rooms.size
    }));
  }

  res.writeHead(404);
  res.end('Not found');
});

const wss = new WebSocket.Server({
  server,
  maxPayload: 16000
});

function clean(value, max = 200) {
  return String(value ?? '')
    .replace(/[<>\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, max);
}

function send(ws, type, data = {}) {
  if (ws.readyState !== WebSocket.OPEN) return;

  ws.send(JSON.stringify({
    type,
    v: PROTOCOL,
    data
  }));
}

function broadcast(room, type, data = {}, except = null) {
  for (const id of room.players) {
    const player = clients.get(id);

    if (player && player !== except) {
      send(player, type, data);
    }
  }
}

function getRoom(ws) {
  return ws.room ? rooms.get(ws.room) : null;
}

function roomInfo(room) {
  return {
    name: room.name,
    host: room.host,
    max: room.max,
    players: [...room.players].map(id => {
      const p = clients.get(id);

      return p ? {
        id,
        nick: p.nick,
        state: p.state || null
      } : null;
    }).filter(Boolean)
  };
}

function error(ws, message) {
  send(ws, 'ERROR', { message });
}

function leaveRoom(ws) {
  const room = getRoom(ws);

  if (!room) return;

  room.players.delete(ws.id);
  ws.room = null;
  ws.state = null;

  broadcast(room, 'PLAYER_LEFT', {
    id: ws.id
  });

  if (room.host === ws.id && room.players.size > 0) {
    room.host = room.players.values().next().value;

    broadcast(room, 'HOST_CHANGED', {
      host: room.host
    });
  }

  if (room.players.size === 0) {
    if (room.egg?.timer) clearTimeout(room.egg.timer);
    if (room.egg?.interval) clearInterval(room.egg.interval);

    rooms.delete(room.name);
  } else {
    broadcast(room, 'ROOM_UPDATED', {
      room: roomInfo(room)
    });
  }

  send(ws, 'ROOM_LEFT', {});
}

function createRoom(ws, data) {
  const name = clean(data.name, 20);
  const pass = String(data.pass || '').slice(0, 32);

  if (name.length < 3 || pass.length < 4) {
    return error(ws, 'Nome ou senha inválidos.');
  }

  if (rooms.has(name)) {
    return error(ws, 'Já existe uma sala com esse nome.');
  }

  leaveRoom(ws);

  const room = {
    name,
    pass,
    host: ws.id,
    max: MAX_PLAYERS,
    players: new Set([ws.id]),
    egg: null,
    world: null
  };

  rooms.set(name, room);
  ws.room = name;

  send(ws, 'ROOM_CREATED', {
    you: ws.id,
    room: roomInfo(room),
    world: room.world
  });
}

function joinRoom(ws, data) {
  const name = clean(data.name, 20);
  const pass = String(data.pass || '').slice(0, 32);
  const room = rooms.get(name);

  if (!room || room.pass !== pass) {
    return error(ws, 'Sala não encontrada ou senha incorreta.');
  }

  if (room.players.size >= room.max) {
    return error(ws, 'Sala cheia.');
  }

  leaveRoom(ws);

  room.players.add(ws.id);
  ws.room = name;

  send(ws, 'ROOM_JOINED', {
    you: ws.id,
    room: roomInfo(room),
    world: room.world
  });

  broadcast(room, 'PLAYER_JOINED', {
    id: ws.id,
    nick: ws.nick
  }, ws);
}

/* ---------------- EASTER EGG ---------------- */

function startEgg(ws, data) {
  const room = getRoom(ws);

  if (!room) {
    return error(ws, 'Entre em uma sala online primeiro.');
  }

  if (clean(data.phrase, 60).normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase() !== 'joao lucas') {
    return error(ws, 'Frase secreta incorreta.');
  }

  if (room.egg && !room.egg.finished) {
    return error(ws, 'O evento já está acontecendo.');
  }

  const cx = 1500 + Math.floor(Math.random() * 500);
  const cz = 600 + Math.floor(Math.random() * 500);

  const ids = [...room.players];

  const spawns = ids.map((id, i) => ({
    id,
    x: cx + Math.cos(i * 2 * Math.PI / ids.length) * 18,
    z: cz - 45 + Math.sin(i * 2 * Math.PI / ids.length) * 18
  }));

  const egg = {
    id: crypto.randomUUID(),
    phase: 1,
    hp: 4000,
    max: 4000,
    finished: false,
    timer: null,
    interval: null
  };

  room.egg = egg;

  broadcast(room, 'EGG_START', {
    id: egg.id,
    cx,
    cz,
    loadMs: 5000,
    spawns
  });

  // A cinemática começa depois do carregamento da ilha.
  egg.timer = setTimeout(() => {
    if (room.egg !== egg || egg.finished) return;

    broadcast(room, 'BOSS_CINE', {
      id: egg.id,
      max: egg.max,
      ms: 15000
    });

    setTimeout(() => {
      if (room.egg !== egg || egg.finished) return;

      broadcast(room, 'BOSS_FIGHT', {
        hp: egg.hp,
        max: egg.max
      });

      startBossAttacks(room, egg);
    }, 15000);

  }, 5500);
}

function startBossAttacks(room, egg) {
  egg.interval = setInterval(() => {
    if (room.egg !== egg || egg.finished) {
      clearInterval(egg.interval);
      return;
    }

    const players = [...room.players];
    if (!players.length) return;

    broadcast(room, 'BOSS_ATTACK', {
      kind: egg.phase === 1 ? 'coco' : 'cogumelo',
      x: 1500 + Math.random() * 30,
      z: 600 + Math.random() * 30,
      rad: 5,
      warn: 1200,
      dmg: egg.phase === 1 ? 20 : 35
    });

  }, 3500);
}

function hitBoss(ws, data) {
  const room = getRoom(ws);
  const egg = room?.egg;

  if (!egg || egg.finished) return;

  const damage = Math.max(
    1,
    Math.min(1000, Math.floor(Number(data.dmg) || 0))
  );

  egg.hp = Math.max(0, egg.hp - damage);

  broadcast(room, 'BOSS_HP', {
    hp: egg.hp,
    max: egg.max,
    phase: egg.phase
  });

  if (egg.hp > 0) return;

  if (egg.phase === 1) {
    egg.phase = 2;
    egg.max = 6000;
    egg.hp = egg.max;

    broadcast(room, 'BOSS_TRANSFORM', {
      ms: 4000
    });

    setTimeout(() => {
      if (room.egg !== egg || egg.finished) return;

      broadcast(room, 'BOSS_PHASE', {
        hp: egg.hp,
        max: egg.max
      });
    }, 4000);

    return;
  }

  finishEgg(room, egg);
}

function finishEgg(room, egg) {
  if (egg.finished) return;

  egg.finished = true;

  clearTimeout(egg.timer);
  clearInterval(egg.interval);

  broadcast(room, 'BOSS_DEFEATED', {
    win: Math.random() < 0.8,
    to: [...room.players],
    rid: egg.id
  });
}

/* ---------------- MENSAGENS ---------------- */

function handle(ws, message) {
  if (message.v !== PROTOCOL) {
    return error(ws, 'Versão de protocolo incompatível.');
  }

  const data = message.data || {};

  switch (message.type) {
    case 'HELLO': {
      ws.nick = clean(data.nick, 16) || 'Pirata';

      send(ws, 'WELCOME', {
        id: ws.id,
        token: ws.token,
        resumed: false
      });

      break;
    }

    case 'PING':
      send(ws, 'PONG', { t: data.t });
      break;

    case 'CREATE_ROOM':
      createRoom(ws, data);
      break;

    case 'JOIN_ROOM':
      joinRoom(ws, data);
      break;

    case 'LEAVE_ROOM':
      leaveRoom(ws);
      break;

    case 'CHAT_MESSAGE': {
      const room = getRoom(ws);
      if (!room) return error(ws, 'Entre em uma sala primeiro.');

      const text = clean(data.text, 200);
      if (!text) break;

      broadcast(room, 'CHAT_MESSAGE', {
        nick: ws.nick,
        text
      });

      break;
    }

    case 'PLAYER_STATE': {
      const room = getRoom(ws);
      if (!room) break;

      const s = data.s;

      if (!s || ![s.x, s.y, s.z, s.f].every(Number.isFinite)) {
        break;
      }

      ws.state = s;

      broadcast(room, 'PLAYER_STATE', {
        id: ws.id,
        s
      }, ws);

      break;
    }

    case 'BOAT_STATE': {
      const room = getRoom(ws);
      if (!room) break;

      broadcast(room, 'BOAT_STATE', {
        owner: ws.id,
        x: Number(data.x) || 0,
        z: Number(data.z) || 0,
        r: Number(data.r) || 0,
        on: !!data.on
      }, ws);

      break;
    }

    case 'EASTER_EGG':
      startEgg(ws, data);
      break;

    case 'HIT_BOSS':
      hitBoss(ws, data);
      break;

    case 'HIT_ZOMBIE':
      break;

    case 'ENEMY_POS': {
      const room = getRoom(ws);
      if (!room) break;

      broadcast(room, 'ENEMY_POS', {
        l: Array.isArray(data.l) ? data.l.slice(0, 100) : []
      }, ws);

      break;
    }

    case 'ENEMY_ATK': {
      const room = getRoom(ws);
      if (!room) break;

      broadcast(room, 'ENEMY_ATK', {
        id: data.id
      }, ws);

      break;
    }

    case 'HIT': {
      const room = getRoom(ws);
      if (!room) break;

      broadcast(room, 'HIT', {
        id: data.id,
        dmg: Math.max(0, Number(data.dmg) || 0)
      }, ws);

      break;
    }

    default:
      break;
  }
}

/* ---------------- CONEXÕES ---------------- */

wss.on('connection', ws => {
  ws.id = crypto.randomUUID();
  ws.token = crypto.randomUUID();
  ws.nick = 'Pirata';
  ws.room = null;
  ws.state = null;

  clients.set(ws.id, ws);

  ws.on('message', raw => {
    let message;

    try {
      message = JSON.parse(raw.toString());
    } catch {
      return error(ws, 'Mensagem inválida.');
    }

    if (!message || typeof message.type !== 'string') return;

    try {
      handle(ws, message);
    } catch (err) {
      console.error('Erro:', err);
      error(ws, 'Erro interno do servidor.');
    }
  });

  ws.on('close', () => {
    leaveRoom(ws);
    clients.delete(ws.id);
  });

  ws.on('error', err => {
    console.error('WebSocket:', err.message);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Fish Fish Fruits online na porta ${PORT}`);
});
