const http=require("http");
const crypto=require("crypto");
const {WebSocketServer}=require("ws");
const PORT=Number(process.env.PORT||3000);
const rooms=new Map();

function json(res,status,data){
  res.writeHead(status,{"content-type":"application/json; charset=utf-8","access-control-allow-origin":"*","access-control-allow-methods":"GET,POST,OPTIONS","access-control-allow-headers":"content-type"});
  res.end(JSON.stringify(data));
}
function code(){const a="ABCDEFGHJKLMNPQRSTUVWXYZ23456789";return Array.from({length:6},()=>a[crypto.randomInt(a.length)]).join("");}
function view(r){return {code:r.code,players:r.players.map(p=>({id:p.id,name:p.name,seat:p.seat})),maxPlayers:4,status:r.players.length===4?"ready":"waiting",createdAt:r.createdAt};}
function broadcast(r,m){const s=JSON.stringify(m);for(const c of r.clients)if(c.readyState===1)c.send(s);}
function readBody(req,cb){let b="";req.on("data",x=>{b+=x;if(b.length>10000)req.destroy();});req.on("end",()=>{try{cb(b?JSON.parse(b):{});}catch{cb(null);}});}
const server=http.createServer((req,res)=>{
 if(req.method==="OPTIONS")return json(res,204,{});
 const u=new URL(req.url,`http://${req.headers.host||"localhost"}`);
 if(req.method==="GET"&&(u.pathname==="/"||u.pathname==="/health"))return json(res,200,{ok:true,service:"POK Online server",status:"running",version:"0.1.0"});
 if(req.method==="POST"&&u.pathname==="/api/rooms")return readBody(req,input=>{
  if(!input)return json(res,400,{error:"JSON invalide."});
  let c=code();while(rooms.has(c))c=code();
  const p={id:crypto.randomUUID(),name:String(input.name||"Joueur 1").trim().slice(0,24)||"Joueur 1",seat:1};
  const r={code:c,players:[p],clients:new Set(),createdAt:new Date().toISOString()};rooms.set(c,r);
  json(res,201,{room:view(r),player:p,message:"Salon créé."});
 });
 const join=u.pathname.match(/^\/api\/rooms\/([A-Z0-9]+)\/join$/i);
 if(req.method==="POST"&&join)return readBody(req,input=>{
  if(!input)return json(res,400,{error:"JSON invalide."});
  const r=rooms.get(join[1].toUpperCase());if(!r)return json(res,404,{error:"Salon introuvable ou serveur redémarré."});
  if(r.players.length>=4)return json(res,409,{error:"Le salon contient déjà quatre joueurs."});
  const p={id:crypto.randomUUID(),name:String(input.name||`Joueur ${r.players.length+1}`).trim().slice(0,24),seat:r.players.length+1};
  r.players.push(p);broadcast(r,{type:"room-updated",room:view(r)});json(res,200,{room:view(r),player:p});
 });
 const get=u.pathname.match(/^\/api\/rooms\/([A-Z0-9]+)$/i);
 if(req.method==="GET"&&get){const r=rooms.get(get[1].toUpperCase());return r?json(res,200,{room:view(r)}):json(res,404,{error:"Salon introuvable ou serveur redémarré."});}
 json(res,404,{error:"Route inconnue."});
});
const wss=new WebSocketServer({server,path:"/ws"});
wss.on("connection",(ws,req)=>{
 const u=new URL(req.url,`http://${req.headers.host||"localhost"}`),r=rooms.get((u.searchParams.get("code")||"").toUpperCase());
 if(!r){ws.send(JSON.stringify({type:"error",message:"Salon introuvable ou serveur redémarré."}));return ws.close();}
 r.clients.add(ws);ws.send(JSON.stringify({type:"connected",room:view(r)}));
 ws.on("message",raw=>{let m;try{m=JSON.parse(raw.toString());}catch{return ws.send(JSON.stringify({type:"error",message:"JSON invalide."}));}
  if(m.type==="ping")ws.send(JSON.stringify({type:"pong",at:new Date().toISOString()}));
  else ws.send(JSON.stringify({type:"notice",message:"La synchronisation des coups sera ajoutée dans une prochaine étape."}));
 });
 ws.on("close",()=>r.clients.delete(ws));
});
server.listen(PORT,"0.0.0.0",()=>console.log("POK Online server listening on "+PORT));
