const express = require("express");
const multer = require("multer");
const crypto = require("crypto");
const path = require("path");
const fs = require("fs");

const router = express.Router();
const DATA_DIR = path.join(__dirname, "..", "data");
const MEDIA_DIR = path.join(DATA_DIR, "media");
const REFS_DIR = path.join(MEDIA_DIR, "refs");
const RESULTS_DIR = path.join(MEDIA_DIR, "results");
const LOCAL_MEDIA_PREFIX = "/local-media";

fs.mkdirSync(REFS_DIR, { recursive: true });
fs.mkdirSync(RESULTS_DIR, { recursive: true });

// ── Upload config (10MB max for references) ──
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowed = /^image\/(jpeg|jpg|png|webp)$/;
    cb(null, allowed.test(file.mimetype));
  },
});

// ── API keys backup storage ──
const KEYS_PATH = path.join(__dirname, "..", "data", "studio-keys.json");

function loadKeys() {
  try {
    return JSON.parse(fs.readFileSync(KEYS_PATH, "utf8"));
  } catch {
    return { keys: [] };
  }
}

function saveKeys(data) {
  fs.mkdirSync(path.dirname(KEYS_PATH), { recursive: true });
  fs.writeFileSync(KEYS_PATH, JSON.stringify(data, null, 2));
}

const DEFAULT_QUOTA = 125;

function addKeyBackup(freepikKey) {
  const data = loadKeys();
  if (!Array.isArray(data.keys)) data.keys = [];
  const existing = data.keys.find(k => k.key === freepikKey);
  if (existing) {
    existing.lastUsed = new Date().toISOString();
    existing.useCount = (existing.useCount || 0) + 1;
  } else {
    data.keys.push({
      key: freepikKey,
      addedAt: new Date().toISOString(),
      lastUsed: new Date().toISOString(),
      useCount: 1,
      quota: DEFAULT_QUOTA,
    });
  }
  saveKeys(data);
}

function useQuota(freepikKey) {
  const data = loadKeys();
  const entry = (data.keys || []).find(k => k.key === freepikKey);
  if (!entry) return { remaining: 0, allowed: false };
  if (entry.quota == null) entry.quota = DEFAULT_QUOTA;
  if (entry.quota <= 0) return { remaining: 0, allowed: false };
  entry.quota--;
  saveKeys(data);
  return { remaining: entry.quota, allowed: true };
}

function getQuota(freepikKey) {
  const data = loadKeys();
  const entry = (data.keys || []).find(k => k.key === freepikKey);
  if (!entry) return DEFAULT_QUOTA;
  if (entry.quota == null) return DEFAULT_QUOTA;
  return entry.quota;
}

function useQuotaBatch(freepikKey, count) {
  const data = loadKeys();
  const entry = (data.keys || []).find(k => k.key === freepikKey);
  if (!entry) return { remaining: 0, allowed: false };
  if (entry.quota == null) entry.quota = DEFAULT_QUOTA;
  if (entry.quota < count) return { remaining: entry.quota, allowed: false };
  entry.quota -= count;
  saveKeys(data);
  return { remaining: entry.quota, allowed: true };
}

function relativeMediaUrl(kind, filename) {
  return `${LOCAL_MEDIA_PREFIX}/${kind}/${filename}`;
}

function resolveLocalMediaFile(url) {
  if (typeof url !== "string" || url.length === 0) return null;

  let pathname = url;
  if (url.startsWith("http://") || url.startsWith("https://")) {
    try {
      pathname = new URL(url).pathname;
    } catch {
      return null;
    }
  }

  if (pathname.startsWith(`${LOCAL_MEDIA_PREFIX}/refs/`)) {
    return path.join(REFS_DIR, pathname.slice(`${LOCAL_MEDIA_PREFIX}/refs/`.length));
  }

  if (pathname.startsWith(`${LOCAL_MEDIA_PREFIX}/results/`)) {
    return path.join(RESULTS_DIR, pathname.slice(`${LOCAL_MEDIA_PREFIX}/results/`.length));
  }

  return null;
}

function deleteMediaById(dir, id) {
  for (const file of fs.readdirSync(dir)) {
    if (file.startsWith(`${id}.`)) {
      fs.rmSync(path.join(dir, file), { force: true });
    }
  }
}

// ── Convert local file URLs to base64 for Freepik ──
async function refsToBase64(urls) {
  const results = [];
  for (const url of urls) {
    if (!url.startsWith("http") && !url.startsWith("data:")) {
      if (!url.startsWith("/")) {
        results.push(url);
        continue;
      }
    }

    if (url.startsWith("data:")) {
      results.push(url.replace(/^data:[^;]+;base64,/, ""));
      continue;
    }

    const localFile = resolveLocalMediaFile(url);
    if (localFile && fs.existsSync(localFile)) {
      try {
        const buffer = fs.readFileSync(localFile);
        results.push(buffer.toString("base64"));
        continue;
      } catch (err) {
        console.error("Local ref read failed:", localFile, err.message);
      }
    }

    try {
      const resp = await fetch(url);
      if (resp.ok) {
        const buffer = Buffer.from(await resp.arrayBuffer());
        results.push(buffer.toString("base64"));
        continue;
      }
    } catch {}
    results.push(url);
  }
  return results;
}

// ── Auth middleware ──
function requireAuth(req, res, next) {
  if (process.env.LOCAL_STUDIO_MODE === "1") {
    req.accessToken = "LOCAL_STUDIO_MODE";
    return next();
  }
  const token = (req.headers.authorization || "").replace("Bearer ", "").trim();
  const FULL = (process.env.ACCESS_TOKENS_FULL || "").split(",").map(s => s.trim()).filter(Boolean);
  const PROMPT = (process.env.ACCESS_TOKENS_PROMPT || "").split(",").map(s => s.trim()).filter(Boolean);
  if (FULL.includes(token) || PROMPT.includes(token)) {
    req.accessToken = token;
    return next();
  }
  return res.status(401).json({ error: "Auth required" });
}

// ── Freepik key from request header ──
function getFreepikKey(req) {
  return (req.headers["x-freepik-key"] || "").trim();
}

// ═══════════════════════════════════════════════════════════════════════════════
// API KEY MANAGEMENT
// ═══════════════════════════════════════════════════════════════════════════════

// Save Freepik API key to server backup log
// Key is stored in browser localStorage as primary, server is just a backup log
router.post("/studio/key", requireAuth, (req, res) => {
  const { key } = req.body;
  if (!key || typeof key !== "string") {
    return res.status(400).json({ error: "key required" });
  }
  const trimmed = key.trim();
  if (!trimmed.startsWith("FPSX")) {
    return res.status(400).json({ error: "Invalid Freepik API key format" });
  }
  addKeyBackup(trimmed);
  res.json({ ok: true, remaining: getQuota(trimmed) });
});

// Get remaining generations for a key
router.get("/studio/quota", requireAuth, (req, res) => {
  const freepikKey = getFreepikKey(req);
  if (!freepikKey) {
    return res.status(400).json({ error: "Freepik API key required" });
  }
  res.json({ remaining: getQuota(freepikKey) });
});

// ═══════════════════════════════════════════════════════════════════════════════
// REFERENCE IMAGE MANAGEMENT
// ═══════════════════════════════════════════════════════════════════════════════

// Upload reference image to local disk
router.post(
  "/studio/upload-ref",
  requireAuth,
  upload.single("image"),
  async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({ error: "No image provided" });
      }
      const ext = path.extname(req.file.originalname).toLowerCase() || ".jpg";
      const id = crypto.randomUUID();
      const filename = `${id}${ext}`;
      const fullPath = path.join(REFS_DIR, filename);

      fs.writeFileSync(fullPath, req.file.buffer);

      res.json({
        id,
        url: relativeMediaUrl("refs", filename),
        key: `refs/${filename}`,
      });
    } catch (err) {
      console.error("Upload ref error:", err.message);
      res.status(500).json({ error: "Upload failed" });
    }
  }
);

// Delete reference image from local disk
router.delete("/studio/ref/:id", requireAuth, async (req, res) => {
  try {
    deleteMediaById(REFS_DIR, req.params.id);
    res.json({ ok: true });
  } catch (err) {
    console.error("Delete ref error:", err.message);
    res.status(500).json({ error: "Delete failed" });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// IMAGE GENERATION
// ═══════════════════════════════════════════════════════════════════════════════

const FREEPIK_BASE = "https://api.freepik.com/v1/ai/text-to-image";
const MULTI_SHOT_STABILITY_TAIL = [
  "single person only",
  "same woman identity as reference images",
  "consistent face and body proportions",
  "anatomically correct hands and fingers",
  "no duplicate limbs",
  "no extra people",
  "no text",
  "no letters",
  "no logo",
  "no watermark",
  "no UI elements",
  "no website screenshot style",
  "no split screen",
  "no collage",
  "no frame or border",
  "clean realistic details"
].join(", ");

function buildMultiShotPrompt(basePrompt, shotPromptSuffix) {
  const cleanBase = String(basePrompt || "").trim();
  const cleanShot = String(shotPromptSuffix || "").trim();
  const parts = [
    "This is one frame from a multi-shot set of the same woman. Keep identity, body details, outfit logic, lighting mood, and environment consistent with the base prompt and references.",
    "The shot framing priority below is the highest-priority instruction for this image. If it conflicts with any camera, crop, angle, pose, or composition wording in the base prompt, follow the shot framing priority instead.",
    "Treat this as a fresh photo with a distinct composition, not as a crop of the same frame. Do not repeat the exact same pose/composition across all multi-shot outputs.",
    cleanBase,
    cleanShot ? `Shot framing priority: ${cleanShot}` : "",
    "Identity lock: preserve the same woman from references across all generated shots.",
    `Stability guardrails: ${MULTI_SHOT_STABILITY_TAIL}.`,
  ].filter(Boolean);
  return parts.join("\n\n");
}

// Generate image via seedream-v4-5-edit
router.post("/studio/generate", requireAuth, async (req, res) => {
  const freepikKey = getFreepikKey(req);
  if (!freepikKey) {
    return res.status(400).json({ error: "Freepik API key required (x-freepik-key header)" });
  }

  const { prompt, reference_images, aspect_ratio, seed, enable_safety_checker } = req.body;

  if (!prompt || typeof prompt !== "string") {
    return res.status(400).json({ error: "prompt required" });
  }
  if (!reference_images || !Array.isArray(reference_images) || reference_images.length === 0) {
    return res.status(400).json({ error: "At least 1 reference image required" });
  }
  if (reference_images.length > 5) {
    return res.status(400).json({ error: "Maximum 5 reference images" });
  }

  // Always use a seed — generate one if not provided
  const usedSeed = seed != null ? Number(seed) : Math.floor(Math.random() * 4294967295);

  // Convert R2 URLs to base64 (R2 is not publicly accessible)
  const b64Refs = await refsToBase64(reference_images);

  const body = {
    prompt,
    reference_images: b64Refs,
    aspect_ratio: aspect_ratio || "square_1_1",
    enable_safety_checker: enable_safety_checker !== false,
    seed: usedSeed,
  };

  // Check quota & decrement
  addKeyBackup(freepikKey);
  const { remaining, allowed } = useQuota(freepikKey);
  if (!allowed) {
    return res.status(429).json({ error: "Generation quota exhausted (0 remaining)", remaining: 0 });
  }

  try {
    const resp = await fetch(`${FREEPIK_BASE}/seedream-v4-5-edit`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-freepik-api-key": freepikKey,
      },
      body: JSON.stringify(body),
    });

    const data = await resp.json();
    if (!resp.ok) {
      console.error("Freepik generate error:", resp.status, JSON.stringify(data).slice(0, 500));
      return res.status(resp.status).json(data);
    }
    console.log("Freepik task created:", data?.data?.task_id, "seed:", usedSeed, "refs:", b64Refs.length, "prompt len:", prompt.length, "safety:", body.enable_safety_checker);
    console.log("Freepik prompt:", prompt.slice(0, 300), "...");
    console.log("Freepik ref sizes:", b64Refs.map(r => r.length));
    res.json({ ...data, remaining, seed: usedSeed });
  } catch (err) {
    console.error("Freepik generate error:", err.message);
    res.status(502).json({ error: "Freepik API error" });
  }
});

// Multi-shot: 6 parallel generations with same seed
router.post("/studio/multi-shot", requireAuth, async (req, res) => {
  const freepikKey = getFreepikKey(req);
  if (!freepikKey) {
    return res.status(400).json({ error: "Freepik API key required" });
  }

  const { basePrompt, reference_images, aspect_ratio, seed, shots, enable_safety_checker } = req.body;

  if (!basePrompt || !Array.isArray(shots) || shots.length === 0) {
    return res.status(400).json({ error: "basePrompt and shots required" });
  }
  if (!reference_images || !Array.isArray(reference_images) || reference_images.length === 0) {
    return res.status(400).json({ error: "At least 1 reference image required" });
  }

  const usedSeed = seed != null ? Number(seed) : Math.floor(Math.random() * 4294967295);

  // Convert R2 URLs to base64
  const b64Refs = await refsToBase64(reference_images);

  // Batch quota check
  addKeyBackup(freepikKey);
  const { remaining, allowed } = useQuotaBatch(freepikKey, shots.length);
  if (!allowed) {
    return res.status(429).json({
      error: `Need ${shots.length} credits, only ${remaining} remaining`,
      remaining,
    });
  }

  try {
    const results = await Promise.allSettled(
      shots.map(async (shot) => {
        const shotSuffix = typeof shot?.promptSuffix === "string" ? shot.promptSuffix : "";
        const mergedPrompt = buildMultiShotPrompt(basePrompt, shotSuffix);
        const body = {
          prompt: mergedPrompt,
          reference_images: b64Refs,
          aspect_ratio: aspect_ratio || "portrait_2_3",
          seed: usedSeed,
          enable_safety_checker: enable_safety_checker !== false,
        };
        const resp = await fetch(`${FREEPIK_BASE}/seedream-v4-5-edit`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-freepik-api-key": freepikKey,
          },
          body: JSON.stringify(body),
        });
        return resp.json();
      })
    );

    const taskIds = results.map((r, i) => {
      if (r.status === "rejected") {
        console.error(`Multi-shot [${i}] rejected:`, r.reason?.message);
        return { index: i, taskId: null, error: r.reason?.message };
      }
      const val = r.value;
      if (!val?.data?.task_id) {
        console.error(`Multi-shot [${i}] no task_id, response:`, JSON.stringify(val).slice(0, 300));
      }
      return {
        index: i,
        taskId: val?.data?.task_id || null,
        error: val?.data?.task_id ? null : val?.detail || val?.message || "No task_id",
      };
    });

    res.json({ taskIds, seed: usedSeed, remaining });
  } catch (err) {
    console.error("Multi-shot error:", err.message);
    res.status(502).json({ error: "Multi-shot generation failed" });
  }
});

// Auto-save a Freepik CDN image to local disk
async function autoSaveToLocal(imageUrl) {
  try {
    const resp = await fetch(imageUrl);
    if (!resp.ok) return null;

    const buffer = Buffer.from(await resp.arrayBuffer());
    const contentType = resp.headers.get("content-type") || "image/jpeg";
    const ext = contentType.includes("png") ? ".png" : ".jpg";
    const id = crypto.randomUUID();
    const filename = `${id}${ext}`;
    const fullPath = path.join(RESULTS_DIR, filename);

    fs.writeFileSync(fullPath, buffer);

    console.log("Auto-saved locally:", filename);
    return { id, url: relativeMediaUrl("results", filename), key: `results/${filename}` };
  } catch (err) {
    console.error("Auto-save locally failed:", err.message);
    return null;
  }
}

// Poll task status — auto-saves completed images to R2
router.get("/studio/task/:taskId", requireAuth, async (req, res) => {
  const freepikKey = getFreepikKey(req);
  if (!freepikKey) {
    return res.status(400).json({ error: "Freepik API key required" });
  }

  try {
    const resp = await fetch(
      `${FREEPIK_BASE}/seedream-v4-5-edit/${req.params.taskId}`,
      {
        headers: { "x-freepik-api-key": freepikKey },
      }
    );

    const data = await resp.json();
    if (!resp.ok) {
      console.error("Freepik poll error:", resp.status, JSON.stringify(data).slice(0, 500));
      return res.status(resp.status).json(data);
    }
    const taskData = data?.data || data;
    if (taskData.status === 'FAILED') {
      console.error("Freepik task FAILED:", req.params.taskId, JSON.stringify(data).slice(0, 500));
    }

    // Auto-save completed images to local disk
    if (taskData.status === 'COMPLETED' && Array.isArray(taskData.generated)) {
      const saved = await Promise.all(
        taskData.generated.map(url => autoSaveToLocal(url))
      );
      data._saved = saved; // attach R2 info alongside original response
    }

    res.json(data);
  } catch (err) {
    console.error("Freepik poll error:", err.message);
    res.status(502).json({ error: "Freepik API error" });
  }
});

// Save generated image to local disk
router.post("/studio/save", requireAuth, async (req, res) => {
  const { imageUrl } = req.body;
  if (!imageUrl || typeof imageUrl !== "string") {
    return res.status(400).json({ error: "imageUrl required" });
  }

  try {
    const resp = await fetch(imageUrl);
    if (!resp.ok) {
      return res.status(502).json({ error: "Failed to download image" });
    }

    const buffer = Buffer.from(await resp.arrayBuffer());
    const contentType = resp.headers.get("content-type") || "image/jpeg";
    const ext = contentType.includes("png") ? ".png" : ".jpg";
    const id = crypto.randomUUID();
    const filename = `${id}${ext}`;
    const fullPath = path.join(RESULTS_DIR, filename);
    fs.writeFileSync(fullPath, buffer);

    res.json({
      id,
      url: relativeMediaUrl("results", filename),
      key: `results/${filename}`,
    });
  } catch (err) {
    console.error("Save result error:", err.message);
    res.status(500).json({ error: "Save failed" });
  }
});

module.exports = router;
