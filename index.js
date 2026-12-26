const http = require("http");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { WebSocketServer } = require("ws");

const PORT = Number(process.env.PORT || 3000);
const rooms = new Map();
const HTML = fs.readFileSync(path.join(__dirname, "public", "index.html"));
const GAME_HTML = fs.readFileSync(path.join(__dirname, "public", "game.html"));

function sendJson(res, status, data) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET,POST,OPTIONS",
    "access-control-allow-headers": "content-type"
  });
  res.end(JSON.stringify(data));
}
function makeCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return Array.from({ length: 6 }, () => chars[crypto.randomInt(chars.length)]).join("");
}
function safeName(value, fallback) {
  const name = String(value || "").trim().replace(/\s+/g, " ").slice(0, 20);
  return name || fallback;
}
function publicRoom(room) {
  return {
    code: room.code,
    players: room.players.map(p => ({ id: p.id, name: p.name, seat: p.seat })),
    maxPlayers: 4,
    status: room.started ? "started" : (room.players.length === 4 ? "ready" : "waiting"),
    started: !!room.started,
    hostId: room.hostId,
    createdAt: room.createdAt
  };
}
function broadcast(room) {
  const message = JSON.stringify({ type: "room-updated", room: publicRoom(room) });
  for (const client of room.clients) {
    if (client.readyState === 1) client.send(message);
  }
}
function readBody(req, callback) {
  let body = "";
  req.on("data", chunk => {
    body += chunk;
    if (body.length > 12000) req.destroy();
  });
  req.on("end", () => {
    try { callback(body ? JSON.parse(body) : {}); }
    catch { callback(null); }
  });
}
function roomByCode(code) {
  return rooms.get(String(code || "").trim().toUpperCase());
}

const server = http.createServer((req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET,POST,OPTIONS",
      "access-control-allow-headers": "content-type"
    });
    return res.end();
  }
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

  if (req.method === "GET" && url.pathname === "/game") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    return res.end(GAME_HTML);
  }
  if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    return res.end(HTML);
  }
  if (req.method === "GET" && url.pathname === "/health") {
    return sendJson(res, 200, { ok: true, service: "POK Online server", status: "running", version: "0.3.0" });
  }
  if (req.method === "POST" && url.pathname === "/api/rooms") {
    return readBody(req, input => {
      if (!input) return sendJson(res, 400, { error: "Données invalides." });
      let code = makeCode();
      while (rooms.has(code)) code = makeCode();
      const player = { id: crypto.randomUUID(), name: safeName(input.name, "Joueur 1"), seat: 1 };
      const room = {
        code, players: [player], clients: new Set(),
        hostId: player.id, started: false,
        createdAt: new Date().toISOString()
      };
      rooms.set(code, room);
      return sendJson(res, 201, { room: publicRoom(room), player });
    });
  }

  const joinMatch = url.pathname.match(/^\/api\/rooms\/([A-Z0-9]+)\/join$/i);
  if (req.method === "POST" && joinMatch) {
    return readBody(req, input => {
      if (!input) return sendJson(res, 400, { error: "Données invalides." });
      const room = roomByCode(joinMatch[1]);
      if (!room) return sendJson(res, 404, { error: "Ce code de partie est introuvable." });
      if (room.players.length >= 4) return sendJson(res, 409, { error: "Cette partie est déjà complète." });
      const player = {
        id: crypto.randomUUID(),
        name: safeName(input.name, `Joueur ${room.players.length + 1}`),
        seat: room.players.length + 1
      };
      room.players.push(player);
      broadcast(room);
      return sendJson(res, 200, { room: publicRoom(room), player });
    });
  }

  const startMatch = url.pathname.match(/^\/api\/rooms\/([A-Z0-9]+)\/start$/i);
  if (req.method === "POST" && startMatch) {
    return readBody(req, input => {
      if (!input) return sendJson(res, 400, { error: "Données invalides." });
      const room = roomByCode(startMatch[1]);
      if (!room) return sendJson(res, 404, { error: "Partie introuvable." });
      if (String(input.playerId || "") !== room.hostId)
        return sendJson(res, 403, { error: "Seul le créateur du salon peut lancer la partie." });
      if (room.players.length !== 4)
        return sendJson(res, 409, { error: "Il faut quatre joueurs pour lancer la partie." });
      room.started = true;
      broadcast(room);
      const message = JSON.stringify({ type: "game-started", room: publicRoom(room) });
      for (const client of room.clients) if (client.readyState === 1) client.send(message);
      return sendJson(res, 200, { room: publicRoom(room), started: true });
    });
  }

  const roomMatch = url.pathname.match(/^\/api\/rooms\/([A-Z0-9]+)$/i);
  if (req.method === "GET" && roomMatch) {
    const room = roomByCode(roomMatch[1]);
    return room
      ? sendJson(res, 200, { room: publicRoom(room) })
      : sendJson(res, 404, { error: "Ce code de partie est introuvable." });
  }

  return sendJson(res, 404, { error: "Page introuvable." });
});

const wss = new WebSocketServer({ server, path: "/ws" });
wss.on("connection", (socket, req) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const room = roomByCode(url.searchParams.get("code"));
  if (!room) {
    socket.send(JSON.stringify({ type: "error", message: "Partie introuvable." }));
    return socket.close();
  }
  room.clients.add(socket);
  socket.send(JSON.stringify({ type: "connected", room: publicRoom(room) }));
  socket.on("message", raw => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (msg.type === "ping") socket.send(JSON.stringify({ type: "pong" }));
  });
  socket.on("close", () => room.clients.delete(socket));
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`POK Online server listening on ${PORT}`);
});
