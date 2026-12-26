const http = require("http");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { WebSocketServer } = require("ws");

const PORT = Number(process.env.PORT || 3000);
const rooms = new Map();
const HTML = fs.readFileSync(path.join(__dirname, "public", "index.html"));
const GAME_HTML = fs.readFileSync(path.join(__dirname, "public", "game.html"));
const SUITS = ["♠","♥","♦","♣"];
const RANKS = ["A","2","3","4","5","6","7","8","9","10","J","Q","K"];
function makeDeck(){ const d=[]; for(const suit of SUITS) for(const rank of RANKS) d.push({rank,suit,id:rank+suit}); return d; }
function shuffle(a){ for(let i=a.length-1;i>0;i--){const j=crypto.randomInt(i+1);[a[i],a[j]]=[a[j],a[i]];} return a; }
function initGame(room){
  const deck=shuffle(makeDeck());
  room.game={round:1,turn:0,dealSize:5,deck,discard:[],hands:[[],[],[],[]],moves:[],pieces:Array.from({length:4},()=>Array.from({length:4},()=>({progress:-1,done:false})))};
  room.players.forEach((p,i)=>{room.game.hands[i]=deck.splice(0,5);});
}
function playerSnapshot(room, playerId){
  const p=room.players.find(x=>x.id===playerId);
  if(!p || !room.game) return null;
  const g=room.game;
  return {type:"game-state",room:publicRoom(room),game:{round:g.round,turn:g.turn,activePlayer:room.players[g.turn]?.name||"",dealSize:g.dealSize,deckCount:g.deck.length,discardCount:g.discard.length,moves:g.moves.slice(-20),handsCount:g.hands.map(h=>h.length),myHand:g.hands[p.seat-1].map(c=>({...c})),mySeat:p.seat,pieces:g.pieces.map(row=>row.map(x=>({...x}))),isMyTurn:g.turn===p.seat-1}};
}
function sendPlayerState(room,playerId,socket){
  const snap=playerSnapshot(room,playerId);
  if(snap && socket.readyState===1) socket.send(JSON.stringify(snap));
}
function broadcastGame(room){
  for(const socket of room.clients) if(socket.readyState===1) sendPlayerState(room,socket.playerId,socket);
}


function cardSteps(card, choice){
 if(card.rank==="A") return choice===11?11:1;
 if(card.rank==="K") return 13;
 if(card.rank==="Q") return 12;
 if(card.rank==="4") return -4;
 if(["2","3","5","6","8","9","10"].includes(card.rank)) return Number(card.rank);
 return null;
}
function applyBasicMove(room, playerId, input){
 const g=room.game, seat=room.players.findIndex(p=>p.id===playerId);
 if(seat<0)return {status:403,error:"Joueur non reconnu."};
 if(!g)return {status:409,error:"Partie non lancée."};
 if(g.turn!==seat)return {status:409,error:"Ce n'est pas ton tour."};
 const hand=g.hands[seat],ci=hand.findIndex(c=>c.id===input.cardId);
 if(ci<0)return {status:400,error:"Cette carte n'est pas dans ta main."};
 const card=hand[ci],pi=Number(input.pieceIndex);
 if(!Number.isInteger(pi)||pi<0||pi>3)return {status:400,error:"Bille invalide."};
 const piece=g.pieces[seat][pi],start=seat*16;
 if(card.rank==="7"||card.rank==="J")return {status:422,error:"Cette carte spéciale sera activée dans une prochaine phase."};
 if((card.rank==="A"||card.rank==="K")&&piece.progress===-1){
  piece.progress=0; const pos=start;
  for(let o=0;o<4;o++)for(let j=0;j<4;j++)if(o!==seat&&g.pieces[o][j].progress>=0&&(o*16+g.pieces[o][j].progress)%64===pos)g.pieces[o][j].progress=-1;
  g.moves.push({text:room.players[seat].name+" sort une bille",seat,card:card.id});
 }else{
  if(piece.progress<0)return {status:409,error:"Cette bille est dans sa maison : utilise un As ou un Roi."};
  const steps=cardSteps(card,input.choice);if(steps===null)return {status:422,error:"Carte non disponible dans cette phase."};
  const next=piece.progress+steps;if(next<0||next>63)return {status:409,error:"Déplacement impossible sur le circuit."};
  const from=(start+piece.progress)%64,to=(start+next)%64;
  for(let o=0;o<4;o++)for(let j=0;j<4;j++){
   if(o===seat&&j===pi)continue;const op=g.pieces[o][j];if(op.progress<0)continue;
   const opos=(o*16+op.progress)%64;
   if(opos===to)return {status:409,error:"La case d'arrivée est occupée."};
   const d=steps>0?(opos-from+64)%64:(from-opos+64)%64;
   if(d>0&&d<Math.abs(steps))return {status:409,error:"Une bille bloque le passage."};
  }
  for(let o=0;o<4;o++)if(o!==seat)for(let j=0;j<4;j++){const op=g.pieces[o][j];if(op.progress>=0&&(o*16+op.progress)%64===to)op.progress=-1;}
  piece.progress=next;g.moves.push({text:room.players[seat].name+" avance de "+steps+" case(s)",seat,card:card.id});
 }
 hand.splice(ci,1);g.discard.push(card);g.turn=(g.turn+1)%4;
 return {status:200,ok:true};
}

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
    return sendJson(res, 200, { ok: true, service: "POK Online server", status: "running", version: "0.5.0" });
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
      initGame(room);
      broadcast(room);
      const message = JSON.stringify({ type: "game-started", room: publicRoom(room) });
      for (const client of room.clients) if (client.readyState === 1) {
        client.send(message);
        sendPlayerState(room,client.playerId,client);
      }
      return sendJson(res, 200, { room: publicRoom(room), started: true });
    });
  }


  const moveMatch = url.pathname.match(/^\/api\/rooms\/([A-Z0-9]+)\/move$/i);
  if(req.method==="POST" && moveMatch) return readBody(req,input=>{
    const room=roomByCode(moveMatch[1]);
    if(!room)return sendJson(res,404,{error:"Partie introuvable."});
    if(!input)return sendJson(res,400,{error:"Données invalides."});
    const result=applyBasicMove(room,String(input.playerId||""),input);
    if(!result.ok)return sendJson(res,result.status,{error:result.error});
    broadcastGame(room);return sendJson(res,200,{ok:true});
  });

  const stateMatch = url.pathname.match(/^\/api\/rooms\/([A-Z0-9]+)\/state$/i);
  if (req.method === "GET" && stateMatch) {
    const room=roomByCode(stateMatch[1]), playerId=url.searchParams.get("playerId");
    if(!room) return sendJson(res,404,{error:"Partie introuvable."});
    const snap=playerSnapshot(room,playerId);
    return snap ? sendJson(res,200,snap) : sendJson(res,403,{error:"Joueur non reconnu ou partie non lancée."});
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
  const playerId = url.searchParams.get("playerId");
  const player = room && room.players.find(p=>p.id===playerId);
  if (!room || !player) {
    socket.send(JSON.stringify({ type: "error", message: "Partie introuvable." }));
    return socket.close();
  }
  socket.playerId=playerId;
  room.clients.add(socket);
  socket.send(JSON.stringify({ type: "connected", room: publicRoom(room) }));
  if(room.started) sendPlayerState(room,playerId,socket);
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
