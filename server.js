
import express from "express";
import cors from "cors";
import multer from "multer";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import crypto from "node:crypto";

const app = express();
const PORT = process.env.PORT || 10000;
const root = path.dirname(fileURLToPath(import.meta.url));

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_ANON_KEY;
const YOUTUBE_API_KEY = process.env.YOUTUBE_API_KEY;

if (!SUPABASE_URL || !SUPABASE_KEY) {
  throw new Error("Supabase environment variables are missing");
}

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

app.use(cors());
app.use(express.json({ limit: "2mb" }));
app.use(express.static(path.join(root, "public")));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    cb(null, file.mimetype.startsWith("video/"));
  }
});

function userClient(token) {
  return createClient(SUPABASE_URL, SUPABASE_KEY, {
    global: {
      headers: { Authorization: `Bearer ${token}` }
    }
  });
}

async function auth(req, res, next) {
  try {
    const token = req.headers.authorization?.replace(/^Bearer\s+/i, "");
    if (!token) {
      return res.status(401).json({ error: "Login required" });
    }

    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data.user) {
      return res.status(401).json({ error: "Invalid login" });
    }

    req.user = data.user;
    req.sb = userClient(token);
    next();
  } catch {
    res.status(401).json({ error: "Authentication failed" });
  }
}

function fail(res, error) {
  console.error(error);
  res.status(400).json({ error: error.message || "Request failed" });
}

// YouTube Search
async function getYouTubeVideos(searchText = "") {
  if (!YOUTUBE_API_KEY) return [];

  const params = new URLSearchParams({
    part: "snippet",
    type: "video",
    maxResults: "12",
    order: searchText ? "relevance" : "viewCount",
    key: YOUTUBE_API_KEY
  });

  if (searchText) params.set("q", searchText);

  const response = await fetch(
    `https://www.googleapis.com/youtube/v3/search?${params}`
  );

  const result = await response.json();

  if (!response.ok) {
    console.error("YouTube API error:", result.error?.message);
    throw new Error(
      result.error?.message || "YouTube search failed"
    );
  }

  return (result.items || []).map(item => {
    const videoId = item.id?.videoId;
    const snippet = item.snippet || {};

    return {
      id: `youtube_${videoId}`,
      youtube_id: videoId,
      source: "youtube",
      title: snippet.title || "YouTube Video",
      description: snippet.description || "",
      creator: snippet.channelTitle || "YouTube Creator",
      thumbnail: snippet.thumbnails?.high?.url ||
        snippet.thumbnails?.medium?.url || "",
      url: `https://www.youtube.com/embed/${videoId}`,
      video_type: "video",
      views: 0
    };
  }).filter(video => video.youtube_id);
}

app.get("/api/status", (req, res) => {
  res.json({
    app: "Anurag TV 2",
    status: "online",
    youtube: Boolean(YOUTUBE_API_KEY)
  });
});

// Signup
app.post("/api/signup", async (req, res) => {
  try {
    const { name, email, password } = req.body;

    if (!name || !email || !password || password.length < 8) {
      return res.status(400).json({
        error: "Name, email and password (minimum 8 characters) required"
      });
    }

    const { data, error } = await supabase.auth.signUp({
      email: String(email).trim().toLowerCase(),
      password,
      options: {
        data: { full_name: String(name).slice(0, 80) }
      }
    });

    if (error) throw error;

    if (!data.session) {
      return res.json({
        message: "Signup successful. Please verify your email to log in."
      });
    }

    const sb = userClient(data.session.access_token);

    const profile = await sb.from("profiles").upsert({
      id: data.user.id,
      full_name: String(name).slice(0, 80)
    });

    if (profile.error) throw profile.error;

    const channel = await sb.from("channels").upsert({
      user_id: data.user.id,
      channel_name: String(name).slice(0, 80)
    }, { onConflict: "user_id" });

    if (channel.error) throw channel.error;

    res.status(201).json({
      token: data.session.access_token,
      user: { id: data.user.id, name }
    });
  } catch (error) {
    fail(res, error);
  }
});

// Login
app.post("/api/login", async (req, res) => {
  try {
    const { email, password } = req.body;

    const { data, error } = await supabase.auth.signInWithPassword({
      email: String(email || "").trim().toLowerCase(),
      password: String(password || "")
    });

    if (error) throw error;

    res.json({
      token: data.session.access_token,
      user: {
        id: data.user.id,
        name: data.user.user_metadata?.full_name || "Creator"
      }
    });
  } catch {
    res.status(401).json({
      error: "Login failed. Check email and password."
    });
  }
});

// Current user
app.get("/api/me", auth, async (req, res) => {
  const { data, error } = await req.sb
    .from("profiles")
    .select("*")
    .eq("id", req.user.id)
    .maybeSingle();

  if (error) return fail(res, error);

  res.json({
    id: req.user.id,
    name: data?.full_name ||
      req.user.user_metadata?.full_name || "Creator",
    email: req.user.email
  });
});

// Upload video or short
app.post("/api/videos", auth, upload.single("video"), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: "Video file required" });
    }

    const sb = req.sb;
    const ext = path.extname(req.file.originalname).toLowerCase() || ".mp4";
    const filePath = `${req.user.id}/${crypto.randomUUID()}${ext}`;

    const { error: uploadError } = await sb.storage
      .from("videos")
      .upload(filePath, req.file.buffer, {
        contentType: req.file.mimetype,
        upsert: false
      });

    if (uploadError) throw uploadError;

    const { data, error } = await sb.from("videos").insert({
      user_id: req.user.id,
      title: String(req.body.title || "Untitled video").slice(0, 120),
      description: String(req.body.description || "").slice(0, 2000),
      video_url: filePath,
      video_type: req.body.video_type === "short" ? "short" : "video"
    }).select().single();

    if (error) {
      await sb.storage.from("videos").remove([filePath]);
      throw error;
    }

    const { data: signed } = await sb.storage
      .from("videos")
      .createSignedUrl(filePath, 3600);

    res.status(201).json({
      id: data.id,
      title: data.title,
      description: data.description,
      url: signed?.signedUrl,
      creator: req.user.user_metadata?.full_name || "Creator",
      views: data.views,
      video_type: data.video_type,
      source: "upload"
    });
  } catch (error) {
    fail(res, error);
  }
});

// Combined feed: uploaded videos + YouTube videos
app.get("/api/videos", async (req, res) => {
  try {
    const q = String(req.query.q || "").trim();

    let query = supabase.from("videos")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(50);

    if (q) query = query.ilike("title", `%${q}%`);

    const { data, error } = await query;
    if (error) throw error;

    const uploadedVideos = await Promise.all((data || []).map(async video => {
      const { data: signed } = await supabase.storage
        .from("videos")
        .createSignedUrl(video.video_url, 3600);

      const { data: profile } = await supabase
        .from("profiles")
        .select("full_name")
        .eq("id", video.user_id)
        .maybeSingle();

      return {
        id: video.id,
        title: video.title,
        description: video.description,
        url: signed?.signedUrl,
        creator: profile?.full_name || "Creator",
        views: video.views,
        video_type: video.video_type,
        source: "upload"
      };
    }));

    let youtubeVideos = [];

    try {
      youtubeVideos = await getYouTubeVideos(q);
    } catch (youtubeError) {
      console.error("YouTube feed unavailable:", youtubeError.message);
    }

    res.json([...uploadedVideos, ...youtubeVideos]);
  } catch (error) {
    fail(res, error);
  }
});

// Dedicated YouTube search
app.get("/api/youtube/search", async (req, res) => {
  try {
    const q = String(req.query.q || "").trim();

    if (!q) {
      return res.status(400).json({
        error: "Search text required"
      });
    }

    if (!YOUTUBE_API_KEY) {
      return res.status(503).json({
        error: "YouTube API key is not configured"
      });
    }

    const videos = await getYouTubeVideos(q);
    res.json(videos);
  } catch (error) {
    fail(res, error);
  }
});

// Video details and views
app.get("/api/videos/:id", async (req, res) => {
  try {
    const { data, error } = await supabase
      .from("videos")
      .select("*")
      .eq("id", req.params.id)
      .single();

    if (error) throw error;

    await supabase.from("videos")
      .update({ views: (data.views || 0) + 1 })
      .eq("id", data.id);

    const { data: signed } = await supabase.storage
      .from("videos")
      .createSignedUrl(data.video_url, 3600);

    res.json({ ...data, url: signed?.signedUrl });
  } catch {
    res.status(404).json({ error: "Video not found" });
  }
});

// Like / unlike
app.post("/api/videos/:id/like", auth, async (req, res) => {
  try {
    const sb = req.sb;
    const { data: existing, error } = await sb.from("likes")
      .select("id")
      .eq("video_id", req.params.id)
      .eq("user_id", req.user.id)
      .maybeSingle();

    if (error) throw error;

    if (existing) {
      const result = await sb.from("likes").delete().eq("id", existing.id);
      if (result.error) throw result.error;
    } else {
      const result = await sb.from("likes").insert({
        video_id: req.params.id,
        user_id: req.user.id
      });
      if (result.error) throw result.error;
    }

    const { count } = await sb.from("likes")
      .select("*", { count: "exact", head: true })
      .eq("video_id", req.params.id);

    res.json({ liked: !existing, likes: count || 0 });
  } catch (error) {
    fail(res, error);
  }
});

// Read comments
app.get("/api/videos/:id/comments", async (req, res) => {
  const { data, error } = await supabase.from("comments")
    .select("*")
    .eq("video_id", req.params.id)
    .order("created_at", { ascending: true });

  if (error) return fail(res, error);
  res.json(data);
});

// Add comment
app.post("/api/videos/:id/comments", auth, async (req, res) => {
  const message = String(req.body.message || "").trim();

  if (!message || message.length > 1000) {
    return res.status(400).json({
      error: "Comment must be 1–1000 characters"
    });
  }

  const { data, error } = await req.sb.from("comments").insert({
    video_id: req.params.id,
    user_id: req.user.id,
    comment: message
  }).select().single();

  if (error) return fail(res, error);
  res.status(201).json(data);
});

// Subscribe / unsubscribe
app.post("/api/channels/:userId/subscribe", auth, async (req, res) => {
  try {
    if (req.user.id === req.params.userId) {
      return res.status(400).json({
        error: "Cannot subscribe to yourself"
      });
    }

    const sb = req.sb;
    const { data: channel } = await sb.from("channels")
      .select("id")
      .eq("user_id", req.params.userId)
      .maybeSingle();

    if (!channel) {
      return res.status(404).json({ error: "Channel not found" });
    }

    const { data: existing, error } = await sb.from("subscriptions")
      .select("id")
      .eq("subscriber_id", req.user.id)
      .eq("channel_id", channel.id)
      .maybeSingle();

    if (error) throw error;

    if (existing) {
      const result = await sb.from("subscriptions")
        .delete().eq("id", existing.id);
      if (result.error) throw result.error;
    } else {
      const result = await sb.from("subscriptions").insert({
        subscriber_id: req.user.id,
        channel_id: channel.id
      });
      if (result.error) throw result.error;
    }

    const { count } = await sb.from("subscriptions")
      .select("*", { count: "exact", head: true })
      .eq("channel_id", channel.id);

    res.json({
      subscribed: !existing,
      subscribers: count || 0
    });
  } catch (error) {
    fail(res, error);
  }
});

// Channel page
app.get("/api/channels/:userId", async (req, res) => {
  try {
    const { data: channel, error } = await supabase.from("channels")
      .select("*")
      .eq("user_id", req.params.userId)
      .maybeSingle();

    if (error) throw error;
    if (!channel) {
      return res.status(404).json({ error: "Channel not found" });
    }

    const { data: videos, error: videoError } = await supabase.from("videos")
      .select("*")
      .eq("user_id", req.params.userId)
      .order("created_at", { ascending: false });

    if (videoError) throw videoError;

    const { count } = await supabase.from("subscriptions")
      .select("*", { count: "exact", head: true })
      .eq("channel_id", channel.id);

    res.json({
      channel,
      subscribers: count || 0,
      videos
    });
  } catch (error) {
    fail(res, error);
  }
});

app.get("/", (req, res) => {
  res.sendFile(path.join(root, "public", "index.html"));
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Anurag TV 2 running on port ${PORT}`);
});
