require("dotenv").config();
const express = require("express");
const http = require("http");
const cors = require("cors");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const multer = require("multer");
const { Pool } = require("pg");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const PORT = Number(process.env.PORT || 3000);
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET || JWT_SECRET.length < 32) {
  console.error("Set JWT_SECRET to a random secret of at least 32 characters.");
  process.exit(1);
}
if (!process.env.DATABASE_URL) {
  console.error("Set DATABASE_URL to your PostgreSQL connection string.");
  process.exit(1);
}
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL.includes("localhost") ? false : { rejectUnauthorized: false }
});
const origins = (process.env.CLIENT_ORIGIN || "*").split(",").map(x => x.trim());
app.use(cors({ origin: origins.includes("*") ? true : origins, credentials: true }));
app.use(express.json({ limit: "1mb" }));
app.use("/uploads", express.static(path.resolve(process.env.UPLOAD_DIR || "uploads")));

const io = new Server(server, {
  cors: { origin: origins.includes("*") ? true : origins, methods: ["GET", "POST"] }
});
const uploadDir = path.resolve(process.env.UPLOAD_DIR || "uploads");
fs.mkdirSync(uploadDir, { recursive: true });

const id = () => crypto.randomUUID().replace(/-/g, "");
const tokenFor = user => jwt.sign({ sub: user.id }, JWT_SECRET, { expiresIn: "14d" });
const publicUser = u => ({ id: u.id, name: u.name, bio: u.bio || "", avatar: u.avatar || null, seen: Number(u.seen || 0) });

async function auth(req, res, next) {
  try {
    const raw = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    if (!raw) return res.status(401).json({ error: "Требуется вход" });
    const decoded = jwt.verify(raw, JWT_SECRET);
    const { rows } = await pool.query("SELECT id,email,name,bio,avatar,seen FROM users WHERE id=$1", [decoded.sub]);
    if (!rows[0]) return res.status(401).json({ error: "Аккаунт не найден" });
    req.user = rows[0];
    next();
  } catch { res.status(401).json({ error: "Недействительная или просроченная сессия" }); }
}
const asyncRoute = fn => (req,res,next) => Promise.resolve(fn(req,res,next)).catch(next);

async function isMember(uid, cid) {
  const { rows } = await pool.query("SELECT data FROM documents WHERE path=$1", [`members/${cid}__${uid}`]);
  return rows.length > 0;
}
async function canReadPath(uid, p) {
  if (p === `users/${uid}` || p === `data/users/${uid}/state`) return true;
  if (p.startsWith("users/")) return true; // public profile fields only; password data is never stored here
  if (p.startsWith("members/")) {
    const parts = p.slice(8).split("__");
    return parts.length >= 2 && (parts[1] === uid || await isMember(uid, parts[0]));
  }
  const m = p.match(/^chats\/([^/]+)(?:\/msgs\/[^/]+)?$/);
  if (m) {
    const chat = m[1];
    const { rows } = await pool.query("SELECT data FROM documents WHERE path=$1", [`chats/${chat}`]);
    return !!rows[0] && (rows[0].data.public === true || rows[0].data.general === true || await isMember(uid, chat));
  }
  return false;
}
async function canWritePath(uid, p, value, method) {
  if (p === `users/${uid}`) return true;
  if (p === `data/users/${uid}/state`) return true;
  if (p.startsWith("members/")) {
    const parts = p.slice(8).split("__");
    if (parts.length < 2) return false;
    const chatId = parts[0];
    const { rows } = await pool.query("SELECT data FROM documents WHERE path=$1", [`chats/${chatId}`]);
    const chat = rows[0]?.data;
    if (!chat) return false;
    return chat.owner === uid || (parts[1] === uid && method === "DELETE");
  }
  const chatDoc = p.match(/^chats\/([^/]+)$/);
  if (chatDoc) {
    const cid = chatDoc[1];
    if (method === "POST") return value?.owner === uid || value?.type === "dm" || value?.type === "saved";
    const { rows } = await pool.query("SELECT data FROM documents WHERE path=$1", [p]);
    const chat = rows[0]?.data;
    return !!chat && (chat.owner === uid || (chat.type === "dm" && Array.isArray(chat.pair) && chat.pair.includes(uid)) || chat.general === true);
  }
  const msg = p.match(/^chats\/([^/]+)\/msgs\/([^/]+)$/);
  if (msg) {
    const cid = msg[1];
    if (!await isMember(uid, cid)) return false;
    if (method === "DELETE") {
      const { rows } = await pool.query("SELECT data FROM documents WHERE path=$1", [p]);
      return rows[0]?.data?.from === uid;
    }
    return method === "POST" ? value?.from === uid : true;
  }
  return false;
}
function validatePath(p) {
  return typeof p === "string" && p.length <= 500 && !p.includes("..") &&
    /^(users\/[^/]+|chats\/[^/]+(?:\/msgs\/[^/]+)?|members\/[^/]+|data\/users\/[^/]+\/state)$/.test(p);
}

app.get("/health", (_req,res) => res.json({ ok: true, service: "NOVA SERVER" }));

app.post("/api/auth/register", asyncRoute(async (req,res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  const password = String(req.body.password || "");
  const name = String(req.body.name || "").trim().slice(0,64);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: "Введите корректный email" });
  if (password.length < 8) return res.status(400).json({ error: "Пароль должен содержать минимум 8 символов" });
  if (!name) return res.status(400).json({ error: "Введите имя" });
  const password_hash = await bcrypt.hash(password, 12);
  const uid = "u_" + id();
  try {
    const { rows } = await pool.query(
      "INSERT INTO users(id,email,password_hash,name,seen) VALUES($1,$2,$3,$4,$5) RETURNING id,email,name,bio,avatar,seen",
      [uid,email,password_hash,name,Date.now()]);
    const user = rows[0];
    await pool.query("INSERT INTO documents(path,data) VALUES($1,$2) ON CONFLICT(path) DO NOTHING",
      [`users/${uid}`, {name,bio:"",avatar:null,seen:Date.now()}]);
    await pool.query("INSERT INTO documents(path,data) VALUES($1,$2) ON CONFLICT(path) DO NOTHING",
      [`data/users/${uid}/state`, {contacts:[],pinned:[],muted:[],read:{}}]);
    res.status(201).json({ token: tokenFor(user), user: publicUser(user) });
  } catch (e) {
    if (e.code === "23505") return res.status(409).json({ error: "Этот email уже зарегистрирован" });
    throw e;
  }
}));
app.post("/api/auth/login", asyncRoute(async (req,res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  const password = String(req.body.password || "");
  const { rows } = await pool.query("SELECT * FROM users WHERE email=$1", [email]);
  const user = rows[0];
  if (!user || !(await bcrypt.compare(password, user.password_hash)))
    return res.status(401).json({ error: "Неверный email или пароль" });
  res.json({ token: tokenFor(user), user: publicUser(user) });
}));
app.get("/api/auth/me", auth, (req,res) => res.json({ user: publicUser(req.user) }));
app.patch("/api/profile", auth, asyncRoute(async (req,res) => {
  const name = String(req.body.name || "").trim().slice(0,64);
  const bio = String(req.body.bio || "").slice(0,200);
  const avatar = req.body.avatar || null;
  if (!name) return res.status(400).json({error:"Введите имя"});
  const seen = Date.now();
  await pool.query("UPDATE users SET name=$1,bio=$2,avatar=$3,seen=$4 WHERE id=$5",[name,bio,avatar,seen,req.user.id]);
  await pool.query("INSERT INTO documents(path,data) VALUES($1,$2) ON CONFLICT(path) DO UPDATE SET data=documents.data || EXCLUDED.data,updated_at=NOW()",
    [`users/${req.user.id}`, {name,bio,avatar,seen}]);
  res.json({user:{...publicUser(req.user),name,bio,avatar,seen}});
}));
app.get("/api/users/search", auth, asyncRoute(async (req,res) => {
  const q = String(req.query.q || "").trim().slice(0,80);
  const { rows } = await pool.query(
    "SELECT id,name,bio,avatar,seen FROM users WHERE id<>$1 AND (name ILIKE $2 OR email ILIKE $2) ORDER BY name LIMIT 30",
    [req.user.id, `%${q}%`]);
  res.json({users:rows.map(publicUser)});
}));
app.get("/api/users/:id", auth, asyncRoute(async (req,res) => {
  const { rows } = await pool.query("SELECT id,name,bio,avatar,seen FROM users WHERE id=$1",[req.params.id]);
  if (!rows[0]) return res.status(404).json({error:"Пользователь не найден"});
  res.json({user:publicUser(rows[0])});
}));

// Firestore-like document API used by the browser adapter.
app.get("/api/docs", auth, asyncRoute(async (req,res) => {
  const prefix = String(req.query.prefix || "");
  if (!prefix || prefix.length > 400 || prefix.includes("..")) return res.status(400).json({error:"Некорректный путь"});
  const { rows } = await pool.query("SELECT path,data FROM documents WHERE path LIKE $1 ORDER BY updated_at DESC LIMIT 1000",[prefix.replace(/[\\%_]/g, "\\$&") + "%"]);
  const visible = [];
  for (const row of rows) if (await canReadPath(req.user.id,row.path)) visible.push({path:row.path,data:row.data});
  res.json({docs:visible});
}));
app.get("/api/docs/doc", auth, asyncRoute(async (req,res) => {
  const p = String(req.query.path || "");
  if (!validatePath(p)) return res.status(400).json({error:"Некорректный путь"});
  if (!await canReadPath(req.user.id,p)) return res.status(403).json({error:"Нет доступа"});
  const { rows } = await pool.query("SELECT data FROM documents WHERE path=$1",[p]);
  res.json({exists:!!rows[0],data:rows[0]?.data || null});
}));
app.put("/api/docs/doc", auth, asyncRoute(async (req,res) => {
  const p = String(req.body.path || ""), data = req.body.data;
  if (!validatePath(p) || !data || typeof data !== "object" || Array.isArray(data)) return res.status(400).json({error:"Некорректный документ"});
  const { rows: old } = await pool.query("SELECT data FROM documents WHERE path=$1",[p]);
  const method = old.length ? "PUT" : "POST";
  if (!await canWritePath(req.user.id,p,data,method)) return res.status(403).json({error:"Нет прав на изменение"});
  const { rows } = await pool.query(
    "INSERT INTO documents(path,data) VALUES($1,$2) ON CONFLICT(path) DO UPDATE SET data=EXCLUDED.data,updated_at=NOW() RETURNING data",
    [p,data]);
  io.emit("doc:changed",{path:p});
  res.json({data:rows[0].data});
}));
app.patch("/api/docs/doc", auth, asyncRoute(async (req,res) => {
  const p = String(req.body.path || ""), patch = req.body.data;
  if (!validatePath(p) || !patch || typeof patch !== "object" || Array.isArray(patch)) return res.status(400).json({error:"Некорректный документ"});
  if (!await canWritePath(req.user.id,p,patch,"PUT")) return res.status(403).json({error:"Нет прав на изменение"});
  const { rows } = await pool.query("SELECT data FROM documents WHERE path=$1",[p]);
  if (!rows[0]) return res.status(404).json({error:"Документ не найден"});
  const merged = {...rows[0].data,...patch};
  await pool.query("UPDATE documents SET data=$2,updated_at=NOW() WHERE path=$1",[p,merged]);
  io.emit("doc:changed",{path:p});
  res.json({data:merged});
}));
app.delete("/api/docs/doc", auth, asyncRoute(async (req,res) => {
  const p = String(req.query.path || "");
  if (!validatePath(p)) return res.status(400).json({error:"Некорректный путь"});
  if (!await canWritePath(req.user.id,p,null,"DELETE")) return res.status(403).json({error:"Нет прав на удаление"});
  await pool.query("DELETE FROM documents WHERE path=$1",[p]);
  io.emit("doc:changed",{path:p});
  res.json({ok:true});
}));

const maxBytes = Math.max(1, Number(process.env.MAX_UPLOAD_MB || 10)) * 1024 * 1024;
const storage = multer.diskStorage({
  destination: (_req,_file,cb) => cb(null,uploadDir),
  filename: (_req,file,cb) => cb(null, crypto.randomBytes(18).toString("hex") + path.extname(file.originalname).slice(0,10))
});
const upload = multer({storage,limits:{fileSize:maxBytes}});
app.post("/api/assets", auth, upload.single("file"), asyncRoute(async (req,res) => {
  if (!req.file) return res.status(400).json({error:"Файл не получен"});
  const assetId = id();
  await pool.query("INSERT INTO assets(id,owner_id,original_name,content_type,size_bytes,storage_path) VALUES($1,$2,$3,$4,$5,$6)",
    [assetId,req.user.id,req.file.originalname.slice(0,160),req.file.mimetype,req.file.size,req.file.filename]);
  res.status(201).json({id:assetId,name:req.file.originalname,contentType:req.file.mimetype,sizeBytes:req.file.size,url:`/api/assets/${assetId}`});
}));
app.get("/api/assets/:id", auth, asyncRoute(async (req,res) => {
  const { rows } = await pool.query("SELECT * FROM assets WHERE id=$1",[req.params.id]);
  const a=rows[0]; if(!a) return res.status(404).end();
  const owned = a.owner_id === req.user.id;
  const referenced = await pool.query("SELECT 1 FROM documents WHERE data::text LIKE $1 LIMIT 1", [`%${a.id}%`]);
  if(!owned && !referenced.rows.length) return res.status(403).end();
  res.type(a.content_type).sendFile(path.join(uploadDir,a.storage_path));
}));
app.delete("/api/assets/:id", auth, asyncRoute(async (req,res) => {
  const { rows } = await pool.query("DELETE FROM assets WHERE id=$1 AND owner_id=$2 RETURNING storage_path",[req.params.id,req.user.id]);
  if(rows[0]) fs.promises.unlink(path.join(uploadDir,rows[0].storage_path)).catch(()=>{});
  res.json({ok:true});
}));

const online = new Map();
const socketAuth = async (socket,next) => {
  try {
    const token = socket.handshake.auth?.token;
    const decoded = jwt.verify(token,JWT_SECRET);
    const { rows } = await pool.query("SELECT id FROM users WHERE id=$1",[decoded.sub]);
    if(!rows[0]) return next(new Error("unauthorized"));
    socket.userId=decoded.sub; next();
  } catch { next(new Error("unauthorized")); }
};
io.use(socketAuth);
io.on("connection", socket => {
  const uid=socket.userId;
  socket.join(`user:${uid}`);
  online.set(uid,(online.get(uid)||0)+1);
  io.emit("presence",{userId:uid,online:true});
  socket.on("typing", async ({cid}={}) => {
    if(typeof cid!=="string" || !(await isMember(uid,cid))) return;
    const {rows}=await pool.query("SELECT data FROM documents WHERE path=$1",[`chats/${cid}`]);
    const members=await pool.query("SELECT data FROM documents WHERE path LIKE $1",[ `members/${cid}__%` ]);
    for(const m of members.rows) if(m.data.uid && m.data.uid!==uid)
      io.to(`user:${m.data.uid}`).emit("typing",{by:uid,data:{cid},isMe:false});
  });
  socket.on("disconnect",()=>{
    const n=(online.get(uid)||1)-1;
    if(n<=0){online.delete(uid);io.emit("presence",{userId:uid,online:false});}
    else online.set(uid,n);
  });
});

app.use((err,_req,res,_next)=>{
  console.error(err);
  if(err.code==="LIMIT_FILE_SIZE") return res.status(413).json({error:"Файл больше допустимого размера"});
  res.status(500).json({error:"Внутренняя ошибка сервера"});
});
(async()=>{
  await pool.query("SELECT 1");
  await pool.query(fs.readFileSync(path.join(__dirname,"schema.sql"),"utf8"));
  server.listen(PORT,()=>console.log(`NOVA SERVER listening on ${PORT}`));
})().catch(e=>{console.error("Database startup failed:",e);process.exit(1);});
