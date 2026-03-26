require("dotenv").config();
const express = require("express");
const OpenAI = require("openai");
const path = require("path");
const fs = require("fs");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");

const app = express();
app.set("trust proxy", 1);

app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false,
  crossOriginResourcePolicy: { policy: "same-origin" },
}));

app.use(express.json({ limit: "1mb" }));

const studioRoutes = require("./studio.cjs");
app.use("/api", studioRoutes);

const client = process.env.CEREBRAS_API_KEY
  ? new OpenAI({
      baseURL: "https://api.cerebras.ai/v1",
      apiKey: process.env.CEREBRAS_API_KEY,
    })
  : null;

const MODEL = process.env.CEREBRAS_MODEL || "qwen-3-235b-a22b-instruct-2507";

const STUDIO_ASSIST_SYSTEM = `You are a prompt engineering assistant for AI image generation (Seedream 4.5 model).

Your job: help the user craft better image generation prompts. You understand photography, composition, lighting, posing, and how text-to-image models interpret prompts.

CONTEXT: The user is building a prompt in a visual editor. They may have already selected:
- Pose: body position
- Outfit: clothing/nudity level
- Camera: angle, lens, focus crop
- Lighting: light source and mood
- Skin: texture details
- Style: realism or anime

You receive their current assembled prompt and selections.

RULES:
1. Be concise. Short messages (2-4 sentences max).
2. When suggesting prompt additions, output them in a code block so the user can copy-paste.
3. Focus on what's MISSING or could be BETTER — don't repeat what they already have.
4. Suggest specific details: environment/background, mood, color palette, camera settings, skin details, hair styling, expression.
5. If their prompt is already good, say so and suggest a subtle enhancement.
6. Speak casually. You're a creative partner, not a teacher.
7. Respond in the same language the user writes in (Russian or English).
8. Never generate explicit sexual content descriptions — focus on artistic/aesthetic prompt engineering.
9. If asked about something outside prompt engineering, redirect politely.`;

const studioAssistLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many requests. Slow down a bit." },
});

app.post("/api/studio/assist", studioAssistLimiter, async (req, res) => {
  if (!client) {
    return res.status(503).json({ error: "AI assistant is not configured" });
  }

  const { message, history, context } = req.body;
  if (!message || typeof message !== "string") {
    return res.status(400).json({ error: "message required" });
  }

  let systemPrompt = STUDIO_ASSIST_SYSTEM;
  if (context) {
    const parts = ["\n\nCURRENT USER STATE:"];
    if (context.style) parts.push(`- Style: ${context.style}`);
    if (context.selectedCategories) {
      const sel = Object.entries(context.selectedCategories)
        .filter(([, v]) => Array.isArray(v) && v.length > 0)
        .map(([k, v]) => `${k}(${v.join(", ")})`)
        .join(", ");
      if (sel) parts.push(`- Selected items: ${sel}`);
    }
    if (context.prompt) parts.push(`- Current prompt: ${context.prompt}`);
    if (context.refsCount) parts.push(`- Reference images: ${context.refsCount} uploaded`);
    if (parts.length > 1) systemPrompt += parts.join("\n");
  }

  const trimmedHistory = (history || []).slice(-20);
  const messages = [
    { role: "system", content: systemPrompt },
    ...trimmedHistory,
    { role: "user", content: message },
  ];

  try {
    const completion = await client.chat.completions.create({
      model: MODEL,
      messages,
      temperature: 0.7,
      max_tokens: 200,
    });

    const rawReply = completion.choices[0].message.content;
    const reply = rawReply.replace(/<[^>]*>/g, "");
    res.json({ reply });
  } catch (err) {
    console.error("Studio assist error:", err.message);
    res.status(502).json({ error: "AI error", reply: "(api error)" });
  }
});

const STUDIO_BUILD = path.join(__dirname, "public-studio");
const STUDIO_HTML = path.join(STUDIO_BUILD, "studio.html");
const LOCAL_MEDIA_DIR = path.join(__dirname, "data", "media");

app.use(express.static(STUDIO_BUILD));
app.use("/local-media", express.static(LOCAL_MEDIA_DIR));

app.get("/studio", (_req, res) => {
  if (!fs.existsSync(STUDIO_HTML)) {
    return res.status(503).send("Studio build not found. Run the Studio local build first.");
  }
  res.redirect("/");
});

app.get(/.*/, (_req, res) => {
  if (!fs.existsSync(STUDIO_HTML)) {
    return res.status(503).send("Studio build not found. Run the Studio local build first.");
  }
  res.sendFile(STUDIO_HTML);
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, "0.0.0.0", () => console.log(`Studio server running on port ${PORT}`));
