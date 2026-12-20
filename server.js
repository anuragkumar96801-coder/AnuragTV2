
import express from "express";
import cors from "cors";
import multer from "multer";
import path from "node:path";
import fs from "node:fs";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const app = express();
const PORT = process.env.PORT || 10000;
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const publicDir = path.join(__dirname, "public");
const uploadDir = path.join(__dirname, "uploads");
const dataDir = path.join(__dirname, "data");

for (const dir of [publicDir, uploadDir, dataDir]) {
  fs.mkdirSync(dir, { recursive: true });
}

app.use(cors());
app.use(express.json({ limit: "2mb" }));
app.use(express.static(publicDir));
app.use("/uploads", express.static(uploadDir));

const dbFile = path.join(dataDir, "database.json");

function loadDB() {
  try {
    return JSON.parse(fs.readFileSync(dbFile, "utf8"));
  } catch {
    return { users: [], videos: [], comments: [], subscriptions: [] };
  }
}

let db = loadDB();

function saveDB() {
  fs.writeFileSync(dbFile, JSON.stringify(db, null, 2));
}

function id() {
  return crypto.randomUUID();
}

function safeUser(user) {
  const { password, ...result } = user;
  return result;
}

function auth(req, res, next) {
  const token = req.headers.authorization?.replace("Bearer ", "");
  const user = db.users.find(u => u.token === token);

  if (!user) {
    return res.status(401).json({ error: "Login required" });
  }

  req.user = user;
  next();
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadDir),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, `${id()}${ext}`);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 100 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    cb(null, file.mimetype.startsWith("video/"));
  }
});

// Server status
app.get("/api/status", (req, res) => {
  res.json({ app: "Anurag TV", status: "online" });
});

// Signup
app.post("/api/signup", (req, res) => {
  const { name, email, password } = req.body;

  if (!name || !email || !password || password.length < 8) {
    return res.status(400).json({ error: "Valid details required; password must be at least 8 characters." });
  }

  if (db.users.some(u => u.email === email.toLowerCase())) {
    return res.status(409).json({ error: "Email already registered" });
  }

  const user = {
    id: id(),
    name,
    email: email.toLowerCase(),
    password,
    token: crypto.randomBytes(32).toString("hex"),
    createdAt: new Date().toISOString()
  };

  db.users.push(user);
  saveDB();

  res.json({ token: user.token, user: safeUser(user) });
});

// Login
app.post("/api/login", (req, res) => {
  const { email, password } = req.body;
  const user = db.users.find(
    u => u.email === String(email || "").toLowerCase() &&
         u.password === password
  );

  if (!user) return res.status(401).json({ error: "Invalid login" });

  user.token = crypto.randomBytes(32).toString("hex");
  saveDB();

  res.json({ token: user.token, user: safeUser(user) });
});

// Current profile
app.get("/api/me", auth, (req, res) => {
  res.json(safeUser(req.user));
});

// Upload video
app.post("/api/videos", auth, upload.single("video"), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: "Video file required" });
  }

  const video = {
    id: id(),
    title: String(req.body.title || "Untitled video").slice(0, 120),
    description: String(req.body.description || "").slice(0, 2000),
    filename: req.file.filename,
    url: `/uploads/${req.file.filename}`,
    userId: req.user.id,
    creator: req.user.name,
    likes: [],
    views: 0,
    createdAt: new Date().toISOString()
  };

  db.videos.unshift(video);
  saveDB();
  res.status(201).json(video);
});

// Video feed and search
app.get("/api/videos", (req, res) => {
  const q = String(req.query.q || "").toLowerCase();
  const videos = db.videos.filter(v =>
    `${v.title} ${v.description} ${v.creator}`.toLowerCase().includes(q)
  );

  res.json(videos);
});

// Video details and view count
app.get("/api/videos/:id", (req, res) => {
  const video = db.videos.find(v => v.id === req.params.id);
  if (!video) return res.status(404).json({ error: "Video not found" });

  video.views++;
  saveDB();
  res.json(video);
});

// Like / Unlike
app.post("/api/videos/:id/like", auth, (req, res) => {
  const video = db.videos.find(v => v.id === req.params.id);
  if (!video) return res.status(404).json({ error: "Video not found" });

  const index = video.likes.indexOf(req.user.id);
  if (index >= 0) video.likes.splice(index, 1);
  else video.likes.push(req.user.id);

  saveDB();
  res.json({ likes: video.likes.length, liked: index < 0 });
});

// Comments
app.get("/api/videos/:id/comments", (req, res) => {
  res.json(db.comments.filter(c => c.videoId === req.params.id));
});

app.post("/api/videos/:id/comments", auth, (req, res) => {
  const video = db.videos.find(v => v.id === req.params.id);
  const message = String(req.body.message || "").trim();

  if (!video) return res.status(404).json({ error: "Video not found" });
  if (!message || message.length > 1000) {
    return res.status(400).json({ error: "Comment must be 1–1000 characters" });
  }

  const comment = {
    id: id(),
    videoId: video.id,
    userId: req.user.id,
    creator: req.user.name,
    message,
    createdAt: new Date().toISOString()
  };

  db.comments.push(comment);
  saveDB();
  res.status(201).json(comment);
});

// Subscribe / Unsubscribe
app.post("/api/channels/:userId/subscribe", auth, (req, res) => {
  if (req.user.id === req.params.userId) {
    return res.status(400).json({ error: "Cannot subscribe to yourself" });
  }

  const target = db.users.find(u => u.id === req.params.userId);
  if (!target) return res.status(404).json({ error: "Channel not found" });

  const index = db.subscriptions.findIndex(
    s => s.userId === req.user.id && s.channelId === target.id
  );

  if (index >= 0) db.subscriptions.splice(index, 1);
  else db.subscriptions.push({ userId: req.user.id, channelId: target.id });

  saveDB();
  res.json({
    subscribed: index < 0,
    subscribers: db.subscriptions.filter(s => s.channelId === target.id).length
  });
});

// Channel videos
app.get("/api/channels/:userId", (req, res) => {
  const user = db.users.find(u => u.id === req.params.userId);
  if (!user) return res.status(404).json({ error: "Channel not found" });

  res.json({
    channel: safeUser(user),
    subscribers: db.subscriptions.filter(s => s.channelId === user.id).length,
    videos: db.videos.filter(v => v.userId === user.id)
  });
});

// Health check
app.get("/", (req, res) => {
  res.sendFile(path.join(publicDir, "index.html"));
});

app.listen(PORT, () => {
  console.log(`Anurag TV running on port ${PORT}`);
});
