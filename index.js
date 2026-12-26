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
const DATA_FILE = process.env.POK_DATA_FILE || path.join(__dirname, "pok-rooms.json");
function saveRooms(){
  try{
    const snapshot=[...rooms.values()].map(r=>({code:r.code,players:r.players,hostId:r.hostId,started:r.started,createdAt:r.createdAt,game:r.game}));
    const temp=DATA_FILE+".tmp";fs.writeFileSync(temp,JSON.stringify(snapshot));fs.renameSync(temp,DATA_FILE);
  }catch(err){console.error("POK persistence write failed:",err.message);}
}
function loadRooms(){
  try{
    if(!fs.existsSync(DATA_FILE))return;
    const saved=JSON.parse(fs.readFileSync(DATA_FILE,"utf8"));
    for(const r of saved)if(r&&r.code&&Array.isArray(r.players)&&r.players.length<=4)
      rooms.set(r.code,{...r,clients:new Set()});
    console.log("POK restored",rooms.size,"room(s) from disk");
  }catch(err){console.error("POK persistence load failed:",err.message);}
}
loadRooms();

function makeDeck(){ const d=[]; for(const suit of SUITS) for(const rank of RANKS) d.push({rank,suit,id:rank+suit}); return d; }
function shuffle(a){ for(let i=a.length-1;i>0;i--){const j=crypto.randomInt(i+1);[a[i],a[j]]=[a[j],a[i]];} return a; }
function dealCards(g){
  g.discardMode=null;
  const deck=shuffle(makeDeck());
  g.deck=deck;
  g.discard=[];
  g.hands=[[],[],[],[]];
  for(let seat=0;seat<4;seat++) g.hands[seat]=deck.splice(0,g.dealSize);
  g.moves.push({text:"Nouvelle donne : "+g.dealSize+" cartes par joueur",system:true});
}
function initGame(room){
  room.game={round:1,turn:0,dealSize:5,deck:[],discard:[],hands:[[],[],[],[]],moves:[],pieces:Array.from({length:4},()=>Array.from({length:4},()=>({progress:-1,done:false,hasMoved:false})))};
  dealCards(room.game);
}
function playerSnapshot(room, playerId){
  const p=room.players.find(x=>x.id===playerId);
  if(!p || !room.game) return null;
  const g=room.game;
  return {type:"game-state",room:publicRoom(room),game:{round:g.round,turn:g.turn,activePlayer:room.players[g.turn]?.name||"",dealSize:g.dealSize,deckCount:g.deck.length,discardCount:g.discard.length,moves:g.moves.slice(-20),handsCount:g.hands.map(h=>h.length),myHand:g.hands[p.seat-1].map(c=>({...c})),mySeat:p.seat,pieces:g.pieces.map(row=>row.map(x=>({...x}))),isMyTurn:g.turn===p.seat-1,winnerTeam:g.winnerTeam||null,winnerLabel:g.winnerLabel||null,discardMode:g.discardMode||null,hasLegalMove:hasAnyLegalMove(room,p.seat-1),legalCardIds:g.hands[p.seat-1].filter(c=>hasAnyLegalMove(room,p.seat-1,c.id)).map(c=>c.id),legalChoices:Object.fromEntries(g.hands[p.seat-1].filter(c=>c.rank==="A"||c.rank==="K").map(c=>[c.id,legalChoicesForCard(room,p.seat-1,c)]))}};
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
function advanceLane(g,seat,pieceIndex,steps){
 const piece=g.pieces[seat][pieceIndex];
 let lane=piece.progress>=64?piece.progress-64:0;
 let remaining=steps;
 if(!Number.isInteger(remaining)||remaining<0)return {ok:false,error:"Déplacement final invalide."};
 while(remaining>0){
  const next=lane+1;
  if(next>3)return {ok:false,error:"Dépassement de la dernière case finale."};
  const blocked=g.pieces[seat].some((p,i)=>i!==pieceIndex&&p.progress===64+next);
  if(blocked){
   if(remaining<2)return {ok:false,error:"Il faut deux déplacements pour sauter une bille de ta couleur."};
   const landing=lane+2;
   if(landing>3)return {ok:false,error:"Le saut dépasse la dernière case finale."};
   if(g.pieces[seat].some((p,i)=>i!==pieceIndex&&p.progress===64+landing))
    return {ok:false,error:"La case d'atterrissage est occupée."};
   lane=landing;remaining-=2;
  }else{
   lane=next;remaining--;
  }
 }
 if(lane>3)return {ok:false,error:"Arrivée exacte obligatoire dans la colonne finale."};
 if(g.pieces[seat].some((p,i)=>i!==pieceIndex&&p.progress===64+lane))
  return {ok:false,error:"Cette case finale est occupée."};
 piece.progress=64+lane;piece.hasMoved=true;
 if(g.pieces[seat].every(p=>p.progress>=64&&p.progress<=67))
  g.moves.push({text:"Les quatre billes du joueur "+(seat+1)+" sont dans leur colonne finale",seat});
 return {ok:true};
}
function detectWinner(g){
 const teams=[{id:"rouge-jaune",label:"Rouge et Jaune",seats:[0,2]},{id:"bleu-vert",label:"Bleu et Vert",seats:[1,3]}];
 for(const team of teams){
  const allDone=team.seats.every(seat=>g.pieces[seat].length===4&&g.pieces[seat].every(p=>p.progress>=64&&p.progress<=67));
  if(allDone){g.winnerTeam=team.id;g.winnerLabel=team.label;return team;}
 }
 return null;
}
function finishMove(g,seat,hand,ci,card){
 hand.splice(ci,1);g.discard.push(card);
 const winner=detectWinner(g);
 if(winner)return winner;
 if(g.hands.every(h=>h.length===0)){
  const cycle=[5,4,4];
  g.dealSize=cycle[g.round%3];
  g.round++;
  g.turn=(seat+1)%4;
  dealCards(g);
 }else{
  let next=(seat+1)%4,guard=0;
  while(g.hands[next].length===0&&guard<4){next=(next+1)%4;guard++;}
  g.turn=next;
 }
 return null;
}
function finishDiscardTurn(g,seat){
 if(g.hands.every(h=>h.length===0)){
  const cycle=[5,4,4];
  g.dealSize=cycle[g.round%3];g.round++;g.turn=(seat+1)%4;dealCards(g);
 }else{
  let next=(seat+1)%4,guard=0;
  while(g.hands[next].length===0&&guard<4){next=(next+1)%4;guard++;}
  g.turn=next;
 }
}
function hasAnyLegalMove(room,seat,onlyCardId){
 const g=room.game,hand=onlyCardId?g.hands[seat].filter(c=>c.id===onlyCardId):g.hands[seat],partnerSeat=(seat+2)%4;
 const canUsePartner=g.pieces[seat].every(x=>x.progress>=64&&x.progress<=67);
 const targetSeats=canUsePartner?[seat,partnerSeat]:[seat];
 for(const card of hand){
  if(card.rank==="J"){
   for(let pi=0;pi<4;pi++)for(let os=0;os<4;os++)if(os!==seat)for(let oi=0;oi<4;oi++){
    const test=JSON.parse(JSON.stringify(room));
    const r=applyBasicMove(test,room.players[seat].id,{cardId:card.id,pieceIndex:pi,otherSeat:os,otherPieceIndex:oi});
    if(r.ok)return true;
   }
   continue;
  }
  if(card.rank==="7"){
   const candidates=[];
   for(const ts of targetSeats)for(let pi=0;pi<4;pi++){
    const p=g.pieces[ts][pi];if(p.progress>=0&&p.progress<=67)candidates.push({seat:ts,pieceIndex:pi});
   }
   const search=(at,left,moves)=>{
    if(left===0){
     if(!moves.length)return false;
     const test=JSON.parse(JSON.stringify(room));
     return !!applyBasicMove(test,room.players[seat].id,{cardId:card.id,pieceIndex:0,moves}).ok;
    }
    for(let i=at;i<candidates.length;i++)for(let n=1;n<=left;n++){
     if(search(i+1,left-n,moves.concat({...candidates[i],steps:n})))return true;
    }
    return false;
   };
   if(search(0,7,[]))return true;
   continue;
  }
  const choices=card.rank==="A"?[1,11]:[undefined];
  for(const ts of targetSeats)for(let pi=0;pi<4;pi++)for(const choice of choices)for(const route of ["track","lane"]){
   const test=JSON.parse(JSON.stringify(room));
   const r=applyBasicMove(test,room.players[seat].id,{cardId:card.id,pieceIndex:pi,choice,route,targetSeat:ts});
   if(r.ok)return true;
   if(ts===seat&&route==="lane"&&g.pieces[seat].filter(p=>p.progress>=64&&p.progress<=67).length===3){
    const p=g.pieces[seat][pi],steps=cardSteps(card,choice);
    if(p.progress>=0&&p.progress<64&&steps>0){
     const raw=(13-(p.progress%64)+64)%64,dist=raw===0?1:raw,rest=steps-dist;
     if(rest>0)for(let partnerIndex=0;partnerIndex<4;partnerIndex++){
      const split=JSON.parse(JSON.stringify(room));
      const sr=applyBasicMove(split,room.players[seat].id,{cardId:card.id,pieceIndex:pi,choice,route:"lane",splitPartnerPieceIndex:partnerIndex});
      if(sr.ok)return true;
     }
    }
   }
  }
 }
 return false;
}

function legalChoicesForCard(room,seat,card){
 const g=room.game,partner=(seat+2)%4,canUsePartner=g.pieces[seat].every(p=>p.progress>=64&&p.progress<=67),targets=canUsePartner?[seat,partner]:[seat],out=[];
 for(const choice of (card.rank==="A"?[1,11]:[13])){
  let found=false;
  for(const ts of targets)for(let pi=0;pi<4&&!found;pi++)for(const route of ["track","lane"]){
   if(g.pieces[ts][pi].progress<0)continue;
   const test=JSON.parse(JSON.stringify(room));
   if(applyBasicMove(test,room.players[seat].id,{cardId:card.id,pieceIndex:pi,targetSeat:ts,choice,route}).ok){found=true;break;}
  }
  if(found)out.push(String(choice));
 }
 let canExit=false;
 for(const ts of targets)for(let pi=0;pi<4&&!canExit;pi++)if(g.pieces[ts][pi].progress<0){
  const test=JSON.parse(JSON.stringify(room));
  if(applyBasicMove(test,room.players[seat].id,{cardId:card.id,pieceIndex:pi,targetSeat:ts,choice:1}).ok)canExit=true;
 }
 if(canExit)out.unshift("exit");
 return out;
}

function applyBasicMove(room, playerId, input){
 const g=room.game, seat=room.players.findIndex(p=>p.id===playerId);
 if(seat<0)return {status:403,error:"Joueur non reconnu."};
 if(!g)return {status:409,error:"Partie non lancée."};
 if(g.winnerTeam)return {status:409,error:"La partie est terminée : "+g.winnerLabel+" a gagné."};
 if(g.turn!==seat)return {status:409,error:"Ce n'est pas ton tour."};
 const hand=g.hands[seat],ci=hand.findIndex(c=>c.id===input.cardId);
 if(ci<0)return {status:400,error:"Cette carte n'est pas dans ta main."};
 const card=hand[ci],pi=Number(input.pieceIndex);
 if(!Number.isInteger(pi)||pi<0||pi>3)return {status:400,error:"Bille invalide."};
 const partnerSeat=(seat+2)%4;
 const ownAllHome=g.pieces[seat].every(x=>x.progress>=64&&x.progress<=67);
 const moveSeat=input.targetSeat===undefined?seat:Number(input.targetSeat);
 if(moveSeat!==seat&&!(moveSeat===partnerSeat&&ownAllHome))
  return {status:409,error:"Tu ne peux jouer les billes du partenaire qu'après avoir rentré tes quatre billes."};
 if(card.rank==="J"&&moveSeat!==seat)return {status:409,error:"Le Valet se joue avec une de tes billes."};
 const piece=g.pieces[moveSeat][pi],start=moveSeat*16;
 // Règle de partage : uniquement lorsque 3 billes du joueur sont déjà dans sa colonne.
 if(input.splitPartnerPieceIndex!==undefined){
  const laneCount=g.pieces[seat].filter(x=>x.progress>=64&&x.progress<=67).length;
  const steps=cardSteps(card,input.choice);
  const partnerIndex=Number(input.splitPartnerPieceIndex);
  if(moveSeat!==seat||laneCount!==3||steps===null||steps<=0||piece.progress<0||piece.progress>=64||input.route!=="lane"||!Number.isInteger(partnerIndex)||partnerIndex<0||partnerIndex>3)
   return {status:409,error:"Le partage est possible uniquement pour ta dernière bille à rentrer."};
  const rawDist=(13-(piece.progress%64)+64)%64,dist=rawDist===0?1:rawDist,remainder=steps-dist;
  if(dist<1||dist>steps||remainder<1)return {status:409,error:"La carte ne permet pas de partager le déplacement."};
  const trial=JSON.parse(JSON.stringify(g));
  const own=trial.pieces[seat][pi],partner=trial.pieces[partnerSeat][partnerIndex];
  own.progress=64;
  const laneMove=advanceLane(trial,seat,pi,0);
  if(!laneMove.ok)return {status:409,error:"Ta dernière bille ne peut pas entrer dans la colonne : "+laneMove.error};
  if(partner.progress<0)return {status:409,error:"La bille du partenaire doit être en jeu pour effectuer le reliquat."};
  if(partner.progress>=64){
   const partnerLane=advanceLane(trial,partnerSeat,partnerIndex,remainder);
   if(!partnerLane.ok)return {status:409,error:"Le partenaire ne peut pas effectuer le reliquat : "+partnerLane.error};
  }else{
   const from=(partnerSeat*16+partner.progress)%64,to=(partnerSeat*16+partner.progress+remainder)%64;
   for(let o=0;o<4;o++)for(let j=0;j<4;j++){
    if(o===partnerSeat&&j===partnerIndex)continue;const q=trial.pieces[o][j];if(q.progress<0||q.progress>=64)continue;
    const pos=(o*16+q.progress)%64,d=(pos-from+64)%64;
    if(pos===to&&o===partnerSeat)return {status:409,error:"La case d'arrivée du partenaire est occupée par une bille de sa couleur."};
    if(pos===to&&o!==partnerSeat){} 
    if(d>0&&d<remainder)return {status:409,error:"Une bille bloque le reliquat du partenaire."};
   }
   for(let o=0;o<4;o++)for(let j=0;j<4;j++){
    if(o===partnerSeat&&j===partnerIndex)continue;const q=trial.pieces[o][j];
    if(q.progress>=0&&q.progress<64&&(o*16+q.progress)%64===to&&o!==partnerSeat)q.progress=-1;
   }
   partner.progress=(partner.progress+remainder)%64;partner.hasMoved=true;
  }
  trial.moves.push({text:room.players[seat].name+" partage sa carte avec son partenaire",seat,card:card.id});
  finishMove(trial,seat,trial.hands[seat],ci,card);
  room.game=trial;
  return {status:200,ok:true};
 }
 if(card.rank==="J"){
  const otherSeat=Number(input.otherSeat),otherIndex=Number(input.otherPieceIndex);
  if(!Number.isInteger(otherSeat)||otherSeat<0||otherSeat>3||otherSeat===seat||!Number.isInteger(otherIndex)||otherIndex<0||otherIndex>3)
   return {status:400,error:"Choisis une bille d'une autre couleur."};
  const target=g.pieces[otherSeat][otherIndex];
  if(piece.progress<0||piece.progress>=64||target.progress<0||target.progress>=64||!target.hasMoved)
   return {status:409,error:"Le Valet exige deux billes sur le circuit ; la bille de l'autre couleur doit avoir déjà bougé."};
  const a=piece.progress;piece.progress=(otherSeat*16+target.progress-seat*16+64)%64;
  target.progress=(seat*16+a-otherSeat*16+64)%64;
  piece.hasMoved=true;target.hasMoved=true;
  g.moves.push({text:room.players[seat].name+" échange deux billes avec un Valet",seat,card:card.id});
 } else if(card.rank==="7"){
  const moves=Array.isArray(input.moves)?input.moves:[];
  if(!moves.length||moves.reduce((n,m)=>n+Number(m.steps||0),0)!==7)
   return {status:400,error:"Le 7 doit répartir exactement 7 cases."};
  const ownAllHome=g.pieces[seat].every(x=>x.progress>=64&&x.progress<=67);
  const trial=JSON.parse(JSON.stringify(g)),touched=new Set();
  for(const m of moves){
   const targetSeat=m.seat===undefined?seat:Number(m.seat),idx=Number(m.pieceIndex),steps=Number(m.steps);
   if(!Number.isInteger(targetSeat)||![seat,...(ownAllHome?[(seat+2)%4]:[])].includes(targetSeat)||
      !Number.isInteger(idx)||idx<0||idx>3||!Number.isInteger(steps)||steps<1||steps>7)
    return {status:400,error:"Répartition du 7 invalide ou bille partenaire non autorisée."};
   const key=targetSeat+":"+idx;if(touched.has(key))return {status:400,error:"Une bille ne peut apparaître qu'une fois dans la répartition."};touched.add(key);
   const p=trial.pieces[targetSeat][idx];
   if(p.progress>=64&&p.progress<=67){
    const laneResult=advanceLane(trial,targetSeat,idx,steps);
    if(!laneResult.ok)return {status:409,error:laneResult.error};
    continue;
   }
   if(p.progress<0||p.progress>=64)return {status:409,error:"Une partie du 7 doit déplacer une bille en jeu."};
   const from=(targetSeat*16+p.progress)%64;
   for(let k=1;k<=steps;k++){
    const pos=(from+k)%64;
    for(let o=0;o<4;o++)for(let j=0;j<4;j++){
     const q=trial.pieces[o][j];if(q.progress<0||q.progress>=64||(o===targetSeat&&j===idx))continue;
     if((o*16+q.progress)%64!==pos)continue;
     if(k<steps)return {status:409,error:"Une bille bloque le passage d'une partie du 7."};
     if(o===targetSeat)return {status:409,error:"Impossible de terminer sur une bille de ta propre couleur."};
    }
   }
   const to=(from+steps)%64;
   for(let o=0;o<4;o++)for(let j=0;j<4;j++){
    if(o===targetSeat&&j===idx)continue;const q=trial.pieces[o][j];
    if(q.progress>=0&&q.progress<64&&(o*16+q.progress)%64===to&&o!==targetSeat)q.progress=-1;
   }
   p.progress=(p.progress+steps)%64;p.hasMoved=true;
  }
  g.pieces=trial.pieces;
  g.moves.push({text:room.players[seat].name+" répartit un 7 entre ses billes"+(ownAllHome?" et celles de son partenaire":""),seat,card:card.id});
 } else if((card.rank==="A"||card.rank==="K")&&piece.progress<0){
  piece.progress=0; piece.hasMoved=false; const pos=start;
  for(let o=0;o<4;o++)for(let j=0;j<4;j++)if(o!==moveSeat&&g.pieces[o][j].progress>=0&&(o*16+g.pieces[o][j].progress)%64===pos)g.pieces[o][j].progress=-1;
  g.moves.push({text:room.players[seat].name+" sort une bille",seat,card:card.id});
 }else{
  if(piece.progress<0)return {status:409,error:"Cette bille est dans sa maison : utilise un As ou un Roi."};
  const steps=cardSteps(card,input.choice);if(steps===null)return {status:422,error:"Carte non disponible dans cette phase."};
  if(piece.progress>=64){
   if(steps<0)return {status:409,error:"Recul impossible depuis la colonne finale."};
   const result=advanceLane(g,moveSeat,pi,steps);
   if(!result.ok)return {status:409,error:result.error};
   g.moves.push({text:room.players[seat].name+" avance dans sa colonne finale",seat,card:card.id});
  } else {
   const next=((piece.progress+steps)%64+64)%64;
   const rawEntry=(13-(piece.progress%64)+64)%64,distToEntry=rawEntry===0?1:rawEntry;
   const canEnter=steps>0&&distToEntry>=1&&distToEntry<=steps;
   if(input.route==="lane"&&!canEnter)return {status:409,error:"Cette carte ne permet pas d'atteindre l'entrée de ta colonne finale."};
   if(canEnter&&input.route==="lane"){
    const remaining=steps-distToEntry;
    const laneResult=advanceLane(g,moveSeat,pi,remaining);
    if(!laneResult.ok)return {status:409,error:laneResult.error};
   } else {
    const from=(start+piece.progress)%64,to=(start+next)%64;
    for(let o=0;o<4;o++)for(let j=0;j<4;j++){
     if(o===moveSeat&&j===pi)continue;const op=g.pieces[o][j];if(op.progress<0||op.progress>=64)continue;
     const opos=(o*16+op.progress)%64;
     if(opos===to&&o===moveSeat)return {status:409,error:"La case d'arrivée est occupée par une bille de ta propre couleur."};
     const d=steps>0?(opos-from+64)%64:(from-opos+64)%64;
     if(d>0&&d<Math.abs(steps)){
      if(steps!==-4)return {status:409,error:"Une bille bloque le passage."};
      if(!op.hasMoved)return {status:409,error:"Le recul de 4 ne peut pas sauter une bille protégée qui n'a pas encore bougé."};
     }
    }
    for(let o=0;o<4;o++)for(let j=0;j<4;j++){if(o===moveSeat&&j===pi)continue;const op=g.pieces[o][j];if(op.progress>=0&&op.progress<64&&(o*16+op.progress)%64===to&&o!==moveSeat)op.progress=-1;}
    piece.progress=next;piece.hasMoved=true;
   }
   g.moves.push({text:room.players[seat].name+" avance de "+steps+" case(s)",seat,card:card.id});
  }
 }
 finishMove(g,seat,hand,ci,card);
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
    players: room.players.map(p => ({ name: p.name, seat: p.seat })),
    maxPlayers: 4,
    status: room.started ? "started" : (room.players.length === 4 ? "ready" : "waiting"),
    started: !!room.started,
    hostSeat: 1,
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
    return sendJson(res, 200, { ok: true, service: "POK Online server", status: "running", version: "1.9.0" });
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
      saveRooms();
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
      saveRooms();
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
      saveRooms();
      broadcast(room);
      const message = JSON.stringify({ type: "game-started", room: publicRoom(room) });
      for (const client of room.clients) if (client.readyState === 1) {
        client.send(message);
        sendPlayerState(room,client.playerId,client);
      }
      return sendJson(res, 200, { room: publicRoom(room), started: true });
    });
  }


  const discardModeMatch = url.pathname.match(/^\/api\/rooms\/([A-Z0-9]+)\/discard-mode$/i);
  if(req.method==="POST" && discardModeMatch) return readBody(req,input=>{
    const room=roomByCode(discardModeMatch[1]);
    if(!room)return sendJson(res,404,{error:"Partie introuvable."});
    if(!input)return sendJson(res,400,{error:"Données invalides."});
    const seat=room.players.findIndex(x=>x.id===String(input.playerId||""));
    if(seat<0)return sendJson(res,403,{error:"Joueur non reconnu."});
    const g=room.game;
    if(!g||g.winnerTeam)return sendJson(res,409,{error:"La partie n'est pas disponible."});
    if(g.turn!==seat)return sendJson(res,409,{error:"Ce n'est pas ton tour."});
    if(hasAnyLegalMove(room,seat))return sendJson(res,409,{error:"Tu as un coup légal : tu ne peux pas choisir de défausse."});
    if(g.discardMode)return sendJson(res,409,{error:"Le mode de défausse est déjà choisi pour cette donne."});
    if(!["one","all"].includes(input.mode))return sendJson(res,400,{error:"Mode de défausse invalide."});
    g.discardMode=input.mode;
    g.moves.push({text:room.players[seat].name+" choisit de défausser "+(input.mode==="one"?"une carte":"toute sa main"),seat});
    saveRooms();broadcastGame(room);return sendJson(res,200,{ok:true});
  });

  const discardMatch = url.pathname.match(/^\/api\/rooms\/([A-Z0-9]+)\/discard$/i);
  if(req.method==="POST" && discardMatch) return readBody(req,input=>{
    const room=roomByCode(discardMatch[1]);
    if(!room)return sendJson(res,404,{error:"Partie introuvable."});
    if(!input)return sendJson(res,400,{error:"Données invalides."});
    const seat=room.players.findIndex(x=>x.id===String(input.playerId||""));
    if(seat<0)return sendJson(res,403,{error:"Joueur non reconnu."});
    const g=room.game;
    if(!g||g.winnerTeam)return sendJson(res,409,{error:"La partie n'est pas disponible."});
    if(g.turn!==seat)return sendJson(res,409,{error:"Ce n'est pas ton tour."});
    if(hasAnyLegalMove(room,seat))return sendJson(res,409,{error:"Tu as au moins un coup légal : tu ne peux pas défausser."});
    const hand=g.hands[seat];
    if(!hand.length)return sendJson(res,409,{error:"Tu n'as plus de cartes."});
    if(!g.discardMode)return sendJson(res,409,{error:"Le mode de défausse n'a pas encore été choisi pour cette donne."});
    if(g.discardMode==="one"){
      const ci=hand.findIndex(c=>c.id===input.cardId);
      if(ci<0)return sendJson(res,400,{error:"Choisis une carte de ta main."});
      const [card]=hand.splice(ci,1);g.discard.push(card);
      g.moves.push({text:room.players[seat].name+" passe et défausse une carte",seat});
    }else{
      const count=hand.length;g.discard.push(...hand.splice(0));
      g.moves.push({text:room.players[seat].name+" passe et défausse toute sa main ("+count+" cartes)",seat});
    }
    finishDiscardTurn(g,seat);
    saveRooms();
    broadcastGame(room);return sendJson(res,200,{ok:true});
  });

  const moveMatch = url.pathname.match(/^\/api\/rooms\/([A-Z0-9]+)\/move$/i);
  if(req.method==="POST" && moveMatch) return readBody(req,input=>{
    const room=roomByCode(moveMatch[1]);
    if(!room)return sendJson(res,404,{error:"Partie introuvable."});
    if(!input)return sendJson(res,400,{error:"Données invalides."});
    const result=applyBasicMove(room,String(input.playerId||""),input);
    if(!result.ok)return sendJson(res,result.status,{error:result.error});
    saveRooms();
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
  socket.on("close", () => {
    room.clients.delete(socket);
    // Le siège et l'identifiant restent associés au joueur : il peut se reconnecter
    // avec son identifiant privé sans perdre sa place ni sa main.
  });
});

if (require.main === module) {
  server.listen(PORT, "0.0.0.0", () => {
    console.log(`POK Online server listening on ${PORT}`);
  });
}
module.exports = { applyBasicMove, hasAnyLegalMove, advanceLane, detectWinner, initGame, rooms, server, publicRoom, playerSnapshot };
