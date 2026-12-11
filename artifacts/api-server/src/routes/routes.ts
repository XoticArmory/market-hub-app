import type { Express } from "express";
import type { Server } from "http";
import { storage } from "../storage";
import { subscriptionSuccessUrl } from "../lib/subscription-return";
import { generateReportsForEvent } from "../services/market-report";
import { api, PRO_TIERS, VENDOR_CATEGORIES, EVENT_COST_CATEGORIES } from "../shared-routes";
import { z } from "zod";
import { setupAuth, registerAuthRoutes, isAuthenticated } from "../replit_integrations/auth";
import { authStorage } from "../replit_integrations/auth/storage";
import Stripe from "stripe";
import multer from "multer";
import path from "path";
import fs from "fs";
import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { pool } from "../db";
import { serveStatic } from "../static";

// ---------------------------------------------------------------------------
// DB circuit breaker — prevents Supabase connection-pool exhaustion from
// cascading into a permanent 15-second hang on every request.
//
// Behaviour:
//   CLOSED (normal)  → requests go through
//   OPEN   (tripped) → immediately return 503 for CIRCUIT_COOLDOWN_MS so
//                      existing pool connections finish and PgBouncer drains
//   HALF-OPEN        → one probe request goes through after the cooldown;
//                      if it succeeds the circuit closes, otherwise re-opens
// ---------------------------------------------------------------------------
const CIRCUIT_FAIL_THRESHOLD = 2;   // consecutive failures before opening
const CIRCUIT_COOLDOWN_MS    = 60_000; // 60 s open before half-open probe — gives PgBouncer room to drain

let _circuitFailures  = 0;
let _circuitOpenAt    = 0;

function circuitIsOpen(): boolean {
  if (_circuitFailures < CIRCUIT_FAIL_THRESHOLD) return false;
  if (Date.now() - _circuitOpenAt > CIRCUIT_COOLDOWN_MS) {
    // Enter half-open: allow one probe (reset counter so first call goes through)
    _circuitFailures = CIRCUIT_FAIL_THRESHOLD - 1;
    return false;
  }
  return true;
}
function circuitSuccess() { _circuitFailures = 0; }
function circuitFailure() {
  _circuitFailures++;
  _circuitOpenAt = Date.now();
}

const UPLOAD_BUCKET = "vendor-photos";
const DOC_BUCKET = "vendorgrid-documents";

const ALLOWED_DOC_TYPES = [
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "text/plain",
  "text/csv",
  "application/rtf",
];

function getStorageClient() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createSupabaseClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype.startsWith("image/")) cb(null, true);
    else cb(new Error("Only image files are allowed."));
  },
});

const docUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_DOC_TYPES.includes(file.mimetype) || file.mimetype.startsWith("image/")) cb(null, true);
    else cb(new Error("Unsupported file type. Please upload a PDF, Word, Excel, PowerPoint, or text file."));
  },
});

function tierToProfileType(_tier: string): string {
  return 'pro';
}

// Both legacy event_owner_pro and vendor_pro grant full Pro access.
function isPro(profile: any): boolean {
  if (!profile) return false;
  if (profile.isAdmin === true) return true;
  return (profile.subscriptionTier === 'vendor_pro' || profile.subscriptionTier === 'event_owner_pro')
    && profile.subscriptionStatus === 'active';
}

// Ownership unlocks the event-owner tools (connect, analytics) for a free
// user: a claimed/transferred market's owner gets full access to all tools
// for that event, even without Pro. Non-owners gain nothing from this.
async function ownsAnyEvent(userId: string): Promise<boolean> {
  const owned = await storage.getEventsByOwner(userId);
  return owned.length > 0;
}

// ZIP prefix -> state abbreviation (same ranges as the frontend's
// zip-to-state table, which the board's state filter uses). Shared by the
// locations sitemap and the /api/events/states endpoint so the two can
// never drift apart.
const ZIP_PREFIX_TO_STATE: [number, number, string][] = [
  [6, 9, "PR"], [10, 27, "MA"], [28, 29, "RI"], [30, 38, "NH"],
  [39, 49, "ME"], [50, 59, "VT"], [60, 69, "CT"], [70, 89, "NJ"],
  [100, 149, "NY"], [150, 196, "PA"], [197, 199, "DE"], [200, 205, "DC"],
  [206, 219, "MD"], [220, 246, "VA"], [247, 268, "WV"], [270, 289, "NC"],
  [290, 299, "SC"], [300, 319, "GA"], [320, 349, "FL"], [350, 369, "AL"],
  [370, 385, "TN"], [386, 397, "MS"], [400, 427, "KY"], [430, 459, "OH"],
  [460, 479, "IN"], [480, 499, "MI"], [500, 528, "IA"], [530, 549, "WI"],
  [550, 567, "MN"], [570, 577, "SD"], [580, 588, "ND"], [590, 599, "MT"],
  [600, 629, "IL"], [630, 658, "MO"], [660, 679, "KS"], [680, 693, "NE"],
  [700, 714, "LA"], [716, 729, "AR"], [730, 749, "OK"], [750, 799, "TX"],
  [800, 816, "CO"], [820, 831, "WY"], [832, 838, "ID"], [840, 847, "UT"],
  [850, 865, "AZ"], [870, 884, "NM"], [889, 898, "NV"], [900, 962, "CA"],
  [967, 968, "HI"], [970, 979, "OR"], [980, 994, "WA"], [995, 999, "AK"],
];

const US_STATE_NAMES: Record<string, string> = {
  AK: "Alaska", AL: "Alabama", AR: "Arkansas", AZ: "Arizona",
  CA: "California", CO: "Colorado", CT: "Connecticut",
  DC: "Washington D.C.", DE: "Delaware", FL: "Florida",
  GA: "Georgia", HI: "Hawaii", IA: "Iowa", ID: "Idaho",
  IL: "Illinois", IN: "Indiana", KS: "Kansas", KY: "Kentucky",
  LA: "Louisiana", MA: "Massachusetts", MD: "Maryland",
  ME: "Maine", MI: "Michigan", MN: "Minnesota", MO: "Missouri",
  MS: "Mississippi", MT: "Montana", NC: "North Carolina",
  ND: "North Dakota", NE: "Nebraska", NH: "New Hampshire",
  NJ: "New Jersey", NM: "New Mexico", NV: "Nevada",
  NY: "New York", OH: "Ohio", OK: "Oklahoma", OR: "Oregon",
  PA: "Pennsylvania", PR: "Puerto Rico", RI: "Rhode Island",
  SC: "South Carolina", SD: "South Dakota", TN: "Tennessee",
  TX: "Texas", UT: "Utah", VA: "Virginia", VT: "Vermont",
  WA: "Washington", WI: "Wisconsin", WV: "West Virginia",
  WY: "Wyoming",
};

function zipToStateAbbr(zip: string): string | null {
  const prefix = parseInt(zip.slice(0, 3), 10);
  if (isNaN(prefix)) return null;
  for (const [lo, hi, state] of ZIP_PREFIX_TO_STATE) {
    if (prefix >= lo && prefix <= hi) return state;
  }
  return null;
}

function slugify(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

function eventPinColor(creatorProfile: any): "admin" | "pro" | "default" {
  if (creatorProfile?.isAdmin === true) return "admin";
  if (isPro(creatorProfile)) return "pro";
  return "default";
}

const EVENT_DOCUMENT_VISIBILITIES = new Set(["public", "paid", "registered"]);

async function canAccessEventDocument(event: any, document: any, userId?: string): Promise<boolean> {
  if (document.visibility === "public") return true;
  if (!userId) return false;
  const profile = await storage.getUserProfile(userId);
  if (profile?.isAdmin || event.createdBy === userId) return true;
  if (document.visibility === "paid") return isPro(profile);
  if (document.visibility === "registered") {
    const registrations = await storage.getVendorRegistrations(event.id);
    return registrations.some((registration) =>
      registration.vendorId === userId &&
      registration.status !== "canceled" &&
      registration.status !== "rejected"
    );
  }
  return false;
}

async function visibleEventDocuments(event: any, userId?: string) {
  const docs = await storage.getEventDocuments(event.id);
  const allowed = await Promise.all(docs.map(async (doc) => (
    (await canAccessEventDocument(event, doc, userId))
      ? {
          id: doc.id,
          eventId: doc.eventId,
          title: doc.title,
          description: doc.description,
          fileName: doc.fileName,
          fileSize: doc.fileSize,
          fileType: doc.fileType,
          visibility: doc.visibility,
          createdAt: doc.createdAt,
          downloadUrl: `/api/events/${event.id}/documents/${doc.id}/download`,
        }
      : null
  )));
  return allowed.filter(Boolean);
}

function getStripe(): Stripe | null {
  if (!process.env.STRIPE_SECRET_KEY) return null;
  return new Stripe(process.env.STRIPE_SECRET_KEY, { apiVersion: '2024-12-18.acacia' as any });
}

function getHost(req: any): string {
  return `${req.protocol}://${req.hostname}`;
}

async function isAdminUser(userId: string): Promise<boolean> {
  const profile = await storage.getUserProfile(userId);
  return profile?.isAdmin === true;
}

// Ghost-market access: admins, the event owner, and users with a grant row.
// Everyone else must get a 404 (never a 403) so ghosts stay undiscoverable.
async function canAccessGhost(event: { id: number; createdBy: string }, userId: string | undefined | null): Promise<boolean> {
  if (!userId) return false;
  if (event.createdBy === userId) return true;
  if (await isAdminUser(userId)) return true;
  return storage.hasGhostAccess(event.id, userId);
}

async function enrichUser(userId: string) {
  const u = await authStorage.getUser(userId);
  return {
    name: u?.firstName ? `${u.firstName} ${u.lastName || ''}`.trim() : u?.email,
    avatar: u?.profileImageUrl,
    email: u?.email,
  };
}


export async function registerRoutes(httpServer: Server, app: Express): Promise<Server> {
  app.get("/health", (_req, res) => res.status(200).json({ status: "ok" }));
  app.get("/api/healthz", (_req, res) => res.status(200).json({ status: "ok" }));

  app.get("/api/login", (_req, res) => res.redirect("/auth"));
  app.get("/api/logout", (_req, res) => res.redirect("/"));
  app.get("/api/callback", (_req, res) => res.redirect("/auth"));

  // ---- Social / OG preview endpoint ----
  // Social crawlers (bots) can't execute JS so they always get the generic index.html.
  // This endpoint returns event-specific OG meta tags for bots and redirects humans
  // to the real /events/:id SPA route.
  const BOT_RE = /Twitterbot|facebookexternalhit|LinkedInBot|WhatsApp|Slackbot|TelegramBot|Discordbot|Pinterest|Snapchat|Googlebot|bingbot|AhrefsBot|SemrushBot/i;
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  app.get("/api/og/events/:id", async (req, res) => {
    const eventId = parseInt(req.params.id, 10);
    if (isNaN(eventId)) return res.redirect(302, "/");

    // Non-bot visitors get sent straight to the real SPA page
    if (!BOT_RE.test(req.headers["user-agent"] || "")) {
      return res.redirect(302, `/events/${eventId}`);
    }

    try {
      const event = await storage.getEvent(eventId);
      if (!event) return res.redirect(302, "/");

      const host = getHost(req);
      const canonicalUrl = `${host}/events/${eventId}`;
      const image = event.bannerUrl || `${host}/og-image.png`;
      const dateStr = event.date
        ? new Date(event.date).toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric" })
        : "";
      const description = esc([event.location, dateStr].filter(Boolean).join(" · "));
      const title = esc(event.title);

      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.setHeader("Cache-Control", "public, max-age=300");
      return res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${title} — VendorGrid</title>
  <meta name="description" content="${description}" />
  <meta property="og:type" content="website" />
  <meta property="og:url" content="${esc(canonicalUrl)}" />
  <meta property="og:title" content="${title}" />
  <meta property="og:description" content="${description}" />
  <meta property="og:image" content="${esc(image)}" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta property="og:site_name" content="VendorGrid" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${title}" />
  <meta name="twitter:description" content="${description}" />
  <meta name="twitter:image" content="${esc(image)}" />
  <meta http-equiv="refresh" content="0; url=${esc(canonicalUrl)}" />
</head>
<body>
  <script>window.location.replace(${JSON.stringify(canonicalUrl)});</script>
  <p>Redirecting to <a href="${esc(canonicalUrl)}">${title}</a>…</p>
</body>
</html>`);
    } catch {
      return res.redirect(302, "/");
    }
  });

  // Bot-intercept for the real event URL — social crawlers hit /events/:id directly.
  // The proxy routes /events/* to this Express server (higher-priority path than the
  // frontend's "/" catch-all), so both bots and regular users come here.
  app.get("/events/:id", async (req, res, next) => {
    const ua = req.headers["user-agent"] || "";
    const eventId = parseInt(req.params.id, 10);
    if (isNaN(eventId)) return next();

    if (BOT_RE.test(ua)) {
      // Social crawler — serve event-specific OG meta page
      try {
        const event = await storage.getEvent(eventId);
        if (!event) return next();
        const host = getHost(req);
        const canonicalUrl = `${host}/events/${eventId}`;
        const image = event.bannerUrl || `${host}/og-image.png`;
        const dateStr = event.date
          ? new Date(event.date).toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric" })
          : "";
        const description = esc([event.location, dateStr].filter(Boolean).join(" · "));
        const title = esc(event.title);
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.setHeader("Cache-Control", "public, max-age=300");
        return res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${title} — VendorGrid</title>
  <meta name="description" content="${description}" />
  <meta property="og:type" content="website" />
  <meta property="og:url" content="${esc(canonicalUrl)}" />
  <meta property="og:title" content="${title}" />
  <meta property="og:description" content="${description}" />
  <meta property="og:image" content="${esc(image)}" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta property="og:site_name" content="VendorGrid" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${title}" />
  <meta name="twitter:description" content="${description}" />
  <meta name="twitter:image" content="${esc(image)}" />
  <meta http-equiv="refresh" content="0; url=${esc(canonicalUrl)}" />
</head>
<body>
  <script>window.location.replace(${JSON.stringify(canonicalUrl)});</script>
  <p>Redirecting to <a href="${esc(canonicalUrl)}">${title}</a>…</p>
</body>
</html>`);
      } catch {
        return next();
      }
    } else {
      // Regular user — serve the frontend SPA so the React router can take over.
      // In dev the source index.html is two levels up; in production the built one
      // lives in artifacts/vendorgrid/dist/public relative to the monorepo root.
      try {
        const isDev = process.env.NODE_ENV !== "production";
        const indexPath = isDev
          ? path.resolve(process.cwd(), "..", "..", "artifacts", "vendorgrid", "index.html")
          : path.resolve(process.cwd(), "artifacts", "vendorgrid", "dist", "public", "index.html");
        const html = fs.readFileSync(indexPath, "utf-8");
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.setHeader("Cache-Control", "no-store");
        return res.send(html);
      } catch {
        return next();
      }
    }
  });

  await setupAuth(app);
  registerAuthRoutes(app);

  // ---- CONTACT US ----
  app.post('/api/contact', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const { subject, message } = req.body;
      if (!subject?.trim() || !message?.trim()) {
        return res.status(400).json({ message: "Subject and message are required." });
      }
      const adminUserId = await storage.getAdminUserId();
      if (!adminUserId) return res.status(500).json({ message: "No admin found." });
      const profile = await storage.getUserProfile(userId);
      const senderName = profile?.displayName || profile?.businessName || "A user";
      await storage.createNotification({
        userId: adminUserId,
        fromUserId: userId,
        type: 'contact',
        title: `Contact Us: ${subject.trim()}`,
        message: `${senderName}: ${message.trim()}`,
      });
      res.json({ success: true });
    } catch (e: any) {
      res.status(500).json({ message: e.message || "Failed to send." });
    }
  });

  // ---- ANONYMOUS EVENT CLICK TRACKING (public, no auth required) ----
  app.post('/api/track/event-click', async (req, res) => {
    try {
      const { eventId, sessionId } = req.body;
      if (!eventId || !sessionId || typeof eventId !== 'number' || typeof sessionId !== 'string') {
        return res.status(400).json({ message: "eventId and sessionId required" });
      }
      await storage.recordAnonymousClick(eventId, sessionId);
      res.json({ ok: true });
    } catch {
      res.json({ ok: true }); // silently succeed even on error
    }
  });

  app.get('/api/admin/anonymous-clicks', isAuthenticated, async (req: any, res) => {
    if (!(await isAdminUser(req.user.claims.sub))) return res.status(403).json({ message: "Forbidden" });
    const stats = await storage.getAnonymousClickStats();
    res.json(stats);
  });

  // ---- RETURNING-USER PAGE-OPEN TRACKING (signed-in users only) ----
  app.post('/api/track/page-open', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      if (await isAdminUser(userId)) return res.json({ ok: true }); // admins are never counted
      await storage.recordUserPageOpen(userId);
      return res.json({ ok: true });
    } catch {
      return res.json({ ok: true }); // silently succeed even on error
    }
  });

  // ---- APP-INSTALL TRACKING (public, no auth required) ----
  app.post('/api/track/app-install', async (req, res) => {
    try {
      await storage.recordAppInstall();
      res.json({ ok: true });
    } catch {
      res.json({ ok: true }); // silently succeed even on error
    }
  });

  app.get('/api/admin/returning-users', isAuthenticated, async (req: any, res) => {
    if (!(await isAdminUser(req.user.claims.sub))) return res.status(403).json({ message: "Forbidden" });
    const stats = await storage.getReturningUserStats();
    return res.json(stats);
  });

  app.get('/api/admin/app-installs', isAuthenticated, async (req: any, res) => {
    if (!(await isAdminUser(req.user.claims.sub))) return res.status(403).json({ message: "Forbidden" });
    const stats = await storage.getAppInstallStats();
    return res.json(stats);
  });

  // ---- ENSURE SUPABASE STORAGE BUCKETS EXIST ----
  (async () => {
    const supabase = getStorageClient();
    if (!supabase) return;
    const { data: buckets } = await supabase.storage.listBuckets();
    for (const bucket of [UPLOAD_BUCKET, DOC_BUCKET]) {
      const exists = buckets?.some((b: any) => b.name === bucket);
      if (!exists) {
        const { error } = await supabase.storage.createBucket(bucket, { public: true });
        if (error) console.error(`Failed to create storage bucket ${bucket}:`, error.message);
        else console.log(`Created Supabase Storage bucket: ${bucket}`);
      }
    }
  })();

  // ---- DOCUMENT ROUTES ----
  app.get("/api/documents", isAuthenticated, async (_req, res) => {
    try {
      const docs = await storage.getDocuments();
      res.json(docs);
    } catch (e: any) { res.status(500).json({ message: e.message }); }
  });

  app.post("/api/documents", isAuthenticated, docUpload.single("file"), async (req: any, res) => {
    try {
      if (!(await isAdminUser(req.user.claims.sub))) return res.status(403).json({ message: "Forbidden" });
      if (!req.file) return res.status(400).json({ message: "No file uploaded." });
      const supabase = getStorageClient();
      if (!supabase) return res.status(500).json({ message: "Storage not configured." });

      const ext = path.extname(req.file.originalname).toLowerCase();
      const filename = `${Date.now()}-${Math.random().toString(36).slice(2)}${ext}`;
      const { error } = await supabase.storage
        .from(DOC_BUCKET)
        .upload(filename, req.file.buffer, { contentType: req.file.mimetype, upsert: false });
      if (error) return res.status(500).json({ message: error.message });

      const { data } = supabase.storage.from(DOC_BUCKET).getPublicUrl(filename);
      const doc = await storage.createDocument({
        title: (req.body.title || req.file.originalname).trim(),
        description: req.body.description?.trim() || null,
        category: req.body.category?.trim() || null,
        fileUrl: data.publicUrl,
        fileName: req.file.originalname,
        fileSize: req.file.size,
        fileType: req.file.mimetype,
        uploadedBy: req.user.claims.sub,
      });
      res.json(doc);
    } catch (e: any) { res.status(500).json({ message: e.message }); }
  });

  app.delete("/api/documents/:id", isAuthenticated, async (req: any, res) => {
    try {
      if (!(await isAdminUser(req.user.claims.sub))) return res.status(403).json({ message: "Forbidden" });
      await storage.deleteDocument(parseInt(req.params.id));
      res.json({ ok: true });
    } catch (e: any) { res.status(500).json({ message: e.message }); }
  });

  // ---- EVENT DOCUMENT ROUTES ----
  app.get("/api/events/:eventId/documents", async (req: any, res) => {
    const eventId = Number(req.params.eventId);
    const event = await storage.getEvent(eventId);
    if (!event) return res.status(404).json({ message: "Event not found." });
    if (event.status === 'ghost' && !(await canAccessGhost(event, req.user?.claims?.sub))) return res.status(404).json({ message: "Event not found." });
    res.json(await visibleEventDocuments(event, req.user?.claims?.sub));
  });

  app.post("/api/events/:eventId/documents", isAuthenticated, docUpload.single("file"), async (req: any, res) => {
    const eventId = Number(req.params.eventId);
    const userId = req.user.claims.sub;
    const event = await storage.getEvent(eventId);
    if (!event) return res.status(404).json({ message: "Event not found." });
    const profile = await storage.getUserProfile(userId);
    if (event.createdBy !== userId && !profile?.isAdmin) return res.status(403).json({ message: "Only the event owner can attach documents." });
    if (!req.file) return res.status(400).json({ message: "Choose a document to upload." });
    const visibility = String(req.body.visibility || "public");
    if (!EVENT_DOCUMENT_VISIBILITIES.has(visibility)) return res.status(400).json({ message: "Invalid document visibility." });
    const supabase = getStorageClient();
    if (!supabase) return res.status(500).json({ message: "Storage not configured." });

    const ext = path.extname(req.file.originalname).toLowerCase();
    const storagePath = `event-documents/${eventId}/${Date.now()}-${Math.random().toString(36).slice(2)}${ext}`;
    const { error } = await supabase.storage.from(DOC_BUCKET)
      .upload(storagePath, req.file.buffer, { contentType: req.file.mimetype, upsert: false });
    if (error) return res.status(500).json({ message: error.message });

    try {
      const doc = await storage.createEventDocument({
        eventId,
        title: String(req.body.title || req.file.originalname).trim(),
        description: String(req.body.description || "").trim() || null,
        fileName: req.file.originalname,
        fileSize: req.file.size,
        fileType: req.file.mimetype,
        storagePath,
        visibility,
        uploadedBy: userId,
      });
      res.status(201).json({
        ...doc,
        storagePath: undefined,
        downloadUrl: `/api/events/${eventId}/documents/${doc.id}/download`,
      });
    } catch (error) {
      await supabase.storage.from(DOC_BUCKET).remove([storagePath]);
      throw error;
    }
  });

  app.get("/api/events/:eventId/documents/:documentId/download", async (req: any, res) => {
    const eventId = Number(req.params.eventId);
    const documentId = Number(req.params.documentId);
    const [event, document] = await Promise.all([
      storage.getEvent(eventId),
      storage.getEventDocument(documentId),
    ]);
    if (!event || !document || document.eventId !== eventId) return res.status(404).json({ message: "Document not found." });
    if (!(await canAccessEventDocument(event, document, req.user?.claims?.sub))) {
      return res.status(403).json({ message: "You do not have access to this document." });
    }
    const supabase = getStorageClient();
    if (!supabase) return res.status(500).json({ message: "Storage not configured." });
    const { data, error } = await supabase.storage.from(DOC_BUCKET).download(document.storagePath);
    if (error || !data) return res.status(404).json({ message: "Document file not found." });
    const buffer = Buffer.from(await data.arrayBuffer());
    res.setHeader("Content-Type", document.fileType || "application/octet-stream");
    res.setHeader("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(document.fileName)}`);
    res.setHeader("Cache-Control", "private, no-store");
    res.send(buffer);
  });

  app.delete("/api/events/:eventId/documents/:documentId", isAuthenticated, async (req: any, res) => {
    const eventId = Number(req.params.eventId);
    const documentId = Number(req.params.documentId);
    const userId = req.user.claims.sub;
    const [event, document, profile] = await Promise.all([
      storage.getEvent(eventId),
      storage.getEventDocument(documentId),
      storage.getUserProfile(userId),
    ]);
    if (!event || !document || document.eventId !== eventId) return res.status(404).json({ message: "Document not found." });
    if (event.createdBy !== userId && !profile?.isAdmin) return res.status(403).json({ message: "Only the event owner can remove documents." });
    const supabase = getStorageClient();
    if (supabase) await supabase.storage.from(DOC_BUCKET).remove([document.storagePath]);
    await storage.deleteEventDocument(documentId);
    res.json({ ok: true });
  });

  // ---- USER FILE FOLDER ROUTES (Pro only) ----
  async function requirePro(req: any, res: any): Promise<boolean> {
    const profile = await storage.getUserProfile(req.user.claims.sub);
    if (!profile) { res.status(403).json({ message: "Profile not found." }); return false; }
    const isAdmin = profile.isAdmin;
    const isPro = isAdmin || (profile.subscriptionStatus === "active" && profile.subscriptionTier !== "free");
    if (!isPro) { res.status(403).json({ message: "VendorGrid Pro required." }); return false; }
    return true;
  }

  app.get("/api/my-files", isAuthenticated, async (req: any, res) => {
    try {
      if (!(await requirePro(req, res))) return;
      const files = await storage.getUserFiles(req.user.claims.sub);
      res.json(files);
    } catch (e: any) { res.status(500).json({ message: e.message }); }
  });

  app.post("/api/my-files", isAuthenticated, docUpload.single("file"), async (req: any, res) => {
    try {
      if (!(await requirePro(req, res))) return;
      if (!req.file) return res.status(400).json({ message: "No file uploaded." });
      const supabase = getStorageClient();
      if (!supabase) return res.status(500).json({ message: "Storage not configured." });

      const userId = req.user.claims.sub;
      const ext = path.extname(req.file.originalname).toLowerCase();
      const filename = `user-files/${userId}/${Date.now()}-${Math.random().toString(36).slice(2)}${ext}`;
      const { error } = await supabase.storage
        .from(DOC_BUCKET)
        .upload(filename, req.file.buffer, { contentType: req.file.mimetype, upsert: false });
      if (error) return res.status(500).json({ message: error.message });

      const { data } = supabase.storage.from(DOC_BUCKET).getPublicUrl(filename);
      const file = await storage.createUserFile({
        userId,
        title: (req.body.title || req.file.originalname).trim(),
        fileUrl: data.publicUrl,
        fileName: req.file.originalname,
        fileSize: req.file.size,
        fileType: req.file.mimetype,
        storagePath: filename,
      });
      res.json(file);
    } catch (e: any) { res.status(500).json({ message: e.message }); }
  });

  app.delete("/api/my-files/:id", isAuthenticated, async (req: any, res) => {
    try {
      if (!(await requirePro(req, res))) return;
      const userId = req.user.claims.sub;
      const id = parseInt(req.params.id);
      const file = await storage.getUserFile(id, userId);
      if (!file) return res.status(404).json({ message: "File not found." });

      const supabase = getStorageClient();
      if (supabase && file.storagePath) {
        await supabase.storage.from(DOC_BUCKET).remove([file.storagePath]);
      }
      await storage.deleteUserFile(id, userId);
      res.json({ ok: true });
    } catch (e: any) { res.status(500).json({ message: e.message }); }
  });

  // ---- FILE UPLOAD ----
  app.post("/api/upload", isAuthenticated, upload.single("file"), async (req: any, res) => {
    if (!req.file) return res.status(400).json({ message: "No file uploaded." });
    const supabase = getStorageClient();
    if (!supabase) return res.status(500).json({ message: "Storage not configured." });
    const ext = path.extname(req.file.originalname).toLowerCase() || ".jpg";
    const filename = `${Date.now()}-${Math.random().toString(36).slice(2)}${ext}`;
    const { error } = await supabase.storage
      .from(UPLOAD_BUCKET)
      .upload(filename, req.file.buffer, { contentType: req.file.mimetype, upsert: false });
    if (error) {
      console.error("Supabase storage upload error:", error);
      return res.status(500).json({ message: error.message });
    }
    const { data } = supabase.storage.from(UPLOAD_BUCKET).getPublicUrl(filename);
    res.json({ url: data.publicUrl });
  });

  // ---- FEEDBACK ROUTE ----
  app.post('/api/feedback', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const { subject, message } = req.body;
    if (!subject?.trim() || !message?.trim()) {
      return res.status(400).json({ message: "Subject and message are required." });
    }
    const senderInfo = await enrichUser(userId);
    const allProfiles = await storage.getAllUserProfiles();
    const adminProfiles = allProfiles.filter(p => p.isAdmin === true);
    await Promise.all(adminProfiles.map(p =>
      storage.createNotification({
        userId: p.userId,
        fromUserId: userId,
        type: 'feedback',
        title: `💡 Suggestion: ${subject.trim()}`,
        message: `From ${senderInfo.name || senderInfo.email || 'a user'}: ${message.trim()}`,
      })
    ));
    res.json({ success: true });
  });

  // ---- PROFILE ROUTES ----
  app.get(api.profile.get.path, isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const profile = await storage.getUserProfile(userId);
    const user = await authStorage.getUser(userId);
    const attendance = await storage.getUserAttendance(userId);
    const unreadCount = await storage.getUnreadCount(userId);
    res.json({ profile, user, attendance, unreadCount });
  });

  app.get(api.profile.getById.path, async (req: any, res) => {
    const { userId } = req.params;
    const profile = await storage.getUserProfile(userId);
    const user = await authStorage.getUser(userId);
    if (!profile && !user) return res.status(404).json({ message: "Profile not found" });
    const attendance = await storage.getUserAttendance(userId);
    const viewerUserId = req.user?.claims?.sub;
    if (viewerUserId && viewerUserId !== userId) {
      storage.recordProfileView(userId, viewerUserId).catch(() => {});
    }
    res.json({ profile, user, attendance });
  });

  app.post(api.profile.upsert.path, isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const input = api.profile.upsert.input.parse(req.body);
      // Category is a closed list (setup + profile dropdowns only offer these);
      // reject anything else rather than storing free text.
      if (input.category !== undefined && input.category !== null &&
        !(VENDOR_CATEGORIES as readonly string[]).includes(input.category)) {
        return res.status(400).json({ message: "Invalid category." });
      }
      const existing = await storage.getUserProfile(userId);
      const isAdmin = existing?.isAdmin === true;
      // Vendor profile type requires an active Vendor Pro subscription
      if (input.profileType === 'vendor') {
        const isVendorPro = isPro(existing);
        if (!isAdmin && !isVendorPro) {
          return res.status(403).json({ message: "Vendor Pro subscription required to use a vendor account." });
        }
      }
      const isNewProfile = !existing;
      const profile = await storage.upsertUserProfile(userId, input);
      if (isNewProfile && !isAdmin) sendWelcomeLetterIfEnabled(userId, 'free');
      res.json(profile);
    } catch (e) {
      if (e instanceof z.ZodError) return res.status(400).json({ message: e.errors[0].message });
      throw e;
    }
  });

  app.patch('/api/profile/notification-areas', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const profile = await storage.getUserProfile(userId);
    const isAdmin = profile?.isAdmin === true;
    const isVendorPro = isPro(profile);
    if (!isAdmin && !isVendorPro) return res.status(403).json({ message: "Vendor Pro required" });
    const { notificationAreaCodes } = req.body;
    if (!Array.isArray(notificationAreaCodes)) return res.status(400).json({ message: "notificationAreaCodes must be an array" });
    const cleaned = notificationAreaCodes.map((c: string) => String(c).trim()).filter(Boolean).slice(0, 10);
    const updated = await storage.upsertUserProfile(userId, { notificationAreaCodes: cleaned });
    res.json(updated);
  });

  app.post(api.profile.completeOnboarding.path, isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    await storage.completeOnboarding(userId);
    res.json({ success: true });
  });

  // ---- EVENT ROUTES ----
  app.get(api.events.list.path, async (req: any, res) => {
    // Circuit breaker: if Supabase was recently unreachable, return 503
    // immediately so pool slots can drain rather than piling up 15-s hangs.
    if (circuitIsOpen()) {
      return res.status(503).json({ message: "Database temporarily unavailable — retrying shortly" });
    }

    const areaCode = req.query.areaCode as string | undefined;
    let allEvents: Awaited<ReturnType<typeof storage.getEvents>>;
    try {
      // Hard 5-second timeout so failures register quickly (not after 15s)
      // allowing the circuit to trip before pool slots are all exhausted.
      const dbTimeout = new Promise<never>((_, reject) =>
        setTimeout(() => {
          const err = new Error("DB connection timeout") as any;
          err.code = "ETIMEOUT";
          reject(err);
        }, 5_000)
      );
      allEvents = await Promise.race([storage.getEvents(areaCode), dbTimeout]);
      circuitSuccess();
    } catch (err: any) {
      circuitFailure();
      // Log the real DB error (not just our timeout wrapper) so we can diagnose
      req.log.warn({ errCode: err.code, errMsg: err.message }, "events DB error — circuit recorded");
      if (err.code === "ETIMEOUT" || err.code === "ECHECKOUTTIMEOUT" || err.code === "XX000") {
        return res.status(503).json({ message: "Database temporarily unavailable — please refresh in a moment" });
      }
      throw err;
    }
    if (allEvents.length === 0) return res.json([]);

    const eventIds = allEvents.map(e => e.id);
    const creatorIds = [...new Set(allEvents.map(e => e.createdBy))];

    // 6 bulk queries total regardless of event count (was N*4 queries)
    const [allExtraDates, allAttendance, allProfiles, allCreators, approvedRegCounts] = await Promise.all([
      storage.getBulkEventDates(eventIds),
      storage.getBulkEventAttendance(eventIds),
      storage.getBulkUserProfiles(creatorIds),
      authStorage.getUsers(creatorIds),
      storage.getBulkApprovedRegistrationCounts(eventIds),
    ]);

    let userAttendance: import('@workspace/db').EventAttendance[] = [];
    if (req.user?.claims?.sub) {
      userAttendance = await storage.getUserStatusForAllEvents(req.user.claims.sub, eventIds);
    }

    // Build lookup maps for O(1) access
    const extraDatesMap = new Map<number, typeof allExtraDates>();
    for (const d of allExtraDates) {
      if (!extraDatesMap.has(d.eventId)) extraDatesMap.set(d.eventId, []);
      extraDatesMap.get(d.eventId)!.push(d);
    }
    const attendingCountMap = new Map<number, number>();
    const interestedCountMap = new Map<number, number>();
    for (const a of allAttendance) {
      if (a.status === 'attending') attendingCountMap.set(a.eventId, (attendingCountMap.get(a.eventId) ?? 0) + 1);
      if (a.status === 'interested') interestedCountMap.set(a.eventId, (interestedCountMap.get(a.eventId) ?? 0) + 1);
    }
    const profileMap = new Map(allProfiles.map(p => [p.userId, p]));
    const creatorMap = new Map(allCreators.map(u => [u.id, u]));
    const userAttendanceMap = new Map(userAttendance.map(a => [a.eventId, a.status]));

    const enriched = allEvents.map(e => {
      const creator = creatorMap.get(e.createdBy);
      const creatorProfile = profileMap.get(e.createdBy);
      const isFeatured = isPro(creatorProfile);
      const { registrationCode: _rc, ...eventPublic } = e;
      return {
        ...eventPublic,
        creatorName: creator?.firstName ? `${creator.firstName} ${creator.lastName ?? ''}`.trim() : creator?.email,
        creatorTier: creatorProfile?.subscriptionTier,
        creatorWebsiteUrl: isFeatured ? (creatorProfile?.websiteUrl ?? null) : null,
        extraDates: extraDatesMap.get(e.id) ?? [],
        attendingCount: attendingCountMap.get(e.id) ?? 0,
        interestedCount: interestedCountMap.get(e.id) ?? 0,
        vendorSpacesUsed: approvedRegCounts.get(e.id) ?? 0,
        userStatus: userAttendanceMap.get(e.id) ?? null,
        isFeatured,
        pinColor: eventPinColor(creatorProfile),
      };
    });

    // Sort: featured (pro) events first, then by date
    enriched.sort((a, b) => {
      if (a.isFeatured && !b.isFeatured) return -1;
      if (!a.isFeatured && b.isFeatured) return 1;
      return new Date(b.createdAt!).getTime() - new Date(a.createdAt!).getTime();
    });
    res.json(enriched);
  });

  // ---- Event states for the sidebar Browse-by-state dropdown ----
  // States with at least one upcoming published event, with counts, so
  // the sidebar lists exactly the states that have events — a new state
  // appears here as soon as its first event is published, with no code
  // change. Uses storage.getEvents(), so the same board rules apply
  // (upcoming date, no drafts/ghosts, recently-cancelled grace period).
  // Public, no auth. 5-minute cache matches the sidebar's staleTime.
  // Registered before /api/events/:id so "states" isn't captured as an id.
  app.get(api.events.states.path, async (req: any, res) => {
    if (circuitIsOpen()) {
      return res.status(503).json({ message: "Database temporarily unavailable — retrying shortly" });
    }
    try {
      const dbTimeout = new Promise<never>((_, reject) =>
        setTimeout(() => {
          const err = new Error("DB connection timeout") as any;
          err.code = "ETIMEOUT";
          reject(err);
        }, 5_000)
      );
      const events = await Promise.race([storage.getEvents(), dbTimeout]);
      circuitSuccess();
      const counts = new Map<string, number>();
      for (const e of events) {
        let abbr: string | null = null;
        if (e.areaCode) abbr = zipToStateAbbr(e.areaCode);
        if (!abbr && typeof e.location === "string") {
          // Events published without a ZIP still carry the state in the
          // venue address ("Billings, MT") — count them under that state
          // instead of dropping them from the sidebar counts.
          const m = e.location.match(/,\s*([A-Z]{2})(?:\s+\d{5})?\s*$/);
          if (m && US_STATE_NAMES[m[1]]) abbr = m[1];
        }
        if (!abbr) continue;
        counts.set(abbr, (counts.get(abbr) ?? 0) + 1);
      }
      const states = [...counts.entries()]
        .map(([abbr, count]) => ({ abbr, name: US_STATE_NAMES[abbr], slug: slugify(US_STATE_NAMES[abbr]), count }))
        .sort((a, b) => a.name.localeCompare(b.name));
      res.setHeader("Cache-Control", "public, max-age=300");
      return res.json(states);
    } catch (err: any) {
      circuitFailure();
      req.log.warn({ errCode: err.code, errMsg: err.message }, "event states DB error — circuit recorded");
      return res.status(503).json({ message: "Database temporarily unavailable — please refresh in a moment" });
    }
  });

  app.get(api.events.get.path, async (req: any, res) => {
    const eventId = Number(req.params.id);
    const event = await storage.getEvent(eventId);
    if (!event) return res.status(404).json({ message: "Event not found" });
    if (event.status === 'draft') {
      const requesterId = req.user?.claims?.sub;
      const requesterProfile = requesterId ? await storage.getUserProfile(requesterId) : null;
      if (!requesterProfile?.isAdmin) return res.status(404).json({ message: "Event not found" });
    }
    if (event.status === 'ghost') {
      const requesterId = req.user?.claims?.sub;
      if (!(await canAccessGhost(event, requesterId))) return res.status(404).json({ message: "Event not found" });
    }
    const creator = await enrichUser(event.createdBy);
    const creatorProfile = await storage.getUserProfile(event.createdBy);
    const pinColor = eventPinColor(creatorProfile);
    const attendance = await storage.getEventAttendance(eventId);
    const extraDates = await storage.getEventDates(eventId);
    const attendingCount = attendance.filter(a => a.status === 'attending').length;
    const interestedCount = attendance.filter(a => a.status === 'interested').length;
    let userStatus: string | null = null;
    if (req.user) {
      userStatus = await storage.getUserStatusForEvent(eventId, req.user.claims?.sub);
    }
    const posts = await storage.getVendorPosts(eventId);
    const vendorAttendees = await Promise.all(posts.map(async (p) => {
      const u = await enrichUser(p.vendorId);
      const vp = await storage.getUserProfile(p.vendorId);
      return { ...p, vendorName: vp?.businessName || u.name, vendorAvatar: u.avatar };
    }));
    const registrations = await storage.getVendorRegistrations(eventId);
    // Derive spaces_used from actual approved/paid registrations to keep the counter accurate
    const approvedCount = registrations.filter(r => r.status === 'approved' || r.status === 'paid').length;
    const isFeatured = isPro(creatorProfile);
    const creatorWebsiteUrl = isFeatured ? (creatorProfile?.websiteUrl || null) : null;
    const requesterId = req.user?.claims?.sub;
    const requesterProfile = await storage.getUserProfile(requesterId || '');
    const isRequesterAdmin = requesterProfile?.isAdmin === true;
    // Only Pro accounts (or admins) who own this event can see the registration code
    const canSeeCode = isRequesterAdmin || (requesterId === event.createdBy && (isPro(requesterProfile) || isRequesterAdmin));
    const { registrationCode: rawCode, ...eventWithoutCode } = event;
    const responseEvent = canSeeCode ? { ...event } : { ...eventWithoutCode };
    const eventDocuments = await visibleEventDocuments(event, requesterId);
    // Applicant privacy (Fix 17): the public payload never carries other
    // vendors' identities or payment data. Owners/admins see everything;
    // everyone else sees only their own record, plus taken spots reduced
    // to spotId + 'approved' (the page needs that to mark spots
    // unavailable — the paid/approved distinction is not public). The
    // vendor-attendee list is public only when the organizer opted in.
    const isOwnerOrAdmin = isRequesterAdmin || requesterId === event.createdBy;
    const publicRegistrations = isOwnerOrAdmin
      ? registrations
      : registrations.flatMap((r: any) =>
          r.vendorId === requesterId
            ? [r]
            : (r.status === 'paid' || r.status === 'approved')
              ? [{ spotId: r.spotId, status: 'approved' }]
              : []);
    const publicAttendees = (isOwnerOrAdmin || (event as any).showApplicantsPublic === true) ? vendorAttendees : [];
    res.json({ ...responseEvent, vendorSpacesUsed: approvedCount, creatorName: creator.name, creatorTier: creatorProfile?.subscriptionTier, creatorWebsiteUrl, extraDates, attendingCount, interestedCount, userStatus, vendorAttendees: publicAttendees, registrations: publicRegistrations, isFeatured, pinColor, documents: eventDocuments });
  });

  app.post(api.events.create.path, isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const profile = await storage.getUserProfile(userId);
      const isAdmin = profile?.isAdmin === true;
      if (!isAdmin && !isPro(profile)) {
        return res.status(403).json({ message: "Pro subscription required to create events." });
      }
      const input = api.events.create.input.parse(req.body);
      const { extraDates, notifyMessage, endTime, ...eventData } = input;
      const created = await storage.createEvent({
        ...eventData,
        date: new Date(eventData.date as any),
        endTime: endTime ? new Date(endTime) : null,
        createdBy: userId,
      });
      if (extraDates && extraDates.length > 0) {
        for (const d of extraDates) {
          await storage.createEventDate({
            eventId: created.id,
            date: new Date(d.date),
            endTime: d.endTime ? new Date(d.endTime) : null,
          });
        }
      }
      // Send new-event notifications to opted-in users in the event's area code
      if (notifyMessage?.trim() && created.areaCode) {
        try {
          const recipients = await storage.getUsersForNewEventNotification(created.areaCode, userId);
          for (const r of recipients) {
            await storage.createNotification({
              userId: r.userId,
              fromUserId: userId,
              type: 'new_event',
              title: `New event in ${created.areaCode}: ${created.title}`,
              message: notifyMessage.trim(),
              eventId: created.id,
              read: false,
            });
          }
          req.log.info(`New-event notifications sent to ${recipients.length} subscribers in area ${created.areaCode}`);
        } catch (notifErr: any) {
          req.log.warn(`New-event notification error: ${notifErr.message}`);
        }
      }
      res.status(201).json(created);
    } catch (e) {
      if (e instanceof z.ZodError) return res.status(400).json({ message: e.errors[0].message, field: e.errors[0].path.join('.') });
      throw e;
    }
  });

  app.delete(api.events.delete.path, isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const eventId = Number(req.params.id);
    const event = await storage.getEvent(eventId);
    if (!event) return res.status(404).json({ message: "Event not found" });
    const isAdmin = await isAdminUser(userId);
    if (event.createdBy !== userId && !isAdmin) return res.status(403).json({ message: "Forbidden" });
    await storage.deleteEvent(eventId);
    res.status(204).end();
  });

  app.patch('/api/events/:id', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const eventId = Number(req.params.id);
    const event = await storage.getEvent(eventId);
    if (!event) return res.status(404).json({ message: "Event not found" });
    const profile = await storage.getUserProfile(userId);
    const isAdmin = profile?.isAdmin === true;
    if (event.createdBy !== userId && !isAdmin) return res.status(403).json({ message: "Forbidden" });
    const allowed = ['title', 'description', 'location', 'areaCode', 'date', 'endTime', 'vendorSpaces', 'boothWidth', 'boothDepth', 'spotPrice', 'registrationCode', 'vendorRegistrationType', 'vendorRegistrationUrl', 'contactEmail', 'eventWebsiteUrl', 'category', 'bannerUrl', 'showApplicantsPublic'];
    const data: Record<string, any> = {};
    for (const key of allowed) {
      if (key in req.body) data[key] = req.body[key];
    }
    if (data.date) data.date = new Date(data.date);
    if ('endTime' in data) data.endTime = data.endTime ? new Date(data.endTime) : null;
    if (data.vendorSpaces !== undefined) data.vendorSpaces = Number(data.vendorSpaces);
    if (data.boothWidth !== undefined) data.boothWidth = data.boothWidth ? Number(data.boothWidth) : null;
    if (data.boothDepth !== undefined) data.boothDepth = data.boothDepth ? Number(data.boothDepth) : null;
    if (data.spotPrice !== undefined) data.spotPrice = Number(data.spotPrice);
    // Validate additional dates BEFORE any write, so a bad row can't wipe
    // the good dates (replace happens after the main update below).
    let parsedExtraDates: { date: Date; endTime: Date | null }[] | null = null;
    if ('extraDates' in req.body) {
      const incoming = req.body.extraDates;
      if (!Array.isArray(incoming)) return res.status(400).json({ message: "extraDates must be an array" });
      parsedExtraDates = [];
      for (const d of incoming) {
        if (!d || typeof d.date !== 'string' || !d.date) return res.status(400).json({ message: "Each additional date needs a start date" });
        const start = new Date(d.date);
        if (isNaN(start.getTime())) return res.status(400).json({ message: "Invalid additional date" });
        let end: Date | null = null;
        if (d.endTime) {
          end = new Date(d.endTime);
          if (isNaN(end.getTime())) return res.status(400).json({ message: "Invalid additional end time" });
        }
        parsedExtraDates.push({ date: start, endTime: end });
      }
    }
    const updated = await storage.updateEvent(eventId, data);
    if (parsedExtraDates !== null) {
      await storage.deleteEventDates(eventId);
      for (const d of parsedExtraDates) {
        await storage.createEventDate({ eventId, date: d.date, endTime: d.endTime });
      }
      const newExtraDates = await storage.getEventDates(eventId);
      return res.json({ ...updated, extraDates: newExtraDates });
    }
    res.json(updated);
  });

  app.post('/api/admin/events/:id/transfer', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const eventId = Number(req.params.id);
    const isAdmin = await isAdminUser(userId);
    if (!isAdmin) return res.status(403).json({ message: "Admin only" });
    const { newOwnerId } = req.body;
    if (!newOwnerId) return res.status(400).json({ message: "newOwnerId required" });
    const event = await storage.getEvent(eventId);
    if (!event) return res.status(404).json({ message: "Event not found" });
    const newOwner = await storage.getUserProfile(newOwnerId);
    if (!newOwner) return res.status(404).json({ message: "User not found" });
    const updated = await storage.transferEventOwnership(eventId, newOwnerId);
    res.json(updated);
  });

  // ---- LISTING OWNERSHIP CLAIMS ----
  // A signed-in non-owner asks to own a listing. The request is stored and
  // reviewed by an admin; approval transfers ownership through the existing
  // transfer flow. A claim can never move ownership on its own.
  app.post('/api/events/:id/claim', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const eventId = Number(req.params.id);
    if (isNaN(eventId)) return res.status(400).json({ message: "Invalid event id" });
    const event = await storage.getEvent(eventId);
    if (!event) return res.status(404).json({ message: "Event not found" });
    if (event.canceledAt) return res.status(400).json({ message: "This event has been canceled." });
    if (event.createdBy === userId) return res.status(400).json({ message: "You already own this listing." });
    const existing = await storage.getClaimRequestByEventAndUser(eventId, userId);
    if (existing?.status === 'pending') return res.status(409).json({ message: "Your claim request is already pending review." });
    const message = typeof req.body?.message === 'string' ? req.body.message.trim().slice(0, 500) : undefined;
    const claim = await storage.createClaimRequest({ eventId, userId, message: message || undefined });
    // Notify every admin so the request is seen without polling the admin page.
    try {
      const requester = await enrichUser(userId);
      const admins = (await storage.getAllUserProfiles()).filter(p => p.isAdmin === true);
      for (const admin of admins) {
        await storage.createNotification({
          userId: admin.userId, fromUserId: userId, type: 'claim',
          title: `New listing claim: ${event.title}`,
          message: `${requester.name || requester.email || 'Someone'} asked to claim ownership of "${event.title}". Review it in Admin → Events.`,
          eventId,
        });
      }
    } catch (e) { console.error('Failed to notify admins of claim request', e); }
    res.status(201).json(claim);
  });

  // Current user's claim status for one event (drives the button/pending
  // badge on the event detail page).
  app.get('/api/events/:id/claim-status', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const eventId = Number(req.params.id);
    if (isNaN(eventId)) return res.status(400).json({ message: "Invalid event id" });
    const claim = await storage.getClaimRequestByEventAndUser(eventId, userId);
    res.json({ hasPendingClaim: claim?.status === 'pending', status: claim?.status ?? null });
  });

  app.get('/api/admin/claim-requests', isAuthenticated, async (req: any, res) => {
    if (!(await isAdminUser(req.user.claims.sub))) return res.status(403).json({ message: "Forbidden" });
    const claims = await storage.getClaimRequests();
    const enriched = await Promise.all(claims.map(async (c) => {
      const event = await storage.getEvent(c.eventId);
      const requester = await enrichUser(c.userId);
      return {
        ...c,
        eventTitle: event?.title ?? null,
        eventLocation: event?.location ?? null,
        eventDate: event?.date ?? null,
        requesterName: requester.name ?? null,
        requesterEmail: requester.email ?? null,
        requesterAvatar: requester.avatar ?? null,
      };
    }));
    res.json(enriched);
  });

  app.post('/api/admin/claim-requests/:id/approve', isAuthenticated, async (req: any, res) => {
    if (!(await isAdminUser(req.user.claims.sub))) return res.status(403).json({ message: "Forbidden" });
    const id = Number(req.params.id);
    if (isNaN(id)) return res.status(400).json({ message: "Invalid claim id" });
    const claim = await storage.getClaimRequest(id);
    if (!claim) return res.status(404).json({ message: "Claim request not found" });
    if (claim.status !== 'pending') return res.status(409).json({ message: `This request was already ${claim.status}.` });
    const event = await storage.getEvent(claim.eventId);
    if (!event) return res.status(404).json({ message: "Event not found" });
    await storage.transferEventOwnership(claim.eventId, claim.userId);
    const decided = await storage.updateClaimRequestStatus(id, 'approved');
    try {
      await storage.createNotification({
        userId: claim.userId, type: 'claim',
        title: 'Your listing claim was approved',
        message: `You now own "${event.title}" on VendorGrid — you have full access to all tools for this event: edit its details, build its map, connect Stripe or Square, manage vendors, view analytics, generate its market report, and cancel if needed.`,
        eventId: claim.eventId,
      });
    } catch (e) { console.error('Failed to notify claim approval', e); }
    res.json(decided);
  });

  app.post('/api/admin/claim-requests/:id/reject', isAuthenticated, async (req: any, res) => {
    if (!(await isAdminUser(req.user.claims.sub))) return res.status(403).json({ message: "Forbidden" });
    const id = Number(req.params.id);
    if (isNaN(id)) return res.status(400).json({ message: "Invalid claim id" });
    const claim = await storage.getClaimRequest(id);
    if (!claim) return res.status(404).json({ message: "Claim request not found" });
    if (claim.status !== 'pending') return res.status(409).json({ message: `This request was already ${claim.status}.` });
    const event = await storage.getEvent(claim.eventId);
    const decided = await storage.updateClaimRequestStatus(id, 'rejected');
    try {
      await storage.createNotification({
        userId: claim.userId, type: 'claim',
        title: 'Your listing claim was not approved',
        message: event
          ? `Your request to own "${event.title}" was not approved. If you are the organizer, reach out through the contact page and we can sort it out.`
          : 'Your request to own a listing was not approved. If you are the organizer, reach out through the contact page and we can sort it out.',
        eventId: claim.eventId,
      });
    } catch (e) { console.error('Failed to notify claim rejection', e); }
    res.json(decided);
  });

  // ---- ADMIN: DRAFT EVENTS ----
  app.get('/api/admin/draft-events', isAuthenticated, async (req: any, res) => {
    if (!(await isAdminUser(req.user.claims.sub))) return res.status(403).json({ message: "Forbidden" });
    const drafts = await storage.getDraftEvents();
    res.json(drafts);
  });

  app.post('/api/admin/draft-events', isAuthenticated, async (req: any, res) => {
    if (!(await isAdminUser(req.user.claims.sub))) return res.status(403).json({ message: "Forbidden" });
    const { title, description, location, areaCode, date, vendorSpaces, contactEmail, eventWebsiteUrl, scrapedSource } = req.body;
    if (!title || !date || !location) return res.status(400).json({ message: "title, date and location are required" });
    const parsedDate = new Date(date);
    if (isNaN(parsedDate.getTime())) return res.status(400).json({ message: "Invalid date" });
    const normalizedTitle = String(title).trim().toLowerCase();
    const incomingDay = parsedDate.toISOString().slice(0, 10);
    const existingDrafts = await storage.getDraftEvents();
    const duplicate = existingDrafts.find(d =>
      d.title.trim().toLowerCase() === normalizedTitle &&
      new Date(d.date).toISOString().slice(0, 10) === incomingDay
    );
    if (duplicate) return res.status(409).json({ message: "Already in drafts" });
    const event = await storage.createEvent({
      title: String(title),
      description: String(description || ''),
      location: String(location),
      areaCode: areaCode ? String(areaCode) : null,
      date: parsedDate,
      vendorSpaces: Number(vendorSpaces) || 0,
      contactEmail: contactEmail ? String(contactEmail) : null,
      eventWebsiteUrl: eventWebsiteUrl ? String(eventWebsiteUrl) : null,
      createdBy: req.user.claims.sub,
      status: 'draft',
      scrapedSource: scrapedSource ? String(scrapedSource) : null,
    } as any);
    res.json(event);
  });

  app.post('/api/admin/draft-events/:id/publish', isAuthenticated, async (req: any, res) => {
    if (!(await isAdminUser(req.user.claims.sub))) return res.status(403).json({ message: "Forbidden" });
    const id = Number(req.params.id);
    const event = await storage.getEvent(id);
    if (!event) return res.status(404).json({ message: "Event not found" });
    if (event.status !== 'draft') return res.status(400).json({ message: "Event is not a draft" });
    const updated = await storage.publishDraftEvent(id);
    res.json(updated);
  });

  app.patch('/api/admin/draft-events/:id', isAuthenticated, async (req: any, res) => {
    if (!(await isAdminUser(req.user.claims.sub))) return res.status(403).json({ message: "Forbidden" });
    const id = Number(req.params.id);
    const event = await storage.getEvent(id);
    if (!event) return res.status(404).json({ message: "Event not found" });
    if (event.status !== 'draft') return res.status(400).json({ message: "Only draft events can be edited here" });
    const allowed = ['title', 'description', 'location', 'areaCode', 'date', 'vendorSpaces', 'contactEmail', 'eventWebsiteUrl', 'scrapedSource'];
    const data: Record<string, any> = {};
    for (const key of allowed) {
      if (key in req.body) data[key] = req.body[key];
    }
    if (data.date) data.date = new Date(data.date);
    if (data.vendorSpaces !== undefined) data.vendorSpaces = Number(data.vendorSpaces);
    const updated = await storage.updateEvent(id, data);
    res.json(updated);
  });

  app.delete('/api/admin/draft-events/:id', isAuthenticated, async (req: any, res) => {
    if (!(await isAdminUser(req.user.claims.sub))) return res.status(403).json({ message: "Forbidden" });
    const id = Number(req.params.id);
    const event = await storage.getEvent(id);
    if (!event) return res.status(404).json({ message: "Event not found" });
    if (event.status !== 'draft') return res.status(400).json({ message: "Only drafts can be hard-deleted" });
    await storage.hardDeleteEvent(id);
    res.json({ ok: true });
  });

  // ---- ADMIN: GHOST MARKETS ----
  // Ghosts are published events with status 'ghost': invisible publicly
  // (excluded from the board/map/sitemap, detail 404s for non-viewers) but
  // fully functional for admins, the owner, and granted users — for testing
  // VendorGrid registration, the application form, and approvals. Ghosts
  // never send new-event notifications. Requires the ghost_event_access
  // table (lib/db/0002-ghost-event-access.sql, run once in Supabase SQL
  // editor after merge) for the grant endpoints and the access check.
  app.get('/api/admin/ghost-events', isAuthenticated, async (req: any, res) => {
    if (!(await isAdminUser(req.user.claims.sub))) return res.status(403).json({ message: "Forbidden" });
    const ghosts = await storage.getGhostEvents();
    const enriched = await Promise.all(ghosts.map(async (e) => {
      const creator = await enrichUser(e.createdBy);
      const grants = await storage.getGhostAccess(e.id);
      return { ...e, creatorName: creator.name, grantCount: grants.length };
    }));
    return res.json(enriched);
  });

  app.post('/api/admin/ghost-events', isAuthenticated, async (req: any, res) => {
    if (!(await isAdminUser(req.user.claims.sub))) return res.status(403).json({ message: "Forbidden" });
    const { title, description, location, areaCode, date, endTime, vendorSpaces, boothWidth, boothDepth, spotPrice, registrationCode, vendorRegistrationType, vendorRegistrationUrl, contactEmail, eventWebsiteUrl, category, extraDates } = req.body;
    if (!title || !date || !location) return res.status(400).json({ message: "title, date and location are required" });
    const parsedDate = new Date(date);
    if (isNaN(parsedDate.getTime())) return res.status(400).json({ message: "Invalid date" });
    const event = await storage.createEvent({
      title: String(title),
      description: String(description || ''),
      location: String(location),
      areaCode: areaCode ? String(areaCode) : null,
      date: parsedDate,
      endTime: endTime ? new Date(endTime) : null,
      vendorSpaces: vendorSpaces !== undefined ? Number(vendorSpaces) : 0,
      boothWidth: boothWidth ? Number(boothWidth) : null,
      boothDepth: boothDepth ? Number(boothDepth) : null,
      spotPrice: spotPrice !== undefined ? Number(spotPrice) : 0,
      registrationCode: registrationCode ? String(registrationCode) : null,
      vendorRegistrationType: vendorRegistrationType ? String(vendorRegistrationType) : null,
      vendorRegistrationUrl: vendorRegistrationUrl ? String(vendorRegistrationUrl) : null,
      contactEmail: contactEmail ? String(contactEmail) : null,
      eventWebsiteUrl: eventWebsiteUrl ? String(eventWebsiteUrl) : null,
      category: category ? String(category) : null,
      createdBy: req.user.claims.sub,
      status: 'ghost',
    } as any);
    if (Array.isArray(extraDates)) {
      for (const d of extraDates) {
        if (d?.date) await storage.createEventDate({ eventId: event.id, date: new Date(d.date), endTime: d.endTime ? new Date(d.endTime) : null });
      }
    }
    // Deliberately no new-event notifications for ghosts.
    return res.status(201).json(event);
  });

  app.get('/api/admin/ghost-events/:id/access', isAuthenticated, async (req: any, res) => {
    if (!(await isAdminUser(req.user.claims.sub))) return res.status(403).json({ message: "Forbidden" });
    const id = Number(req.params.id);
    const event = await storage.getEvent(id);
    if (!event) return res.status(404).json({ message: "Event not found" });
    if (event.status !== 'ghost') return res.status(400).json({ message: "Event is not a ghost market" });
    const grants = await storage.getGhostAccess(id);
    const enriched = await Promise.all(grants.map(async (g) => {
      const u = await enrichUser(g.userId);
      const by = await enrichUser(g.grantedBy);
      return { ...g, userName: u.name, userEmail: u.email, userAvatar: u.avatar, grantedByName: by.name };
    }));
    return res.json(enriched);
  });

  app.post('/api/admin/ghost-events/:id/access', isAuthenticated, async (req: any, res) => {
    if (!(await isAdminUser(req.user.claims.sub))) return res.status(403).json({ message: "Forbidden" });
    const id = Number(req.params.id);
    const { userId } = req.body;
    if (!userId) return res.status(400).json({ message: "userId required" });
    const event = await storage.getEvent(id);
    if (!event) return res.status(404).json({ message: "Event not found" });
    if (event.status !== 'ghost') return res.status(400).json({ message: "Event is not a ghost market" });
    const target = await authStorage.getUser(userId);
    if (!target) return res.status(404).json({ message: "User not found" });
    await storage.grantGhostAccess(id, userId, req.user.claims.sub);
    return res.status(201).json({ ok: true });
  });

  app.delete('/api/admin/ghost-events/:id/access/:userId', isAuthenticated, async (req: any, res) => {
    if (!(await isAdminUser(req.user.claims.sub))) return res.status(403).json({ message: "Forbidden" });
    const id = Number(req.params.id);
    const event = await storage.getEvent(id);
    if (!event) return res.status(404).json({ message: "Event not found" });
    if (event.status !== 'ghost') return res.status(400).json({ message: "Event is not a ghost market" });
    await storage.revokeGhostAccess(id, req.params.userId);
    return res.json({ ok: true });
  });

  app.post('/api/admin/ghost-events/:id/publish', isAuthenticated, async (req: any, res) => {
    if (!(await isAdminUser(req.user.claims.sub))) return res.status(403).json({ message: "Forbidden" });
    const id = Number(req.params.id);
    const event = await storage.getEvent(id);
    if (!event) return res.status(404).json({ message: "Event not found" });
    if (event.status !== 'ghost') return res.status(400).json({ message: "Event is not a ghost market" });
    const updated = await storage.updateEvent(id, { status: 'published' });
    // Grants are meaningless once public; clear them.
    await storage.clearGhostAccess(id);
    return res.json(updated);
  });

  app.delete('/api/admin/ghost-events/:id', isAuthenticated, async (req: any, res) => {
    if (!(await isAdminUser(req.user.claims.sub))) return res.status(403).json({ message: "Forbidden" });
    const id = Number(req.params.id);
    const event = await storage.getEvent(id);
    if (!event) return res.status(404).json({ message: "Event not found" });
    if (event.status !== 'ghost') return res.status(400).json({ message: "Only ghost markets can be deleted here" });
    // Hard delete: test artifacts should disappear entirely, and the
    // ON DELETE CASCADE on ghost_event_access removes their grants.
    await storage.hardDeleteEvent(id);
    return res.json({ ok: true });
  });

  // ---- ADMIN: SCRAPER ----
  app.post('/api/admin/scrape-events', isAuthenticated, async (req: any, res) => {
    if (!(await isAdminUser(req.user.claims.sub))) return res.status(403).json({ message: "Forbidden" });
    const { zipCode, radius: radiusParam } = req.body;
    if (!zipCode || typeof zipCode !== 'string') return res.status(400).json({ message: "zipCode required" });
    const clean = zipCode.trim().replace(/\D/g, '').slice(0, 10);
    if (!clean) return res.status(400).json({ message: "Invalid zip code" });
    const radius = Math.min(Math.max(parseInt(radiusParam) || 25, 5), 100);

    const fetch = (await import('node-fetch')).default;
    const HEADERS = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9',
    };

    // Step 1: Resolve zip → city / state / coordinates for better search queries
    let cityName = '';
    let stateAbbr = '';
    let lat = 0;
    let lon = 0;
    try {
      const geoResp = await Promise.race([
        fetch(`https://api.zippopotam.us/us/${clean}`, { headers: HEADERS }),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 4000)),
      ]) as any;
      if (geoResp.ok) {
        const geo = await geoResp.json() as any;
        const place = geo.places?.[0];
        cityName = place?.['place name'] || '';
        stateAbbr = place?.['state abbreviation'] || '';
        lat = parseFloat(place?.['latitude'] || '0');
        lon = parseFloat(place?.['longitude'] || '0');
      }
    } catch { /* ignore */ }

    const locationLabel = cityName ? `${cityName}, ${stateAbbr}` : clean;
    const locationQuery = cityName ? `${cityName} ${stateAbbr}` : clean;

    const results: any[] = [];
    const seen = new Set<string>();

    // Keywords that indicate an event is actively recruiting vendors
    const VENDOR_SEEKING_KEYWORDS = [
      'looking for vendors', 'seeking vendors', 'vendor application',
      'vendor spot', 'booth space', 'vendor registration', 'call for vendors',
      'accepting vendor', 'vendor inquiry', 'become a vendor', 'apply to vend',
      'vendors wanted', 'vendor opportunities', 'vendor booth', 'want to be a vendor',
      'vendor sign up', 'vendor signup', 'we are looking for', 'now accepting',
      'vendor fair', 'accepting applications', 'vendor space available',
      'artisan wanted', 'crafter wanted', 'market vendor', 'sell at our',
    ];

    function detectSeekingVendors(text: string): boolean {
      const lower = text.toLowerCase();
      return VENDOR_SEEKING_KEYWORDS.some(kw => lower.includes(kw));
    }

    function addResult(ev: any) {
      if (!ev) return;
      const key = (ev.title || '').toLowerCase().trim();
      if (!key || key.length < 4) return;
      if (seen.has(key)) return;
      seen.add(key);
      results.push(ev);
    }

    // Extract JSON-LD Event objects from raw HTML
    function extractJsonLd(html: string): any[] {
      const events: any[] = [];
      const re = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
      let m;
      while ((m = re.exec(html)) !== null) {
        try {
          const obj = JSON.parse(m[1]);
          const items = Array.isArray(obj) ? obj : [obj];
          for (const item of items) {
            if (item['@type'] === 'Event' || item['@type'] === 'SocialEvent') events.push(item);
            if (item['@graph']) {
              for (const g of item['@graph']) {
                if (g['@type'] === 'Event' || g['@type'] === 'SocialEvent') events.push(g);
              }
            }
          }
        } catch { /* ignore malformed JSON */ }
      }
      return events;
    }

    function normalizeJsonLdEvent(ld: any, source: string) {
      const name: string = ld.name || ld.headline || '';
      if (!name) return null;
      const startDate = ld.startDate ? new Date(ld.startDate) : null;
      const loc = ld.location;
      let location = '';
      if (typeof loc === 'string') location = loc;
      else if (loc?.name) location = [loc.name, loc?.address?.streetAddress, loc?.address?.addressLocality, loc?.address?.addressRegion].filter(Boolean).join(', ');
      else if (loc?.address) location = [loc.address.streetAddress, loc.address.addressLocality, loc.address.addressRegion].filter(Boolean).join(', ');
      const url = ld.url || ld['@id'] || '';
      const description = ld.description || '';
      return {
        title: name,
        date: startDate?.toISOString() ?? null,
        location: location || locationLabel || 'See event page',
        description: description.slice(0, 2000),
        eventWebsiteUrl: typeof url === 'string' ? url : '',
        areaCode: clean,
        source,
        isSeekingVendors: detectSeekingVendors(name + ' ' + description),
      };
    }

    // Parse DuckDuckGo HTML search result page into event-like objects
    function parseDdgHtml(html: string, source: string): any[] {
      const parsed: any[] = [];
      const parts = html.split('<div class="result ');
      for (const part of parts.slice(1)) {
        try {
          const tm = part.match(/<a[^>]+class="[^"]*result__a[^"]*"[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/i);
          const sm = part.match(/<a[^>]+class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/is);
          if (!tm) continue;
          const url = tm[1].startsWith('//') ? 'https:' + tm[1] : tm[1];
          const title = tm[2].replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').trim();
          const snippet = sm ? sm[1].replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&#x27;/g, "'").trim() : '';
          if (!title || title.length < 5) continue;
          parsed.push({
            title,
            date: null,
            location: locationLabel || 'See event page',
            description: snippet.slice(0, 2000),
            eventWebsiteUrl: url,
            areaCode: clean,
            source,
            isSeekingVendors: detectSeekingVendors(title + ' ' + snippet),
          });
        } catch { /* skip bad result */ }
      }
      return parsed;
    }

    async function duckduckgoSearch(query: string, source: string): Promise<void> {
      try {
        const resp = await Promise.race([
          fetch('https://html.duckduckgo.com/html/', {
            method: 'POST',
            headers: { ...HEADERS, 'Content-Type': 'application/x-www-form-urlencoded' },
            body: `q=${encodeURIComponent(query)}&kl=us-en`,
          }),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 12000)),
        ]) as any;
        if (!resp.ok) return;
        const html: string = await resp.text();
        for (const ev of parseDdgHtml(html, source)) addResult(ev);
      } catch { /* ignore */ }
    }

    // Exa AI semantic search – returns structured results reliably (requires EXA_API_KEY env var)
    async function exaSearch(query: string): Promise<void> {
      const apiKey = process.env.EXA_API_KEY;
      if (!apiKey) return;
      try {
        const resp = await Promise.race([
          fetch('https://api.exa.ai/search', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-api-key': apiKey,
            },
            body: JSON.stringify({
              query,
              numResults: 10,
              contents: { text: { maxCharacters: 600 } },
            }),
          }),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 12000)),
        ]) as any;
        if (!resp.ok) return;
        const data: any = await resp.json();
        for (const item of data.results || []) {
          const title: string = item.title || '';
          if (!title) continue;
          const description: string = (item.text || item.summary || '').slice(0, 2000);
          addResult({
            title,
            date: item.publishedDate ? new Date(item.publishedDate).toISOString() : null,
            location: locationLabel || 'See event page',
            description,
            eventWebsiteUrl: item.url || '',
            areaCode: clean,
            source: 'Exa',
            isSeekingVendors: detectSeekingVendors(title + ' ' + description),
          });
        }
      } catch { /* ignore */ }
    }

    // Firecrawl web search – returns structured search results (requires FIRECRAWL_API_KEY env var)
    async function firecrawlSearch(query: string): Promise<void> {
      const apiKey = process.env.FIRECRAWL_API_KEY;
      if (!apiKey) return;
      try {
        const resp = await Promise.race([
          fetch('https://api.firecrawl.dev/v1/search', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${apiKey}`,
            },
            body: JSON.stringify({ query, limit: 8 }),
          }),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 12000)),
        ]) as any;
        if (!resp.ok) return;
        const data: any = await resp.json();
        const items: any[] = data?.data?.web || data?.data || [];
        for (const item of items) {
          const title: string = item.title || item.metadata?.title || '';
          if (!title) continue;
          const description: string = (item.description || item.metadata?.description || '').slice(0, 2000);
          addResult({
            title,
            date: null,
            location: locationLabel || 'See event page',
            description,
            eventWebsiteUrl: item.url || '',
            areaCode: clean,
            source: 'Firecrawl',
            isSeekingVendors: detectSeekingVendors(title + ' ' + description),
          });
        }
      } catch { /* ignore */ }
    }

    // Bing web search – HTML scraping with cite-tag URL extraction
    async function bingSearch(query: string, source: string): Promise<void> {
      try {
        const resp = await Promise.race([
          fetch(`https://www.bing.com/search?q=${encodeURIComponent(query)}&count=10&setlang=en`, {
            headers: { ...HEADERS, Accept: 'text/html' },
          }),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 12000)),
        ]) as any;
        if (!resp.ok) return;
        const html: string = await resp.text();
        // Each organic result block starts with <li class="b_algo" or <div class="b_algo"
        const blockRe = /(?:<li|<div)[^>]+\bb_algo\b[^>]*>([\s\S]*?)(?=(?:<li|<div)[^>]+\bb_algo\b|<\/ol>|<\/div>\s*<div[^>]+id="b_results")/g;
        const legacyBlocks = html.split(/<h2>/);
        // Primary: try b_algo blocks
        let found = false;
        let bm: RegExpExecArray | null;
        while ((bm = blockRe.exec(html)) !== null) {
          const block = bm[1];
          const titleM = block.match(/<a[^>]+href="(https?:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
          const snippetM = block.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
          if (!titleM) continue;
          const url = titleM[1];
          if (url.includes('bing.com') || url.includes('microsoft.com')) continue;
          const title = titleM[2].replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').trim();
          const snippet = snippetM ? snippetM[1].replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').trim() : '';
          if (!title || title.length < 5) continue;
          found = true;
          addResult({
            title,
            date: null,
            location: locationLabel || 'See event page',
            description: snippet.slice(0, 2000),
            eventWebsiteUrl: url,
            areaCode: clean,
            source,
            isSeekingVendors: detectSeekingVendors(title + ' ' + snippet),
          });
        }
        // Fallback: cite-tag + preceding h2 link approach (works with different Bing layouts)
        if (!found) {
          const citeRe = /<cite[^>]*>(.*?)<\/cite>/gi;
          const linkRe = /<a[^>]+href="(https?:\/\/(?!(?:www\.)?bing\.[^/]+\/)[^"]+)"[^>]*>([^<]{5,120})<\/a>/gi;
          const externalLinks: Array<{url: string; title: string}> = [];
          let lm: RegExpExecArray | null;
          while ((lm = linkRe.exec(html)) !== null) {
            const url = lm[1];
            const title = lm[2].replace(/<[^>]+>/g, '').trim();
            if (title && title.length >= 5) externalLinks.push({ url, title });
          }
          for (const { url, title } of externalLinks.slice(0, 8)) {
            addResult({
              title,
              date: null,
              location: locationLabel || 'See event page',
              description: '',
              eventWebsiteUrl: url,
              areaCode: clean,
              source,
              isSeekingVendors: detectSeekingVendors(title),
            });
          }
        }
      } catch { /* ignore */ }
    }

    // Run all sources in parallel – API-based sources first (highest quality), then HTML fallbacks
    await Promise.allSettled([

      // ── API-based sources (activated when env vars are set) ──────────────────
      // Exa AI – semantic search for vendor/craft markets near this location
      exaSearch(
        `vendor market craft fair artisan market "looking for vendors" OR "vendor application" OR "booth space" ${locationQuery}`
      ),

      // Exa AI – second query targeting vendor-seeking posts specifically
      exaSearch(
        `"call for vendors" OR "accepting vendors" OR "apply to vend" craft market fair ${locationQuery}`
      ),

      // Firecrawl – web search for vendor markets in the area
      firecrawlSearch(
        `vendor craft market fair "looking for vendors" OR "vendor application" OR "booth space" ${locationQuery}`
      ),

      // ── HTML-scrape sources (always attempted, no key required) ──────────────
      // Eventbrite – craft/vendor market category pages (JSON-LD)
      (async () => {
        for (const slug of ['vendor-market--craft-fair', 'pop-up-market--farmers-market', 'arts--crafts']) {
          try {
            const url = `https://www.eventbrite.com/d/united-states--${encodeURIComponent(clean)}/${slug}/`;
            const resp = await Promise.race([
              fetch(url, { headers: HEADERS }),
              new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 8000)),
            ]) as any;
            if (resp.ok) {
              for (const ld of extractJsonLd(await resp.text())) addResult(normalizeJsonLdEvent(ld, 'Eventbrite'));
            }
          } catch { /* ignore */ }
        }
      })(),

      // Meetup – vendor/craft keyword search with radius (JSON-LD)
      (async () => {
        try {
          const locParam = encodeURIComponent(locationQuery || clean);
          const url = `https://www.meetup.com/find/events/?location=${locParam}&radius=${radius}&keywords=vendor+market+craft+fair`;
          const resp = await Promise.race([
            fetch(url, { headers: HEADERS }),
            new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 8000)),
          ]) as any;
          if (resp.ok) {
            for (const ld of extractJsonLd(await resp.text())) addResult(normalizeJsonLdEvent(ld, 'Meetup'));
          }
        } catch { /* ignore */ }
      })(),

      // Bing – general vendor market search
      bingSearch(
        `vendor market craft fair "looking for vendors" OR "vendor application" OR "booth space" ${locationQuery}`,
        'Web'
      ),

      // Bing – vendor application sites specifically
      bingSearch(
        `vendor market application "${locationQuery}" OR "${stateAbbr}" site:eventbrite.com OR site:facebook.com OR site:vendormaps.net`,
        'Web'
      ),

      // DuckDuckGo – general vendor-call posts any site
      duckduckgoSearch(
        `vendor market fair "looking for vendors" OR "vendor application" OR "call for vendors" ${locationQuery}`,
        'Web'
      ),

      // Facebook – vendor as primary keyword (market/fair posts)
      duckduckgoSearch(
        `site:facebook.com vendor market ${locationQuery}`,
        'Facebook'
      ),

      // Facebook – vendor fair/craft posts
      duckduckgoSearch(
        `site:facebook.com vendor fair craft artisan ${locationQuery}`,
        'Facebook'
      ),

      // Facebook Groups – vendor market posts in local groups
      duckduckgoSearch(
        `site:facebook.com/groups vendor market ${locationQuery}`,
        'Facebook Groups'
      ),

      // VendorMaps listings near this location
      duckduckgoSearch(
        `site:vendormaps.net ${locationQuery} vendor market event`,
        'VendorMaps'
      ),

      // Eventbrite vendor applications
      duckduckgoSearch(
        `site:eventbrite.com vendor "application" OR "apply" OR "booth" craft market fair ${locationQuery}`,
        'Eventbrite'
      ),
    ]);

    // Vendor-seeking events surface first; within each group preserve discovery order
    results.sort((a, b) => (b.isSeekingVendors ? 1 : 0) - (a.isSeekingVendors ? 1 : 0));

    res.json({ results, zipCode: clean, locationLabel, radius });
  });

  app.patch('/api/events/:id/banner', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const eventId = Number(req.params.id);
    const event = await storage.getEvent(eventId);
    if (!event) return res.status(404).json({ message: "Event not found" });
    const profile = await storage.getUserProfile(userId);
    const isAdmin = profile?.isAdmin === true;
    if (event.createdBy !== userId && !isAdmin) return res.status(403).json({ message: "Forbidden" });
    const { bannerUrl } = req.body;
    await storage.updateEventBanner(eventId, bannerUrl || null);
    res.json({ success: true });
  });

  app.post('/api/events/:id/cancel', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const eventId = Number(req.params.id);
    const event = await storage.getEvent(eventId);
    if (!event) return res.status(404).json({ message: "Event not found" });
    const profile = await storage.getUserProfile(userId);
    const isAdmin = profile?.isAdmin === true;
    if (event.createdBy !== userId && !isAdmin) return res.status(403).json({ message: "Forbidden" });
    if (event.canceledAt) return res.status(400).json({ message: "Event is already canceled" });

    await storage.cancelEvent(eventId);

    const attendance = await storage.getEventAttendance(eventId);
    const posts = await storage.getVendorPosts(eventId);
    const allUserIds = Array.from(new Set([
      ...attendance.map((a) => a.userId),
      ...posts.map((p) => p.vendorId),
    ])).filter((id) => id !== userId);

    await Promise.all(allUserIds.map((recipientId) =>
      storage.createNotification({
        userId: recipientId,
        fromUserId: userId,
        type: 'event_canceled',
        title: `Event Canceled: ${event.title}`,
        message: `The event "${event.title}" scheduled for ${new Date(event.date).toLocaleDateString()} has been canceled by the organizer.`,
        eventId,
      })
    ));

    res.json({ success: true, notified: allUserIds.length });
  });

  // ---- EVENT VENDOR ENTRIES (owner-added) ----
  app.get('/api/events/:id/vendor-entries', async (req: any, res) => {
    const eventId = Number(req.params.id);
    const event = await storage.getEvent(eventId);
    if (event?.status === 'ghost' && !(await canAccessGhost(event, (req as any).user?.claims?.sub))) return res.status(404).json({ message: "Event not found" });
    const entries = await storage.getEventVendorEntries(eventId);
    return res.json(entries);
  });

  app.post('/api/events/:id/vendor-entries/lookup-email', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const eventId = Number(req.params.id);
    const event = await storage.getEvent(eventId);
    if (!event) return res.status(404).json({ message: "Event not found" });
    if (event.status === 'ghost' && !(await canAccessGhost(event, userId))) return res.status(404).json({ message: "Event not found" });
    const profile = await storage.getUserProfile(userId);
    if (event.createdBy !== userId && !profile?.isAdmin) return res.status(403).json({ message: "Forbidden" });
    const { email } = req.body;
    if (!email) return res.status(400).json({ message: "Email required" });
    const user = await storage.getUserByEmail(email);
    if (!user) return res.json({ found: false });
    res.json({ found: true, userId: user.id, userName: `${user.firstName || ''} ${user.lastName || ''}`.trim() || user.email });
  });

  app.post('/api/events/:id/vendor-entries', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const eventId = Number(req.params.id);
    const event = await storage.getEvent(eventId);
    if (!event) return res.status(404).json({ message: "Event not found" });
    if (event.status === 'ghost' && !(await canAccessGhost(event, userId))) return res.status(404).json({ message: "Event not found" });
    const profile = await storage.getUserProfile(userId);
    if (event.createdBy !== userId && !profile?.isAdmin) return res.status(403).json({ message: "Forbidden" });
    const { name, description, email, matchedUserId, sendNotification } = req.body;
    if (!name?.trim()) return res.status(400).json({ message: "Vendor name is required" });
    const verificationCode = sendNotification && matchedUserId
      ? Math.random().toString(36).slice(2, 8).toUpperCase()
      : undefined;
    const entry = await storage.createEventVendorEntry({
      eventId, addedBy: userId,
      name: name.trim(),
      description: description?.trim() || undefined,
      email: email?.trim() || undefined,
      verificationCode,
      matchedUserId: matchedUserId || undefined,
    });
    if (sendNotification && matchedUserId && verificationCode) {
      await storage.createNotification({
        userId: matchedUserId,
        fromUserId: userId,
        type: "vendor_invite",
        title: `You've been added to ${event.title}`,
        message: `${profile?.businessName || 'An event owner'} added you as a vendor at "${event.title}". Your verification code is: ${verificationCode}`,
        eventId,
      });
    }
    res.status(201).json(entry);
  });

  app.delete('/api/events/:id/vendor-entries/:entryId', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const eventId = Number(req.params.id);
    const entryId = Number(req.params.entryId);
    const event = await storage.getEvent(eventId);
    if (!event) return res.status(404).json({ message: "Event not found" });
    if (event.status === 'ghost' && !(await canAccessGhost(event, userId))) return res.status(404).json({ message: "Event not found" });
    const profile = await storage.getUserProfile(userId);
    if (event.createdBy !== userId && !profile?.isAdmin) return res.status(403).json({ message: "Forbidden" });
    await storage.deleteEventVendorEntry(entryId);
    res.status(204).end();
  });

  // Search pro users by name (for owner add-vendor autocomplete)
  app.get('/api/users/search-pro', isAuthenticated, async (req: any, res) => {
    const q = (req.query.q as string || '').trim();
    if (q.length < 2) return res.json([]);
    const results = await storage.searchProUsers(q);
    res.json(results);
  });

  // Event owner registers a pro user as a vendor directly (full registration, status: paid)
  app.post('/api/events/:id/vendor-register-by-owner', isAuthenticated, async (req: any, res) => {
    const ownerId = req.user.claims.sub;
    const eventId = Number(req.params.id);
    const { vendorId } = req.body;
    if (!vendorId) return res.status(400).json({ message: "vendorId required" });

    const event = await storage.getEvent(eventId);
    if (!event) return res.status(404).json({ message: "Event not found" });
    if (event.status === 'ghost' && !(await canAccessGhost(event, ownerId))) return res.status(404).json({ message: "Event not found" });

    const ownerProfile = await storage.getUserProfile(ownerId);
    if (event.createdBy !== ownerId && !ownerProfile?.isAdmin) return res.status(403).json({ message: "Forbidden" });

    const vendorProfile = await storage.getUserProfile(vendorId);
    const isVendorProUser = (vendorProfile?.subscriptionStatus === 'active' && (vendorProfile?.subscriptionTier === 'vendor_pro' || vendorProfile?.subscriptionTier === 'event_owner_pro')) || vendorProfile?.isAdmin === true;
    if (!isVendorProUser) return res.status(400).json({ message: "Target user is not a Pro member." });

    const existing = await storage.getVendorRegistrationForUser(eventId, vendorId);
    if (existing) return res.status(409).json({ message: "Vendor is already registered for this event." });

    const reg = await storage.createVendorRegistration({
      eventId,
      vendorId,
      spotId: null,
      spotName: null,
      amountCents: 0,
      feeCents: 0,
      isPro: true,
      status: 'paid',
      stripePaymentIntentId: null,
    });

    // Notify the vendor
    await storage.createNotification({
      userId: vendorId,
      fromUserId: ownerId,
      type: "vendor_invite",
      title: `You've been registered at ${event.title}`,
      message: `${ownerProfile?.businessName || 'An event owner'} has registered you as a vendor at "${event.title}". You can now post your items and photos for this event.`,
      eventId,
    });

    res.status(201).json(reg);
  });

  // ---- ATTENDANCE ROUTES ----
  app.post(api.attendance.setStatus.path, isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const eventId = Number(req.params.eventId);
      const event = await storage.getEvent(eventId);
      if (event?.status === 'ghost' && !(await canAccessGhost(event, userId))) return res.status(404).json({ message: "Event not found" });
      const { status } = api.attendance.setStatus.input.parse(req.body);
      const existing = await storage.getUserStatusForEvent(eventId, userId);
      const result = await storage.setAttendance(eventId, userId, status);
      if (status === 'attending') {
        const profile = await storage.getUserProfile(userId);
        if (profile?.profileType === 'vendor' && existing !== 'attending') {
          await storage.updateVendorSpacesUsed(eventId, 1);
        }
      }
      if (existing === 'attending' && status !== 'attending') {
        const profile = await storage.getUserProfile(userId);
        if (profile?.profileType === 'vendor') {
          await storage.updateVendorSpacesUsed(eventId, -1);
        }
      }
      res.json(result);
    } catch (e) {
      if (e instanceof z.ZodError) return res.status(400).json({ message: e.errors[0].message });
      throw e;
    }
  });

  app.delete(api.attendance.removeStatus.path, isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const eventId = Number(req.params.eventId);
    const event = await storage.getEvent(eventId);
    if (event?.status === 'ghost' && !(await canAccessGhost(event, userId))) return res.status(404).json({ message: "Event not found" });
    const existing = await storage.getUserStatusForEvent(eventId, userId);
    if (existing === 'attending') {
      const profile = await storage.getUserProfile(userId);
      if (profile?.profileType === 'vendor') await storage.updateVendorSpacesUsed(eventId, -1);
    }
    await storage.removeAttendance(eventId, userId);
    return res.status(204).end();
  });

  // ---- VENDOR POSTS ----
  app.get(api.vendorPosts.listByEvent.path, async (req: any, res) => {
    const eventId = Number(req.params.eventId);
    const event = await storage.getEvent(eventId);
    if (event?.status === 'ghost' && !(await canAccessGhost(event, (req as any).user?.claims?.sub))) return res.status(404).json({ message: "Event not found" });
    const posts = await storage.getVendorPosts(eventId);
    const postVendorIds = new Set(posts.map(p => p.vendorId));

    const enriched = await Promise.all(posts.map(async (p) => {
      const u = await enrichUser(p.vendorId);
      const vendorProfile = await storage.getUserProfile(p.vendorId);
      const isProVendor = isPro(vendorProfile);
      const vendorWebsiteUrl = isProVendor ? (vendorProfile?.websiteUrl || null) : null;
      const catalogAssignments = isProVendor
        ? await storage.getCatalogAssignmentsForEvent(eventId, p.vendorId)
        : [];
      return { ...p, vendorName: vendorProfile?.businessName || u.name, vendorAvatar: u.avatar, vendorWebsiteUrl, catalogAssignments };
    }));

    // Include vendors who have catalog assignments but no explicit post
    const allCatalogVendors = await storage.getAllCatalogVendorsAtEvent(eventId);
    const syntheticPosts = await Promise.all(
      allCatalogVendors
        .filter(({ vendorId }) => !postVendorIds.has(vendorId))
        .map(async ({ vendorId, assignments }) => {
          const u = await enrichUser(vendorId);
          const vendorProfile = await storage.getUserProfile(vendorId);
          const isProVendor = isPro(vendorProfile);
          return {
            id: null as number | null,
            vendorId,
            eventId,
            itemsDescription: null as string | null,
            imageUrl: null as string | null,
            imageUrls: [] as string[],
            isVendorPro: isProVendor,
            isCatalogOnly: true,
            createdAt: null as Date | null,
            vendorName: vendorProfile?.businessName || u.name,
            vendorAvatar: u.avatar,
            vendorWebsiteUrl: isProVendor ? (vendorProfile?.websiteUrl || null) : null,
            catalogAssignments: assignments,
          };
        })
    );

    // Include vendors approved via intent/form registration who have no post and no catalog assignments
    const catalogSyntheticVendorIds = new Set(allCatalogVendors.map(v => v.vendorId));
    const allRegistrations = await storage.getVendorRegistrations(eventId);
    const approvedWithNoPost = allRegistrations.filter(r =>
      (r.status === 'approved' || r.status === 'paid') &&
      !postVendorIds.has(r.vendorId) &&
      !catalogSyntheticVendorIds.has(r.vendorId)
    );
    const registrationSyntheticPosts = await Promise.all(
      approvedWithNoPost.map(async (r) => {
        const u = await enrichUser(r.vendorId);
        const vendorProfile = await storage.getUserProfile(r.vendorId);
        const isProVendor = isPro(vendorProfile);
        return {
          id: null as number | null,
          vendorId: r.vendorId,
          eventId,
          itemsDescription: null as string | null,
          imageUrl: null as string | null,
          imageUrls: [] as string[],
          isVendorPro: isProVendor,
          isCatalogOnly: false,
          createdAt: null as Date | null,
          vendorName: vendorProfile?.businessName || u.name,
          vendorAvatar: u.avatar,
          vendorWebsiteUrl: isProVendor ? (vendorProfile?.websiteUrl || null) : null,
          catalogAssignments: [] as any[],
        };
      })
    );

    return res.json([...enriched, ...syntheticPosts, ...registrationSyntheticPosts]);
  });

  app.post(api.vendorPosts.create.path, isAuthenticated, async (req: any, res) => {
    try {
      const eventId = Number(req.params.eventId);
      const input = api.vendorPosts.create.input.parse(req.body);
      const userId = req.user.claims.sub;
      const event = await storage.getEvent(eventId);
      if (event?.status === 'ghost' && !(await canAccessGhost(event, userId))) return res.status(404).json({ message: "Event not found" });
      const profile = await storage.getUserProfile(userId);
      const isVendorPro = isPro(profile);
      if (!isVendorPro) return res.status(403).json({ message: "Vendor Pro subscription required to post a vendor listing." });
      const existingPost = await storage.getVendorPostForUser(eventId, userId);
      if (existingPost) return res.status(409).json({ message: "You already have a listing for this event. Remove your existing listing first." });
      const created = await storage.createVendorPost({ ...input, eventId, vendorId: userId, isVendorPro });
      const ev = await storage.getEvent(eventId);
      if (ev && (ev.vendorSpaces || 0) > 0) await storage.updateVendorSpacesUsed(eventId, 1);
      res.status(201).json(created);
    } catch (e) {
      if (e instanceof z.ZodError) return res.status(400).json({ message: e.errors[0].message });
      throw e;
    }
  });

  app.delete('/api/events/:eventId/posts/:postId', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const eventId = Number(req.params.eventId);
    const postId = Number(req.params.postId);
    const profile = await storage.getUserProfile(userId);
    await storage.deleteVendorPost(postId, profile?.isAdmin ? undefined as any : userId);
    const ev = await storage.getEvent(eventId);
    if (ev && (ev.vendorSpaces || 0) > 0) await storage.updateVendorSpacesUsed(eventId, -1);
    res.status(204).end();
  });

  app.patch('/api/events/:eventId/posts/:postId/images', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const postId = Number(req.params.postId);
    const { imageUrls } = req.body;
    if (!Array.isArray(imageUrls)) return res.status(400).json({ message: "imageUrls must be an array" });
    const profile = await storage.getUserProfile(userId);
    const isVendorPro = isPro(profile);
    if (!isVendorPro) return res.status(403).json({ message: "Vendor Pro subscription required to manage photos." });
    const limited = (imageUrls as string[]).slice(0, 10);
    const updated = await storage.updateVendorPostImages(postId, userId, limited);
    res.json(updated);
  });

  app.delete('/api/events/:eventId/unregister', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const eventId = Number(req.params.eventId);
    const event = await storage.getEvent(eventId);
    if (event?.status === 'ghost' && !(await canAccessGhost(event, userId))) return res.status(404).json({ message: "Event not found" });
    await storage.cancelVendorRegistration(eventId, userId);
    await storage.updateVendorSpacesUsed(eventId, -1);
    return res.json({ success: true });
  });

  // ---- VENDING INTENT ----
  app.post('/api/events/:eventId/declare-intent', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const eventId = Number(req.params.eventId);
      const event = await storage.getEvent(eventId);
      if (!event) return res.status(404).json({ message: "Event not found" });
      if (event.status === 'ghost' && !(await canAccessGhost(event, userId))) return res.status(404).json({ message: "Event not found" });
      if (event.canceledAt) return res.status(400).json({ message: "Event has been canceled." });
      if (event.createdBy === userId) return res.status(400).json({ message: "Event owners cannot declare vending intent." });

      const existing = await storage.getVendorRegistrationForUser(eventId, userId);
      if (existing) return res.status(409).json({ message: "You already have a registration or pending intent for this event." });

      const profile = await storage.getUserProfile(userId);
      const vendorName = profile?.businessName || (await enrichUser(userId)).name || "A vendor";
      const isProVendor = isPro(profile);

      const reg = await storage.createVendorRegistration({
        eventId,
        vendorId: userId,
        spotId: null,
        spotName: null,
        amountCents: 0,
        feeCents: 0,
        isPro: isProVendor,
        status: 'intent_pending',
        stripePaymentIntentId: null,
      });

      // Notify event owner
      await storage.createNotification({
        userId: event.createdBy,
        fromUserId: userId,
        type: 'vending_intent',
        title: `${vendorName} wants to vendor at your event`,
        message: `${vendorName} has declared intent to vend at "${event.title}". Approve or decline in the Vendor Spaces tab.`,
        eventId,
      });

      res.status(201).json(reg);
    } catch (e: any) {
      res.status(500).json({ message: e.message || "Failed to declare intent" });
    }
  });

  // ---- APPLICATION APPROVAL ----
  app.patch('/api/events/:eventId/registrations/:regId/approve', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const eventId = Number(req.params.eventId);
    const regId = Number(req.params.regId);
    const event = await storage.getEvent(eventId);
    if (!event) return res.status(404).json({ message: "Event not found" });
    if (event.status === 'ghost' && !(await canAccessGhost(event, userId))) return res.status(404).json({ message: "Event not found" });
    if (event.createdBy !== userId) {
      const profile = await storage.getUserProfile(userId);
      if (!profile?.isAdmin) return res.status(403).json({ message: "Only the event owner can approve applications." });
    }

    const reg = await storage.getVendorRegistrationById(regId);
    if (!reg) return res.status(404).json({ message: "Registration not found" });
    if (reg.eventId !== eventId) return res.status(403).json({ message: "Registration does not belong to this event." });

    if (reg.status === 'intent_pending') {
      // Intent approval — route by Pro vs Free
      const vendorProfile = await storage.getUserProfile(reg.vendorId);
      const isProVendor = isPro(vendorProfile);
      const vendorDisplayName = vendorProfile?.businessName || (await enrichUser(reg.vendorId)).name || "Vendor";

      await storage.updateRegistrationStatus(regId, 'approved');

      if (!isProVendor) {
        // Free user: auto-create a minimal vendor post (company name only)
        const existingPost = await storage.getVendorPostForUser(eventId, reg.vendorId);
        if (!existingPost) {
          await storage.createVendorPost({
            eventId,
            vendorId: reg.vendorId,
            itemsDescription: vendorDisplayName,
            isVendorPro: false,
            imageUrl: null,
            imageUrls: [],
          });
        }
        await storage.createNotification({
          userId: reg.vendorId,
          fromUserId: userId,
          type: 'intent_approved',
          title: 'Your vending intent was approved!',
          message: `You've been listed as a vendor at "${event.title}".`,
          eventId,
        });
      } else {
        // Pro user: create a minimal vendor post so they appear on the event page immediately
        const existingPost = await storage.getVendorPostForUser(eventId, reg.vendorId);
        if (!existingPost) {
          await storage.createVendorPost({
            eventId,
            vendorId: reg.vendorId,
            itemsDescription: vendorDisplayName,
            isVendorPro: true,
            imageUrl: null,
            imageUrls: [],
          });
        }
        await storage.updateVendorSpacesUsed(eventId, 1);
        await storage.createNotification({
          userId: reg.vendorId,
          fromUserId: userId,
          type: 'intent_approved',
          title: 'Your vending intent was approved!',
          message: `You're approved to vend at "${event.title}". Visit the event page to set up your listing and link your inventory.`,
          eventId,
        });
      }

      return res.json({ success: true });
    }

    // Default: form-based awaiting_approval — approve and count space
    await storage.updateRegistrationStatus(regId, 'approved');
    await storage.updateVendorSpacesUsed(eventId, 1);
    res.json({ success: true });
  });

  app.patch('/api/events/:eventId/registrations/:regId/reject', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const eventId = Number(req.params.eventId);
    const regId = Number(req.params.regId);
    const event = await storage.getEvent(eventId);
    if (!event) return res.status(404).json({ message: "Event not found" });
    if (event.status === 'ghost' && !(await canAccessGhost(event, userId))) return res.status(404).json({ message: "Event not found" });
    if (event.createdBy !== userId) {
      const profile = await storage.getUserProfile(userId);
      if (!profile?.isAdmin) return res.status(403).json({ message: "Only the event owner can reject applications." });
    }
    await storage.updateRegistrationStatus(regId, 'rejected');
    res.json({ success: true });
  });

  // ---- MESSAGES ----
  app.get(api.messages.list.path, async (req: any, res) => {
    const areaCode = req.query.areaCode as string | undefined;
    const msgs = await storage.getMessages(areaCode);
    const enriched = await Promise.all(msgs.map(async (m) => {
      const u = await enrichUser(m.senderId);
      return { ...m, senderName: u.name, senderAvatar: u.avatar };
    }));
    res.json(enriched.reverse());
  });

  app.post(api.messages.create.path, isAuthenticated, async (req: any, res) => {
    try {
      const input = api.messages.create.input.parse(req.body);
      const userId = req.user.claims.sub;
      const created = await storage.createMessage({ ...input, senderId: userId });
      res.status(201).json(created);
    } catch (e) {
      if (e instanceof z.ZodError) return res.status(400).json({ message: e.errors[0].message });
      throw e;
    }
  });

  app.delete("/api/messages/:id", isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const isAdmin = await isAdminUser(userId);
    if (!isAdmin) return res.status(403).json({ message: "Admin access required." });
    const id = parseInt(req.params.id);
    if (isNaN(id)) return res.status(400).json({ message: "Invalid message ID." });
    await storage.deleteMessage(id);
    res.json({ success: true });
  });

  // ---- NOTIFICATIONS ----
  app.get(api.notifications.list.path, isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const notes = await storage.getNotifications(userId);
    res.json(notes);
  });

  app.get(api.notifications.unreadCount.path, isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const count = await storage.getUnreadCount(userId);
    res.json({ count });
  });

  app.post(api.notifications.send.path, isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const profile = await storage.getUserProfile(userId);
    const isAdmin = profile?.isAdmin === true;
    if (!isAdmin && !isPro(profile)) {
      return res.status(403).json({ message: "Pro subscription required to send push notifications." });
    }
    const { title, message, eventId, targetAudience = 'vendor_pro', targetAreaCodes = [] } = req.body;
    if (!title || !message) return res.status(400).json({ message: "Title and message required." });
    const validAudiences = ['vendor_pro', 'general', 'all'];
    if (!validAudiences.includes(targetAudience)) return res.status(400).json({ message: "Invalid target audience." });
    const areaCodes: string[] = Array.isArray(targetAreaCodes) ? targetAreaCodes.map((c: string) => c.trim().toUpperCase()).filter(Boolean) : [];

    const ownerEvents = await storage.getEventsByOwner(userId);
    const ownerEventIds = ownerEvents.map(e => e.id);
    const targetUserIds = await storage.getUsersForNotification(targetAudience, areaCodes, ownerEventIds, userId);

    const results = await Promise.all(
      targetUserIds.map(uid =>
        storage.createNotification({ userId: uid, fromUserId: userId, type: 'event', title, message, eventId })
      )
    );
    res.json({ sent: results.length });
  });

  app.patch(api.notifications.markRead.path, isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const id = Number(req.params.id);
    await storage.markNotificationRead(id, userId);
    res.json({ success: true });
  });

  app.post(api.notifications.markAllRead.path, isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    await storage.markAllNotificationsRead(userId);
    res.json({ success: true });
  });

  // ---- DIRECT MESSAGES ----
  app.get('/api/dm/unread-count', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const count = await storage.getDmUnreadCount(userId);
    res.json({ count });
  });

  app.get('/api/dm', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const inbox = await storage.getDmInbox(userId);
    res.json(inbox);
  });

  app.get('/api/dm/sent', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const sent = await storage.getDmSent(userId);
    res.json(sent);
  });

  app.get('/api/dm/thread/:otherId', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const { otherId } = req.params;
    const thread = await storage.getDmThread(userId, otherId);
    res.json(thread);
  });

  app.post('/api/dm', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const { recipientId, content } = req.body;
    if (!recipientId || !content?.trim()) {
      return res.status(400).json({ message: "recipientId and content are required." });
    }
    if (recipientId === userId) {
      return res.status(400).json({ message: "Cannot send a message to yourself." });
    }
    const msg = await storage.sendDirectMessage(userId, recipientId, content.trim());
    res.status(201).json(msg);
  });

  app.post('/api/dm/thread/:otherId/read', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const { otherId } = req.params;
    await storage.markDmThreadRead(userId, otherId);
    res.json({ success: true });
  });

  app.get('/api/users/search', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const q = String(req.query.q || '').trim();
    if (q.length < 2) return res.json([]);
    const results = await storage.searchUsers(q, userId);
    res.json(results);
  });

  // ---- EVENT MAPS ----
  app.get(api.eventMap.get.path, async (req, res) => {
    const eventId = Number(req.params.id);
    const map = await storage.getEventMap(eventId);
    res.json(map || { eventId, mapData: { spots: [] } });
  });

  app.put(api.eventMap.save.path, isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const eventId = Number(req.params.id);
    const event = await storage.getEvent(eventId);
    if (!event) return res.status(404).json({ message: "Event not found" });
    const profile = await storage.getUserProfile(userId);
    if (event.createdBy !== userId && !profile?.isAdmin) {
      return res.status(403).json({ message: "Only the event owner can edit the map." });
    }
    const { mapData } = req.body;
    const saved = await storage.upsertEventMap(eventId, mapData);
    res.json(saved);
  });

  // ---- EVENT COSTS (organizer cost log on the manage page) ----
  // Owner-or-admin only. The table is created by lib/db/0005-event-costs.sql;
  // until Troy runs it, GET answers with { costs: [], unavailable: true }
  // instead of failing, so the manage page can show an honest "unavailable"
  // state and never 500s on a missing table. POST/DELETE answer 503.
  const EVENT_COST_VALUES: ReadonlySet<string> = new Set(EVENT_COST_CATEGORIES.map(c => c.value));
  const isMissingTableError = (e: any) =>
    e?.code === '42P01' || /relation "event_costs" does not exist/i.test(String(e?.message || ''));

  app.get('/api/events/:id/costs', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const eventId = Number(req.params.id);
    const event = await storage.getEvent(eventId);
    if (!event) return res.status(404).json({ message: "Event not found" });
    if (event.status === 'ghost' && !(await canAccessGhost(event, userId))) return res.status(404).json({ message: "Event not found" });
    if (event.createdBy !== userId) {
      const profile = await storage.getUserProfile(userId);
      if (!profile?.isAdmin) return res.status(403).json({ message: "Only the event owner can view event costs." });
    }
    try {
      const costs = await storage.getEventCosts(eventId);
      return res.json({ costs, unavailable: false });
    } catch (e: any) {
      if (isMissingTableError(e)) return res.json({ costs: [], unavailable: true });
      return res.status(500).json({ message: e.message || "Failed to load event costs." });
    }
  });

  app.post('/api/events/:id/costs', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const eventId = Number(req.params.id);
    const event = await storage.getEvent(eventId);
    if (!event) return res.status(404).json({ message: "Event not found" });
    if (event.status === 'ghost' && !(await canAccessGhost(event, userId))) return res.status(404).json({ message: "Event not found" });
    if (event.createdBy !== userId) {
      const profile = await storage.getUserProfile(userId);
      if (!profile?.isAdmin) return res.status(403).json({ message: "Only the event owner can log event costs." });
    }
    const { category, customLabel, amountCents } = req.body || {};
    if (typeof category !== 'string' || !EVENT_COST_VALUES.has(category)) {
      return res.status(400).json({ message: "A valid cost category is required." });
    }
    const label = typeof customLabel === 'string' ? customLabel.trim() : '';
    if (category === 'custom' && !label) {
      return res.status(400).json({ message: "Name the custom cost category." });
    }
    if (!Number.isInteger(amountCents) || amountCents < 0 || amountCents > 100000000) {
      return res.status(400).json({ message: "Enter a valid cost amount." });
    }
    try {
      const cost = await storage.createEventCost({
        eventId,
        category,
        customLabel: category === 'custom' ? label : null,
        amountCents,
        createdBy: userId,
      });
      return res.status(201).json(cost);
    } catch (e: any) {
      if (isMissingTableError(e)) return res.status(503).json({ message: "Event costs aren't available yet — the setup SQL still needs to be run." });
      return res.status(500).json({ message: e.message || "Failed to save the cost." });
    }
  });

  app.delete('/api/events/:id/costs/:costId', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const eventId = Number(req.params.id);
    const costId = Number(req.params.costId);
    const event = await storage.getEvent(eventId);
    if (!event) return res.status(404).json({ message: "Event not found" });
    if (event.status === 'ghost' && !(await canAccessGhost(event, userId))) return res.status(404).json({ message: "Event not found" });
    if (event.createdBy !== userId) {
      const profile = await storage.getUserProfile(userId);
      if (!profile?.isAdmin) return res.status(403).json({ message: "Only the event owner can delete event costs." });
    }
    try {
      await storage.deleteEventCost(costId, eventId);
      return res.json({ ok: true });
    } catch (e: any) {
      if (isMissingTableError(e)) return res.status(503).json({ message: "Event costs aren't available yet — the setup SQL still needs to be run." });
      return res.status(500).json({ message: e.message || "Failed to delete the cost." });
    }
  });

  // ---- VENDOR REGISTRATIONS ----
  app.get('/api/vendor/registrations', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const regs = await storage.getUserRegistrations(userId);
      const eventIds = [...new Set(regs.map(r => r.eventId))];
      const approvedCounts = await storage.getBulkApprovedRegistrationCounts(eventIds);
      const enriched = await Promise.all(regs.map(async r => {
        const event = await storage.getEvent(r.eventId);
        if (!event) return { ...r, event: null, documents: [] };
        const extraDates = await storage.getEventDates(event.id);
        const documents = r.status === "canceled" || r.status === "rejected"
          ? []
          : await visibleEventDocuments(event, userId);
        const { registrationCode: _registrationCode, ...safeEvent } = event;
        return {
          ...r,
          event: {
            ...safeEvent,
            extraDates,
            vendorSpacesUsed: approvedCounts.get(event.id) || 0,
          },
          documents,
          eventTitle: event.title,
          eventDate: event.date,
          eventLocation: event.location,
        };
      }));
      res.json(enriched);
    } catch (e: any) {
      res.status(500).json({ message: e.message });
    }
  });

  app.patch(api.vendorRegistrations.setManualFeeStatus.path, isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const registrationId = Number(req.params.registrationId);
    if (!Number.isInteger(registrationId)) return res.status(400).json({ message: "Invalid registration." });
    const input = api.vendorRegistrations.setManualFeeStatus.input.parse(req.body);
    const registration = await storage.getVendorRegistrationById(registrationId);
    if (!registration) return res.status(404).json({ message: "Registration not found." });
    if (registration.vendorId !== userId) return res.status(403).json({ message: "You can only update your own registration." });
    const event = await storage.getEvent(registration.eventId);
    if (!event) return res.status(404).json({ message: "Event not found." });
    if (event.vendorRegistrationType === 'vendorgrid') {
      return res.status(400).json({ message: "VendorGrid payment status updates automatically." });
    }
    const updated = await storage.updateManualFeeStatus(registrationId, input.paid);
    res.json(updated);
  });

  app.get(api.vendorRegistrations.listByEvent.path, async (req, res) => {
    const eventId = Number(req.params.eventId);
    const event = await storage.getEvent(eventId);
    if (!event) return res.status(404).json({ message: "Event not found" });
    const requesterId = (req as any).user?.claims?.sub;
    if (event.status === 'ghost' && !(await canAccessGhost(event, requesterId))) return res.status(404).json({ message: "Event not found" });
    const requesterProfile = requesterId ? await storage.getUserProfile(requesterId) : null;
    const isOwnerOrAdmin = requesterProfile?.isAdmin === true || requesterId === event.createdBy;
    const showPublic = (event as any).showApplicantsPublic === true;
    const regs = await storage.getVendorRegistrations(eventId);
    const enriched = await Promise.all(regs.map(async r => {
      const u = await enrichUser(r.vendorId);
      const vp = await storage.getUserProfile(r.vendorId);
      return { ...r, vendorName: vp?.businessName || u.name, vendorAvatar: u.avatar, vendorCategory: vp?.category || null };
    }));
    if (isOwnerOrAdmin) return res.json(enriched);
    // Public view (Fix 17): own records in full; other vendors' booked
    // spots only, with names only when the organizer opted into public
    // applicant names. Amounts, fees, payment intents, and pending or
    // rejected applications never leave the server for other vendors.
    const visible = enriched.flatMap((r: any) =>
      r.vendorId === requesterId
        ? [r]
        : (r.status === 'paid' || r.status === 'approved')
          ? [{
              id: r.id,
              spotId: r.spotId,
              spotName: r.spotName,
              status: 'approved',
              ...(showPublic ? { vendorName: r.vendorName, vendorAvatar: r.vendorAvatar } : {}),
            }]
          : []);
    return res.json(visible);
  });

  app.post(api.vendorRegistrations.create.path, isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const eventId = Number(req.params.eventId);
    const { spotId, spotName, registrationCode } = req.body;
    const event = await storage.getEvent(eventId);
    if (!event) return res.status(404).json({ message: "Event not found" });
    if (event.status === 'ghost' && !(await canAccessGhost(event, userId))) return res.status(404).json({ message: "Event not found" });
    if (!event) return res.status(404).json({ message: "Event not found" });

    const profile = await storage.getUserProfile(userId);

    const existing = await storage.getVendorRegistrationForUser(eventId, userId);
    if (existing) return res.status(409).json({ message: "You are already registered for this event." });

    const hasPro = isPro(profile);

    // Application-form flow: create a pending-approval registration and stop
    if (event.vendorRegistrationType === 'form') {
      const reg = await storage.createVendorRegistration({
        eventId,
        vendorId: userId,
        spotId: spotId || null,
        spotName: spotName || null,
        amountCents: 0,
        feeCents: 0,
        isPro: hasPro,
        status: 'awaiting_approval',
        stripePaymentIntentId: null,
      });
      return res.json(reg);
    }

    const hasValidCode = !!(
      event.registrationCode &&
      registrationCode &&
      registrationCode.trim().toUpperCase() === event.registrationCode.trim().toUpperCase()
    );

    if (registrationCode && !hasValidCode) {
      return res.status(400).json({ message: "Invalid registration code. Please check with the event organizer." });
    }
    const spotPriceCents = hasValidCode ? 0 : (event.spotPrice || 0);
    const feeCents = (hasPro || hasValidCode) ? 0 : Math.round(spotPriceCents * 0.005);
    const reg = await storage.createVendorRegistration({
      eventId,
      vendorId: userId,
      spotId: spotId || null,
      spotName: spotName || null,
      amountCents: spotPriceCents,
      feeCents,
      isPro: hasPro,
      status: spotPriceCents === 0 ? 'paid' : 'pending',
      stripePaymentIntentId: null,
    });

    if (spotPriceCents > 0) {
      // Check if event owner has Square configured
      const ownerProfile = await storage.getUserProfile(event.createdBy);
      if (ownerProfile?.squareAccessToken && ownerProfile?.squareLocationId) {
        // Route through owner's Square account
        try {
          const totalCents = spotPriceCents + feeCents;
          const idempotencyKey = `reg-${reg.id}-${Date.now()}`;
          const sqBody = {
            idempotency_key: idempotencyKey,
            quick_pay: {
              name: `Vendor Space${spotName ? `: ${spotName}` : ''} — ${event.title}`,
              price_money: { amount: totalCents, currency: 'USD' },
              location_id: ownerProfile.squareLocationId,
            },
            pre_populated_data: {},
            checkout_options: {
              redirect_url: `${getHost(req)}/events/${eventId}?setup_listing=1`,
            },
          };
          const sqResp = await fetch('https://connect.squareup.com/v2/online-checkout/payment-links', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${ownerProfile.squareAccessToken}`,
              'Square-Version': '2024-01-18',
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(sqBody),
          });
          if (sqResp.ok) {
            const sqData = await sqResp.json() as any;
            const checkoutUrl = sqData?.payment_link?.url;
            if (checkoutUrl) {
              await storage.updateRegistrationStatus(reg.id, 'pending', idempotencyKey);
              return res.json({ ...reg, checkoutUrl, totalCents, feeCents, processor: 'square' });
            }
          }
        } catch (_) { /* fall through to Stripe */ }
      }

      // Stripe payment — route to owner's connected account if available
      const stripe = getStripe();
      if (stripe) {
        try {
          const totalCents = spotPriceCents + feeCents;
          const sessionParams: any = {
            mode: 'payment',
            payment_method_types: ['card'],
            line_items: [{
              price_data: {
                currency: 'usd',
                unit_amount: totalCents,
                product_data: {
                  name: `Vendor Space${spotName ? `: ${spotName}` : ''} — ${event.title}`,
                },
              },
              quantity: 1,
            }],
            metadata: {
              type: 'vendor_space',
              registrationId: String(reg.id),
              eventId: String(eventId),
              vendorId: userId,
            },
            success_url: `${getHost(req)}/events/${eventId}?setup_listing=1`,
            cancel_url: `${getHost(req)}/events/${eventId}`,
          };
          // Route to owner's Stripe Connect account if onboarded
          if (ownerProfile?.stripeConnectAccountId && ownerProfile?.stripeConnectOnboarded) {
            sessionParams.payment_intent_data = {
              transfer_data: { destination: ownerProfile.stripeConnectAccountId },
              ...(feeCents > 0 ? { application_fee_amount: feeCents } : {}),
            };
          }
          const session = await stripe.checkout.sessions.create(sessionParams);
          await storage.updateRegistrationStatus(reg.id, 'pending', session.id);
          return res.json({ ...reg, checkoutUrl: session.url, totalCents, feeCents });
        } catch (e: any) {
          return res.status(500).json({ message: e.message });
        }
      }
    }
    if (spotPriceCents === 0) {
      await storage.updateVendorSpacesUsed(eventId, 1);
    }
    res.json(reg);
  });

  // ---- PROFILE VIEW TRACKING ----
  app.post('/api/profile/:userId/view', isAuthenticated, async (req: any, res) => {
    const viewerUserId = req.user.claims.sub;
    const { userId } = req.params;
    await storage.recordProfileView(userId, viewerUserId);
    res.json({ ok: true });
  });

  app.get('/api/profile/:userId/views', isAuthenticated, async (req: any, res) => {
    const requesterId = req.user.claims.sub;
    const { userId } = req.params;
    const requesterProfile = await storage.getUserProfile(requesterId);
    if (userId !== requesterId && !requesterProfile?.isAdmin) return res.status(403).json({ message: "Forbidden" });
    const count = await storage.getProfileViewCount(userId);
    res.json({ count });
  });

  // ---- VENDOR ANALYTICS ----
  app.get('/api/vendor/analytics', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const profile = await storage.getUserProfile(userId);
    const isVendorPro = isPro(profile);
    if (!isVendorPro) return res.status(403).json({ message: "Vendor Pro required" });
    const analytics = await storage.getVendorAnalytics(userId);
    res.json(analytics);
  });

  // ---- VENDOR INVENTORY ----
  app.get('/api/vendor/inventory/eligible-events', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      if (!(await requirePro(req, res))) return;
      const [ownedEvents, registrations] = await Promise.all([
        storage.getEventsByOwner(userId),
        storage.getUserRegistrations(userId),
      ]);
      const eventsById = new Map(ownedEvents.map(event => [event.id, event]));
      const latestRegistrations = new Map<number, typeof registrations[number]>();
      // Registrations are newest first; a later cancellation or rejection overrides older applications.
      for (const registration of registrations) {
        if (!latestRegistrations.has(registration.eventId)) latestRegistrations.set(registration.eventId, registration);
      }
      for (const registration of latestRegistrations.values()) {
        if (registration.status === 'canceled' || registration.status === 'rejected') continue;
        if (eventsById.has(registration.eventId)) continue;
        const event = await storage.getEvent(registration.eventId);
        if (event) eventsById.set(event.id, event);
      }
      const eligibleEvents = [...eventsById.values()];
      const extraDates = eligibleEvents.length
        ? await storage.getBulkEventDates(eligibleEvents.map(event => event.id))
        : [];
      res.json(eligibleEvents.map(event => ({
        id: event.id,
        title: event.title,
        date: event.date,
        extraDates: extraDates.filter(date => date.eventId === event.id),
      })));
    } catch (e: any) {
      res.status(500).json({ message: e.message || 'Failed to load eligible events' });
    }
  });

  app.get('/api/vendor/inventory', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const profile = await storage.getUserProfile(userId);
    const isVendorPro = isPro(profile);
    if (!isVendorPro) return res.status(403).json({ message: "Vendor Pro required" });
    const eventId = req.query.eventId ? Number(req.query.eventId) : undefined;
    const items = await storage.getVendorInventory(userId, eventId);
    res.json(items);
  });

  app.post('/api/vendor/inventory', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const profile = await storage.getUserProfile(userId);
    const isVendorPro = isPro(profile);
    if (!isVendorPro) return res.status(403).json({ message: "Vendor Pro required" });
    const { eventId, itemName, quantityBrought, quantitySold, priceCents } = req.body;
    if (!itemName) return res.status(400).json({ message: "itemName required" });
    let eventTitle: string | null = null;
    let eventDate: Date | null = null;
    if (eventId) {
      const event = await storage.getEvent(Number(eventId));
      if (event) { eventTitle = event.title; eventDate = event.date; }
    }
    const item = await storage.createVendorInventoryItem(userId, {
      eventId: eventId ? Number(eventId) : null,
      eventTitle,
      eventDate,
      itemName,
      quantityBrought: Number(quantityBrought) || 0,
      quantitySold: Number(quantitySold) || 0,
      priceCents: Number(priceCents) || 0,
    });
    res.json(item);
  });

  app.patch('/api/vendor/inventory/event-item', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      if (!(await requirePro(req, res))) return;
      const { catalogItemId, eventId, itemName, priceCents, quantityAssigned, totalSold, date } = req.body;
      if (!catalogItemId || !eventId) return res.status(400).json({ message: "catalogItemId and eventId required" });
      const catalogItem = await storage.getCatalogItem(Number(catalogItemId));
      if (!catalogItem || catalogItem.vendorId !== userId) return res.status(403).json({ message: "Catalog item not found or not owned by you" });
      await storage.updateEventItem(
        userId,
        Number(catalogItemId),
        Number(eventId),
        {
          ...(itemName !== undefined ? { itemName } : {}),
          ...(priceCents !== undefined ? { priceCents: Number(priceCents) } : {}),
          ...(quantityAssigned !== undefined ? { quantityAssigned: Number(quantityAssigned) } : {}),
          ...(totalSold !== undefined ? { totalSold: Number(totalSold) } : {}),
        },
        date || undefined
      );
      res.json({ ok: true });
    } catch (e: any) { res.status(500).json({ message: e.message }); }
  });

  app.patch('/api/vendor/inventory/:id', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const profile = await storage.getUserProfile(userId);
    const isVendorPro = isPro(profile);
    if (!isVendorPro) return res.status(403).json({ message: "Vendor Pro required" });
    const id = Number(req.params.id);
    const { itemName, quantityBrought, quantitySold, priceCents } = req.body;
    const item = await storage.updateVendorInventoryItem(id, { itemName, quantityBrought, quantitySold, priceCents });
    res.json(item);
  });

  app.delete('/api/vendor/inventory/:id', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const profile = await storage.getUserProfile(userId);
    const isVendorPro = isPro(profile);
    if (!isVendorPro) return res.status(403).json({ message: "Vendor Pro required" });
    await storage.deleteVendorInventoryItem(Number(req.params.id));
    res.json({ ok: true });
  });

  // ---- ROADMAP ----
  app.get('/api/roadmap', async (req, res) => {
    const items = await storage.getRoadmapItems();
    res.json(items);
  });

  app.post('/api/roadmap', isAuthenticated, async (req: any, res) => {
    if (!(await isAdminUser(req.user.claims.sub))) return res.status(403).json({ message: "Forbidden" });
    const { title, description, expectedDate, tiersAffected, status } = req.body;
    if (!title || !description) return res.status(400).json({ message: "title and description required" });
    const item = await storage.createRoadmapItem(req.user.claims.sub, {
      title, description,
      expectedDate: expectedDate || null,
      tiersAffected: Array.isArray(tiersAffected) ? tiersAffected : [],
      status: status || "planned",
    });
    res.json(item);
  });

  app.patch('/api/roadmap/:id', isAuthenticated, async (req: any, res) => {
    if (!(await isAdminUser(req.user.claims.sub))) return res.status(403).json({ message: "Forbidden" });
    const { title, description, expectedDate, tiersAffected, status } = req.body;
    const item = await storage.updateRoadmapItem(Number(req.params.id), {
      title, description,
      expectedDate: expectedDate || null,
      tiersAffected: Array.isArray(tiersAffected) ? tiersAffected : [],
      status,
    });
    res.json(item);
  });

  app.delete('/api/roadmap/:id', isAuthenticated, async (req: any, res) => {
    if (!(await isAdminUser(req.user.claims.sub))) return res.status(403).json({ message: "Forbidden" });
    await storage.deleteRoadmapItem(Number(req.params.id));
    res.json({ ok: true });
  });

  // ---- VENDOR CATALOG ----
  app.get('/api/vendor/catalog', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const profile = await storage.getUserProfile(userId);
    const isVendorPro = isPro(profile);
    if (!isVendorPro) return res.status(403).json({ message: "Vendor Pro required" });
    const items = await storage.getVendorCatalog(userId);
    res.json(items);
  });

  app.post('/api/vendor/catalog', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const profile = await storage.getUserProfile(userId);
    const isVendorPro = isPro(profile);
    if (!isVendorPro) return res.status(403).json({ message: "Vendor Pro required" });
    const { itemName, quantity, priceCents, costCents, imageUrl, images, variations } = req.body;
    if (!itemName) return res.status(400).json({ message: "itemName required" });
    const item = await storage.createVendorCatalogItem(userId, {
      itemName,
      quantity: Number(quantity) || 0,
      priceCents: Number(priceCents) || 0,
      costCents: Number(costCents) || 0,
      imageUrl: imageUrl || null,
      images: Array.isArray(images) ? images : [],
      variations: Array.isArray(variations) ? variations : [],
    });
    res.json(item);
  });

  app.patch('/api/vendor/catalog/:id', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const profile = await storage.getUserProfile(userId);
    const isVendorPro = isPro(profile);
    if (!isVendorPro) return res.status(403).json({ message: "Vendor Pro required" });
    const id = Number(req.params.id);
    const existingItem = await storage.getCatalogItem(id);
    if (!existingItem || existingItem.vendorId !== userId) return res.status(403).json({ message: "Catalog item not found or not owned by you" });
    const { itemName, quantity, priceCents, costCents, imageUrl, images, variations } = req.body;
    const updateData: any = {
      itemName,
      quantity: Number(quantity),
      priceCents: Number(priceCents),
      costCents: Number(costCents) || 0,
      imageUrl: imageUrl || null,
    };
    if (Array.isArray(images)) updateData.images = images;
    if (Array.isArray(variations)) updateData.variations = variations;
    const item = await storage.updateVendorCatalogItem(id, updateData);
    res.json(item);
  });

  app.delete('/api/vendor/catalog/:id', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const profile = await storage.getUserProfile(userId);
    const isVendorPro = isPro(profile);
    if (!isVendorPro) return res.status(403).json({ message: "Vendor Pro required" });
    const itemId = Number(req.params.id);
    const existingItem = await storage.getCatalogItem(itemId);
    if (!existingItem || existingItem.vendorId !== userId) return res.status(403).json({ message: "Catalog item not found or not owned by you" });
    await storage.deleteVendorCatalogItem(itemId);
    res.json({ ok: true });
  });

  app.post('/api/vendor/catalog/:id/assign', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const profile = await storage.getUserProfile(userId);
    const isVendorPro = isPro(profile);
    if (!isVendorPro) return res.status(403).json({ message: "Vendor Pro required" });
    const catalogItemId = Number(req.params.id);
    const { eventId, quantityAssigned, afterMarketReport } = req.body;
    const targetEventId = Number(eventId);
    if (!Number.isInteger(targetEventId) || targetEventId <= 0 || quantityAssigned === undefined) return res.status(400).json({ message: "Valid eventId and quantityAssigned required" });
    // Ownership check: ensure this catalog item belongs to the requesting vendor
    const catalogItem = await storage.getCatalogItem(catalogItemId);
    if (!catalogItem || catalogItem.vendorId !== userId) return res.status(403).json({ message: "Catalog item not found or not owned by you" });
    const event = await storage.getEvent(targetEventId);
    if (!event) return res.status(404).json({ message: "Event not found" });
    if (event.createdBy !== userId) {
      const registrations = await storage.getUserRegistrations(userId);
      const latestRegistration = registrations.find(registration => registration.eventId === targetEventId);
      if (!latestRegistration || latestRegistration.status === 'canceled' || latestRegistration.status === 'rejected') {
        return res.status(403).json({ message: "You can only allocate inventory to events you own or have applied to vend at." });
      }
    }
    const assignment = await storage.assignCatalogItemToEvent(catalogItemId, targetEventId, userId, Number(quantityAssigned), afterMarketReport === true);

    // Auto-create or update the inventory tracker entry for this event
    if (catalogItem) {
      const ev = event;
      const existing = await storage.getVendorInventoryByNameAndEvent(userId, targetEventId, catalogItem.itemName);
      if (existing) {
        await storage.updateVendorInventoryItem(existing.id, { quantityBrought: Number(quantityAssigned) });
      } else {
        await storage.createVendorInventoryItem(userId, {
          eventId: targetEventId,
          eventTitle: ev?.title || null,
          eventDate: ev?.date || null,
          itemName: catalogItem.itemName,
          quantityBrought: Number(quantityAssigned),
          quantitySold: 0,
          priceCents: catalogItem.priceCents,
        });
      }
    }

    res.json(assignment);
  });

  app.delete('/api/vendor/catalog/:id/assign/:eventId', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const profile = await storage.getUserProfile(userId);
    const isVendorPro = isPro(profile);
    if (!isVendorPro) return res.status(403).json({ message: "Vendor Pro required" });
    const catalogItemId = Number(req.params.id);
    const eid = Number(req.params.eventId);

    // Ownership check before removing assignment
    const catalogItem = await storage.getCatalogItem(catalogItemId);
    if (!catalogItem || catalogItem.vendorId !== userId) return res.status(403).json({ message: "Catalog item not found or not owned by you" });

    // Remove matching inventory entry (only if no sales have been logged)
    if (catalogItem) {
      const existing = await storage.getVendorInventoryByNameAndEvent(userId, eid, catalogItem.itemName);
      if (existing && existing.quantitySold === 0) {
        await storage.deleteVendorInventoryItem(existing.id);
      }
    }

    await storage.removeCatalogItemFromEvent(catalogItemId, eid);
    res.json({ ok: true });
  });

  // ---- CATALOG IMAGE UPLOAD ----
  app.post('/api/vendor/catalog/upload-image', isAuthenticated, upload.single("file"), async (req: any, res) => {
    try {
      if (!(await requirePro(req, res))) return;
      const userId = req.user.claims.sub;
      const supabase = getStorageClient();
      if (!supabase) return res.status(503).json({ message: "Storage not configured" });
      if (!req.file) return res.status(400).json({ message: "No file uploaded" });
      const ext = path.extname(req.file.originalname) || ".jpg";
      const storagePath = `catalog-images/${userId}/${Date.now()}${ext}`;
      const { error } = await supabase.storage
        .from(UPLOAD_BUCKET)
        .upload(storagePath, req.file.buffer, { contentType: req.file.mimetype, upsert: false });
      if (error) return res.status(500).json({ message: error.message });
      const { data: urlData } = supabase.storage.from(UPLOAD_BUCKET).getPublicUrl(storagePath);
      res.json({ url: urlData.publicUrl });
    } catch (e: any) { res.status(500).json({ message: e.message }); }
  });

  // ---- INVENTORY SALES ROUTES ----
  app.post('/api/vendor/inventory/sales', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      if (!(await requirePro(req, res))) return;
      const { catalogItemId, eventId, quantitySold, date } = req.body;
      if (!catalogItemId || !eventId || quantitySold === undefined) {
        return res.status(400).json({ message: "catalogItemId, eventId and quantitySold required" });
      }
      const catId = Number(catalogItemId);
      const evId = Number(eventId);
      const qty = Number(quantitySold);
      if (qty <= 0) return res.status(400).json({ message: "quantitySold must be positive" });

      // Verify the catalog item belongs to this vendor
      const item = await storage.getCatalogItem(catId);
      if (!item || item.vendorId !== userId) {
        return res.status(403).json({ message: "Catalog item not found or not owned by you" });
      }

      // Verify the item is assigned to this event
      const assignResult = await pool.query<any>(
        `SELECT quantity_assigned FROM vendor_catalog_assignments WHERE catalog_item_id = $1 AND event_id = $2 AND vendor_id = $3`,
        [catId, evId, userId]
      );
      if (!assignResult.rows[0]) {
        return res.status(400).json({ message: "Item is not assigned to this event" });
      }
      const quantityAssigned: number = assignResult.rows[0].quantity_assigned;

      // Verify remaining stock is sufficient — scope to date when a day filter is active
      let soldResult: any;
      if (date) {
        soldResult = await pool.query<any>(
          `SELECT COALESCE(SUM(quantity_sold),0)::int AS total FROM vendor_inventory_sales WHERE catalog_item_id = $1 AND event_id = $2 AND vendor_id = $3 AND sold_at >= $4::date AND sold_at < ($4::date + INTERVAL '1 day')`,
          [catId, evId, userId, date]
        );
      } else {
        soldResult = await pool.query<any>(
          `SELECT COALESCE(SUM(quantity_sold),0)::int AS total FROM vendor_inventory_sales WHERE catalog_item_id = $1 AND event_id = $2 AND vendor_id = $3`,
          [catId, evId, userId]
        );
      }
      const alreadySold: number = soldResult.rows[0]?.total ?? 0;
      const remaining = quantityAssigned - alreadySold;
      if (qty > remaining) {
        return res.status(400).json({ message: `Only ${remaining} unit(s) remaining — cannot log ${qty}` });
      }

      const sale = await storage.logInventorySale(userId, catId, evId, qty, date || undefined);
      res.json(sale);
    } catch (e: any) { res.status(500).json({ message: e.message }); }
  });

  app.get('/api/vendor/inventory/sales', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      if (!(await requirePro(req, res))) return;
      const eventId = req.query.eventId ? Number(req.query.eventId) : undefined;
      const sales = await storage.getInventorySales(userId, eventId);
      res.json(sales);
    } catch (e: any) { res.status(500).json({ message: e.message }); }
  });

  app.get('/api/vendor/inventory/event-summary/:eventId', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      if (!(await requirePro(req, res))) return;
      const eventId = Number(req.params.eventId);
      const forDate = req.query.date ? new Date(req.query.date as string) : undefined;
      const summary = await storage.getEventInventorySummary(userId, eventId, forDate);
      res.json(summary);
    } catch (e: any) { res.status(500).json({ message: e.message }); }
  });

  // Spec-contract alias: /api/vendor/inventory/event/:eventId
  app.get('/api/vendor/inventory/event/:eventId', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      if (!(await requirePro(req, res))) return;
      const eventId = Number(req.params.eventId);
      const forDate = req.query.date ? new Date(req.query.date as string) : undefined;
      const summary = await storage.getEventInventorySummary(userId, eventId, forDate);
      res.json(summary);
    } catch (e: any) { res.status(500).json({ message: e.message }); }
  });

  // Year-scoped inventory analysis (Pareto + per-event stock recommendations).
  app.get('/api/vendor/inventory/analysis', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      if (!(await requirePro(req, res))) return;
      const years = await storage.getAnalysisYears(userId);
      const rawYear = req.query.year ? Number(req.query.year) : NaN;
      const year = Number.isInteger(rawYear) && rawYear >= 1000 && rawYear <= 9999
        ? rawYear
        : (years[0] ?? new Date().getFullYear());
      const analysis = await storage.getInventoryAnalysis(userId, year);
      res.json({ year, years, rows: analysis.rows, orphanSales: analysis.orphanSales });
    } catch (e: any) { res.status(500).json({ message: e.message }); }
  });

  // ---- ADMIN ROUTES ----
  app.get(api.admin.getSettings.path, isAuthenticated, async (req: any, res) => {
    if (!(await isAdminUser(req.user.claims.sub))) return res.status(403).json({ message: "Forbidden" });
    const settings = await storage.getAdminSettings();
    res.json(settings);
  });

  app.post(api.admin.upsertSetting.path, isAuthenticated, async (req: any, res) => {
    if (!(await isAdminUser(req.user.claims.sub))) return res.status(403).json({ message: "Forbidden" });
    const { key, value } = api.admin.upsertSetting.input.parse(req.body);
    await storage.upsertAdminSetting(key, value);
    res.json({ key, value });
  });

  // ---- Welcome Letter Templates ----
  async function sendWelcomeLetterIfEnabled(userId: string, tier: 'free' | 'pro') {
    try {
      const key = tier === 'pro' ? 'welcome_letter_pro' : 'welcome_letter_free';
      const raw = await storage.getAdminSetting(key);
      if (!raw) return;
      const tmpl = JSON.parse(raw) as { title: string; message: string; enabled: boolean };
      if (!tmpl.enabled || !tmpl.title || !tmpl.message) return;
      await storage.createNotification({
        userId,
        type: 'welcome',
        title: tmpl.title,
        message: tmpl.message,
      });
    } catch (e) {
      console.error('sendWelcomeLetterIfEnabled error:', e);
    }
  }

  app.get('/api/admin/welcome-letters', isAuthenticated, async (req: any, res) => {
    if (!(await isAdminUser(req.user.claims.sub))) return res.status(403).json({ message: "Forbidden" });
    const freeRaw = await storage.getAdminSetting('welcome_letter_free');
    const proRaw = await storage.getAdminSetting('welcome_letter_pro');
    const defaults = { title: '', message: '', enabled: false };
    res.json({
      free: freeRaw ? JSON.parse(freeRaw) : defaults,
      pro: proRaw ? JSON.parse(proRaw) : defaults,
    });
  });

  app.put('/api/admin/welcome-letters/:tier', isAuthenticated, async (req: any, res) => {
    if (!(await isAdminUser(req.user.claims.sub))) return res.status(403).json({ message: "Forbidden" });
    const { tier } = req.params;
    if (!['free', 'pro'].includes(tier)) return res.status(400).json({ message: "tier must be free or pro" });
    const { title, message, enabled } = req.body;
    if (!title || !message) return res.status(400).json({ message: "title and message required" });
    const key = tier === 'pro' ? 'welcome_letter_pro' : 'welcome_letter_free';
    const value = JSON.stringify({ title, message, enabled: !!enabled });
    await storage.upsertAdminSetting(key, value);
    res.json({ tier, title, message, enabled: !!enabled });
  });

  app.get(api.admin.getUsers.path, isAuthenticated, async (req: any, res) => {
    if (!(await isAdminUser(req.user.claims.sub))) return res.status(403).json({ message: "Forbidden" });
    const profiles = await storage.getAllUserProfiles();
    const enriched = await Promise.all(profiles.map(async (p) => {
      const user = await authStorage.getUser(p.userId);
      return { ...p, user };
    }));
    res.json(enriched);
  });

  app.post(api.admin.setUserAdmin.path, isAuthenticated, async (req: any, res) => {
    if (!(await isAdminUser(req.user.claims.sub))) return res.status(403).json({ message: "Forbidden" });
    const { userId } = req.params;
    const { isAdmin } = req.body;
    await storage.setAdminFlag(userId, isAdmin);
    res.json({ success: true });
  });

  app.get(api.admin.getStats.path, isAuthenticated, async (req: any, res) => {
    if (!(await isAdminUser(req.user.claims.sub))) return res.status(403).json({ message: "Forbidden" });
    const stats = await storage.getAdminStats();

    // Pull actual subscription revenue from Stripe paid invoices
    let stripeSubscriptionRevenueCents = 0;
    try {
      const stripe = getStripe();
      if (stripe) {
        // Page through all paid invoices and sum amount_paid (already excludes refunds via Stripe's net)
        let hasMore = true;
        let startingAfter: string | undefined = undefined;
        while (hasMore) {
          const page = await stripe.invoices.list({
            status: 'paid',
            limit: 100,
            ...(startingAfter ? { starting_after: startingAfter } : {}),
          });
          for (const inv of page.data) {
            stripeSubscriptionRevenueCents += inv.amount_paid;
          }
          hasMore = page.has_more;
          if (page.data.length > 0) {
            startingAfter = page.data[page.data.length - 1].id;
          }
        }
      }
    } catch (e) {
      req.log.warn({ err: e }, 'Failed to fetch Stripe invoice revenue for admin stats');
    }

    // Monthly run-rate from live Stripe subscriptions: a monthly price
    // counts as-is, an annual price counts / 12. There is one Pro level —
    // monthly vs annual is only the billing length — so the old
    // count × $14.95 estimate overstated annual members. Falls back to
    // the stored estimate on any Stripe error.
    let estimatedMonthlyProRevenueCents = stats.estimatedMonthlyProRevenueCents ?? 0;
    try {
      const stripe = getStripe();
      if (stripe) {
        const subs = await stripe.subscriptions.list({ status: 'all', limit: 100 });
        let runRate = 0;
        for (const sub of subs.data) {
          if (sub.status !== 'active' && sub.status !== 'trialing') continue;
          for (const item of sub.items.data) {
            const price = item.price as Stripe.Price;
            if (!price?.unit_amount) continue;
            runRate += price.recurring?.interval === 'year' ? Math.round(price.unit_amount / 12) : price.unit_amount;
          }
        }
        estimatedMonthlyProRevenueCents = runRate;
      }
    } catch (e) {
      req.log.warn({ err: e }, 'Failed to fetch Stripe subscription run-rate for admin stats');
    }

    res.json({
      ...stats,
      stripeSubscriptionRevenueCents,
      estimatedMonthlyProRevenueCents,
      // Combined total: booth registration fees + Stripe subscription payments
      totalRevenueCents: (stats.totalRevenueCents || 0) + stripeSubscriptionRevenueCents,
    });
  });

  app.get(api.admin.getEvents.path, isAuthenticated, async (req: any, res) => {
    if (!(await isAdminUser(req.user.claims.sub))) return res.status(403).json({ message: "Forbidden" });
    // Admin list includes ghosts (marked in the UI) but never drafts,
    // preserving the existing draft separation.
    const allEvents = await storage.getAdminEvents();
    const enriched = await Promise.all(allEvents.map(async e => {
      const creator = await enrichUser(e.createdBy);
      const attendance = await storage.getEventAttendance(e.id);
      return { ...e, creatorName: creator.name, attendingCount: attendance.filter(a => a.status === 'attending').length };
    }));
    res.json(enriched);
  });

  app.delete(api.admin.deleteEvent.path, isAuthenticated, async (req: any, res) => {
    if (!(await isAdminUser(req.user.claims.sub))) return res.status(403).json({ message: "Forbidden" });
    const id = Number(req.params.id);
    await storage.deleteEvent(id);
    res.status(204).end();
  });

  app.get(api.admin.getRegistrations.path, isAuthenticated, async (req: any, res) => {
    if (!(await isAdminUser(req.user.claims.sub))) return res.status(403).json({ message: "Forbidden" });
    const regs = await storage.getAllRegistrations();
    const enriched = await Promise.all(regs.map(async r => {
      const u = await enrichUser(r.vendorId);
      const event = await storage.getEvent(r.eventId);
      return { ...r, vendorName: u.name, eventTitle: event?.title };
    }));
    res.json(enriched);
  });

  app.get(api.admin.getAnalytics.path, isAuthenticated, async (req: any, res) => {
    const requesterId = req.user.claims.sub;
    const { userId } = req.params;
    const requesterProfile = await storage.getUserProfile(requesterId);
    const isAdmin = requesterProfile?.isAdmin === true;
    // Admins can view anyone's analytics; anyone can view their own, but
    // only Pro users and users who own at least one event may use it — a
    // claimed market's free owner gets analytics for their market.
    if (!isAdmin && requesterId !== userId) {
      return res.status(403).json({ message: "Pro subscription required to view analytics." });
    }
    if (!isAdmin && !isPro(requesterProfile) && !(await ownsAnyEvent(requesterId))) {
      return res.status(403).json({ message: "Pro subscription required to view analytics." });
    }
    const ownerEvents = await storage.getEventsByOwner(userId);
    if (ownerEvents.length === 0) return res.json({ vendors: [], repeatVendors: [], avgAttending: 0, avgInterested: 0 });
    const vendorCounts: Record<string, { count: number; name: string }> = {};
    let totalAttending = 0, totalInterested = 0;
    for (const event of ownerEvents) {
      const posts = await storage.getVendorPosts(event.id);
      const attendance = await storage.getEventAttendance(event.id);
      totalAttending += attendance.filter(a => a.status === 'attending').length;
      totalInterested += attendance.filter(a => a.status === 'interested').length;
      for (const p of posts) {
        if (!vendorCounts[p.vendorId]) {
          const u = await enrichUser(p.vendorId);
          vendorCounts[p.vendorId] = { count: 0, name: u.name || 'Unknown' };
        }
        vendorCounts[p.vendorId].count++;
      }
    }
    const vendors = Object.entries(vendorCounts).map(([id, v]) => ({ id, name: v.name, eventCount: v.count }));
    const repeatVendors = vendors.filter(v => v.eventCount >= 2);
    res.json({
      vendors,
      repeatVendors,
      totalEvents: ownerEvents.length,
      avgAttending: ownerEvents.length ? Math.round(totalAttending / ownerEvents.length * 10) / 10 : 0,
      avgInterested: ownerEvents.length ? Math.round(totalInterested / ownerEvents.length * 10) / 10 : 0,
    });
  });

  // Claim admin via ADMIN_EMAILS env var
  app.post('/api/admin/claim', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const user = await authStorage.getUser(userId);
    const adminEmails = (process.env.ADMIN_EMAILS || '').split(',').map(e => e.trim().toLowerCase());
    if (!user?.email || !adminEmails.includes(user.email.toLowerCase())) {
      return res.status(403).json({ message: "Not authorized as admin." });
    }
    await storage.setAdminFlag(userId, true);
    res.json({ success: true });
  });

  // ---- PAYMENT PROCESSOR CONNECTION (Stripe Connect / Square) ----

  // A caller-supplied return path for the Stripe onboarding flow (e.g. the
  // event manage page). Same-origin paths only: must start with a single "/"
  // so it can never redirect the owner off VendorGrid. Anything else falls
  // back to the profile payments tab, the historical default.
  const safeConnectReturnTo = (value: unknown) =>
    typeof value === 'string' && value.startsWith('/') && !value.startsWith('//')
      ? value
      : '/profile?connect=stripe&result=success';

  // Get current user's payment connection status
  app.get('/api/connect/status', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const profile = await storage.getUserProfile(userId);
    if (!profile) return res.status(404).json({ message: "Profile not found" });
    if (!isPro(profile) && !(await ownsAnyEvent(userId))) return res.status(403).json({ message: "Pro subscription required" });
    res.json({
      stripe: profile.stripeConnectAccountId ? {
        accountId: profile.stripeConnectAccountId,
        onboarded: profile.stripeConnectOnboarded || false,
      } : null,
      square: (profile.squareLocationId) ? {
        locationId: profile.squareLocationId,
        connected: true,
      } : null,
    });
  });

  // Start Stripe Connect Express onboarding
  app.post('/api/connect/stripe/start', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const profile = await storage.getUserProfile(userId);
    if (!isPro(profile) && !(await ownsAnyEvent(userId))) return res.status(403).json({ message: "Pro subscription required" });
    const stripe = getStripe();
    if (!stripe) return res.status(503).json({ message: "Stripe not configured." });
    try {
      let accountId = profile?.stripeConnectAccountId;
      if (!accountId) {
        const account = await stripe.accounts.create({
          type: 'express',
          capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
        });
        accountId = account.id;
        await storage.upsertUserProfile(userId, { stripeConnectAccountId: accountId, stripeConnectOnboarded: false });
      }
      const host = getHost(req);
      const returnTo = safeConnectReturnTo((req.body || {}).returnTo);
      const link = await stripe.accountLinks.create({
        account: accountId,
        type: 'account_onboarding',
        return_url: `${host}${returnTo}`,
        refresh_url: `${host}/api/connect/stripe/refresh?userId=${userId}&returnTo=${encodeURIComponent(returnTo)}`,
      });
      res.json({ url: link.url });
    } catch (e: any) {
      res.status(500).json({ message: e.message });
    }
  });

  // Refresh expired Stripe Connect onboarding link
  app.get('/api/connect/stripe/refresh', async (req: any, res) => {
    const { userId } = req.query;
    const returnTo = safeConnectReturnTo(req.query.returnTo);
    if (!userId) return res.redirect('/profile');
    const profile = await storage.getUserProfile(userId as string);
    const accountId = profile?.stripeConnectAccountId;
    if (!accountId) return res.redirect(returnTo);
    const stripe = getStripe();
    if (!stripe) return res.redirect(returnTo);
    try {
      const host = `${req.protocol}://${req.hostname}`;
      const link = await stripe.accountLinks.create({
        account: accountId,
        type: 'account_onboarding',
        return_url: `${host}${returnTo}`,
        refresh_url: `${host}/api/connect/stripe/refresh?userId=${userId}&returnTo=${encodeURIComponent(returnTo)}`,
      });
      res.redirect(link.url);
    } catch {
      res.redirect(returnTo);
    }
  });

  // Verify and mark Stripe Connect onboarding complete
  app.post('/api/connect/stripe/verify', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const profile = await storage.getUserProfile(userId);
    const accountId = profile?.stripeConnectAccountId;
    if (!accountId) return res.status(400).json({ message: "No Stripe Connect account found" });
    const stripe = getStripe();
    if (!stripe) return res.status(503).json({ message: "Stripe not configured" });
    try {
      const account = await stripe.accounts.retrieve(accountId);
      const onboarded = account.details_submitted && !account.requirements?.currently_due?.length;
      await storage.upsertUserProfile(userId, { stripeConnectOnboarded: onboarded || false });
      res.json({ onboarded, accountId });
    } catch (e: any) {
      res.status(500).json({ message: e.message });
    }
  });

  // Disconnect Stripe Connect
  app.delete('/api/connect/stripe', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const profile = await storage.getUserProfile(userId);
    if (!isPro(profile) && !(await ownsAnyEvent(userId))) return res.status(403).json({ message: "Pro subscription required" });
    await storage.upsertUserProfile(userId, { stripeConnectAccountId: undefined as any, stripeConnectOnboarded: false });
    res.json({ ok: true });
  });

  // Save Square credentials
  app.post('/api/connect/square', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const profile = await storage.getUserProfile(userId);
    if (!isPro(profile) && !(await ownsAnyEvent(userId))) return res.status(403).json({ message: "Pro subscription required" });
    const { accessToken, locationId } = req.body;
    if (!accessToken || !locationId) return res.status(400).json({ message: "Access token and location ID are required" });
    // Verify credentials by calling Square API
    try {
      const resp = await fetch(`https://connect.squareup.com/v2/locations/${locationId}`, {
        headers: { Authorization: `Bearer ${accessToken}`, 'Square-Version': '2024-01-18' },
      });
      if (!resp.ok) return res.status(400).json({ message: "Invalid Square credentials. Please check your access token and location ID." });
      await storage.upsertUserProfile(userId, { squareAccessToken: accessToken, squareLocationId: locationId });
      res.json({ ok: true });
    } catch (e: any) {
      res.status(500).json({ message: e.message });
    }
  });

  // Disconnect Square
  app.delete('/api/connect/square', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const profile = await storage.getUserProfile(userId);
    if (!isPro(profile) && !(await ownsAnyEvent(userId))) return res.status(403).json({ message: "Pro subscription required" });
    await storage.upsertUserProfile(userId, { squareAccessToken: undefined as any, squareLocationId: undefined as any });
    res.json({ ok: true });
  });

  // ---- STRIPE ROUTES ----
  app.get(api.stripe.subscriptionStatus.path, isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const profile = await storage.getUserProfile(userId);
    res.json({ status: profile?.subscriptionStatus || 'inactive', tier: profile?.subscriptionTier || 'free', subscriptionId: profile?.stripeSubscriptionId });
  });

  app.post(api.stripe.acceptTerms.path, isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const { tier } = req.body;
    if (!tier) return res.status(400).json({ message: "Tier required." });
    await storage.acceptTerms(userId, tier);
    res.json({ success: true });
  });

  app.post(api.stripe.checkout.path, isAuthenticated, async (req: any, res) => {
    const stripe = getStripe();
    if (!stripe) return res.status(503).json({ message: "Stripe not configured. Set STRIPE_SECRET_KEY in environment secrets." });
    const checkoutInput = api.stripe.checkout.input.safeParse(req.body);
    if (!checkoutInput.success) return res.status(400).json({ message: "Invalid subscription selection." });
    const { tier, billingInterval, promoCode, returnTo } = checkoutInput.data;
    const tierInfo = PRO_TIERS[tier as keyof typeof PRO_TIERS];
    if (!tierInfo) return res.status(400).json({ message: "Invalid tier." });
    const userId = req.user.claims.sub;
    const user = await authStorage.getUser(userId);
    await storage.acceptTerms(userId, tier);

    let redeemedPromo: any = null;
    let stripeCouponId: string | null = null;
    let referralCode: any = null;

    if (promoCode) {
      const validation = await storage.validatePromoCode(promoCode, tier);
      if (!validation.valid) return res.status(400).json({ message: validation.error });
      if (validation.promoCode?.type === 'referral') {
        const refValidation = await storage.validateReferralCode(promoCode, userId);
        if (!refValidation.valid) return res.status(400).json({ message: refValidation.error });
        referralCode = refValidation.promoCode;
      } else if (validation.promoCode?.type === 'discount') {
        const discount = validation.promoCode.discountPercent || 0;
        redeemedPromo = validation.promoCode;

        // Build Stripe coupon duration based on discountDurationMonths set on the promo code
        let couponParams: Stripe.CouponCreateParams;
        const durationMonths = validation.promoCode.discountDurationMonths;
        if (durationMonths && durationMonths > 0) {
          couponParams = {
            percent_off: discount,
            duration: 'repeating',
            duration_in_months: durationMonths,
            name: `${validation.promoCode.code} — ${discount}% off (${durationMonths}mo)`,
          };
        } else {
          couponParams = {
            percent_off: discount,
            duration: 'forever',
            name: `${validation.promoCode.code} — ${discount}% off`,
          };
        }

        const coupon = await stripe.coupons.create(couponParams);
        stripeCouponId = coupon.id;
      }
    }

    try {
      const profile = await storage.getUserProfile(userId);
      const isAnnual = billingInterval === 'year';
      const amount = isAnnual ? 9900 : tierInfo.price;
      const intervalLabel = isAnnual ? 'Annual' : 'Monthly';
      const sessionParams: Stripe.Checkout.SessionCreateParams = {
        mode: 'subscription',
        payment_method_types: ['card'],
        line_items: [{
          price_data: {
            currency: 'usd',
            product_data: { name: `${tierInfo.label} — ${intervalLabel} Subscription` },
            unit_amount: amount,
            recurring: { interval: billingInterval },
          },
          quantity: 1,
        }],
        subscription_data: {
          // A referral gift code stretches the trial: 14 days + 1 free month.
          trial_period_days: referralCode ? 44 : 14,
          metadata: referralCode
            ? { userId, tier, billingInterval, referralCodeId: String(referralCode.id), referrerId: referralCode.createdBy }
            : { userId, tier, billingInterval },
        },
        success_url: subscriptionSuccessUrl(getHost(req), tier, returnTo),
        cancel_url: `${getHost(req)}/upgrade`,
        metadata: referralCode
          ? { userId, tier, billingInterval, referralCodeId: String(referralCode.id), referrerId: referralCode.createdBy }
          : { userId, tier, billingInterval },
      };
      if (stripeCouponId) {
        sessionParams.discounts = [{ coupon: stripeCouponId }];
      }
      if (user?.email) sessionParams.customer_email = user.email;
      if (profile?.stripeCustomerId) {
        delete sessionParams.customer_email;
        sessionParams.customer = profile.stripeCustomerId;
      }
      const session = await stripe.checkout.sessions.create(sessionParams);
      if (!session.url) return res.status(500).json({ message: "Failed to create Stripe checkout session." });
      // Discount codes redeem at session creation (existing behavior). Referral
      // codes redeem at checkout.session.completed instead, so an abandoned
      // checkout doesn't count as a use.
      if (redeemedPromo) await storage.redeemPromoCode(promoCode, userId, tier);
      res.json({ url: session.url });
    } catch (e: any) {
      console.error('Stripe checkout error:', e);
      return res.status(500).json({ message: e.message || "Stripe error" });
    }
  });

  app.post(api.stripe.manageSubscription.path, isAuthenticated, async (req: any, res) => {
    const stripe = getStripe();
    if (!stripe) return res.status(503).json({ message: "Stripe not configured." });
    const userId = req.user.claims.sub;
    const profile = await storage.getUserProfile(userId);
    if (!profile?.stripeCustomerId) {
      return res.json({ url: `${getHost(req)}/upgrade` });
    }
    try {
      const session = await stripe.billingPortal.sessions.create({
        customer: profile.stripeCustomerId,
        return_url: `${getHost(req)}/profile`,
      });
      res.json({ url: session.url });
    } catch (e: any) {
      console.error('Stripe portal error:', e);
      return res.status(500).json({ message: e.message || "Could not open billing portal." });
    }
  });

  // Stripe webhook
  app.post('/api/stripe/webhook', async (req: any, res) => {
    const stripe = getStripe();
    if (!stripe) return res.status(503).json({ message: "Stripe not configured." });
    const sig = req.headers['stripe-signature'];
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
    let event: Stripe.Event;
    try {
      if (webhookSecret && sig) {
        event = stripe.webhooks.constructEvent(req.rawBody as Buffer, sig, webhookSecret);
      } else {
        event = req.body as Stripe.Event;
      }
    } catch (e: any) {
      console.error('Stripe webhook signature error:', e.message);
      return res.status(400).json({ message: `Webhook error: ${e.message}` });
    }

    try {
      switch (event.type) {
        case 'checkout.session.completed': {
          const session = event.data.object as Stripe.Checkout.Session;
          const type = session.metadata?.type;

          if (type === 'vendor_space') {
            const registrationId = Number(session.metadata?.registrationId);
            if (registrationId) {
              await storage.updateRegistrationStatus(registrationId, 'paid', session.id);
              const eventId = Number(session.metadata?.eventId);
              if (eventId) await storage.updateVendorSpacesUsed(eventId, 1);
            }
          } else {
            const userId = session.metadata?.userId;
            const tier = session.metadata?.tier;
            if (userId && tier && ['vendor_pro', 'event_owner_pro'].includes(tier)) {
              const customerId = typeof session.customer === 'string' ? session.customer : session.customer?.id;
              const subscriptionId = typeof session.subscription === 'string' ? session.subscription : session.subscription?.id;
              await storage.upsertUserProfile(userId, {
                subscriptionTier: tier as any,
                subscriptionStatus: 'active',
                stripeCustomerId: customerId || undefined,
                stripeSubscriptionId: subscriptionId || undefined,
                profileType: tierToProfileType(tier) as any,
              });
              // A referred signup counts as a code use once the subscription
              // actually exists — not when the checkout session was created.
              if (session.metadata?.referralCodeId) {
                await storage.recordReferralRedemption(Number(session.metadata.referralCodeId), userId, tier);
              }
              sendWelcomeLetterIfEnabled(userId, 'pro');
            }
          }
          break;
        }
        case 'invoice.paid': {
          const invoice = event.data.object as Stripe.Invoice;
          // The subscription id lives on `subscription` in older API versions
          // and under `parent.subscription_details` in newer ones — read both.
          const invoiceWithSub = invoice as Stripe.Invoice & {
            subscription?: string | { id: string } | null;
            parent?: { subscription_details?: { subscription?: string | null } | null } | null;
          };
          const rawSub = invoiceWithSub.subscription;
          const subId = typeof rawSub === 'string' ? rawSub : rawSub?.id
            ?? invoiceWithSub.parent?.subscription_details?.subscription ?? undefined;
          // Only the FIRST paid invoice of a referred subscription earns the
          // referrer a free month. billing_reason is 'subscription_cycle' when
          // a trial converts; 'subscription_create' is accepted defensively.
          // The referral_rewards row (unique per subscription) makes this
          // idempotent across webhook redeliveries, and banked free months
          // are uncapped by design — a prolific referrer can earn a lifetime
          // free account.
          if (subId && invoice.amount_paid > 0 &&
              (invoice.billing_reason === 'subscription_cycle' || invoice.billing_reason === 'subscription_create')) {
            const existing = await storage.getReferralRewardForSubscription(subId);
            if (!existing) {
              const sub = await stripe.subscriptions.retrieve(subId);
              const referralCodeId = sub.metadata?.referralCodeId;
              const referrerId = sub.metadata?.referrerId;
              const referredUserId = sub.metadata?.userId;
              if (referralCodeId && referrerId && referredUserId) {
                const referrerProfile = await storage.getUserProfile(referrerId);
                // A free month, not a Stripe credit: extend the referrer's
                // paid period by one month. Anchored at whichever is later
                // (current trial end or current period end) so the free
                // month starts when they would next pay, and multiple
                // rewards bank — each one pushes the free period out
                // another month. Same for monthly and annual referrers:
                // one month of Pro free either way.
                if (referrerProfile?.stripeSubscriptionId) {
                  try {
                    const referrerSub = await stripe.subscriptions.retrieve(referrerProfile.stripeSubscriptionId);
                    if ((referrerSub.status === 'active' || referrerSub.status === 'trialing') && !referrerSub.cancel_at_period_end) {
                      // Stripe SDK 22 keeps the period end on the subscription
                      // item, not the subscription itself.
                      const firstItem = referrerSub.items?.data?.[0] as any;
                      const anchor = Math.max(referrerSub.trial_end ?? 0, firstItem?.current_period_end ?? 0);
                      const newTrialEnd = anchor + 30 * 24 * 60 * 60;
                      await stripe.subscriptions.update(referrerSub.id, { trial_end: newTrialEnd });
                      const price = firstItem?.price;
                      const monthValueCents = price?.recurring?.interval === 'year'
                        ? Math.round((price.unit_amount ?? 9900) / 12)
                        : (price?.unit_amount ?? 1495);
                      await storage.recordReferralReward({
                        referralCodeId: Number(referralCodeId),
                        referrerUserId: referrerId,
                        referredUserId,
                        stripeSubscriptionId: subId,
                        amountCents: monthValueCents,
                      });
                    }
                  } catch (e) {
                    req.log.warn({ err: e, referrerId }, 'Failed to grant referral free month');
                  }
                }
              }
            }
          }
          break;
        }
        case 'customer.subscription.updated': {
          const sub = event.data.object as Stripe.Subscription;
          const customerId = typeof sub.customer === 'string' ? sub.customer : sub.customer?.id;
          if (customerId) {
            const profiles = await storage.getAllUserProfiles();
            const profile = profiles.find(p => p.stripeCustomerId === customerId);
            if (profile) {
              const status = sub.status === 'active' || sub.status === 'trialing' ? 'active' : 'inactive';
              await storage.upsertUserProfile(profile.userId, { stripeSubscriptionId: sub.id, subscriptionStatus: status });
            }
          }
          break;
        }
        case 'customer.subscription.deleted': {
          const sub = event.data.object as Stripe.Subscription;
          const customerId = typeof sub.customer === 'string' ? sub.customer : sub.customer?.id;
          if (customerId) {
            const profiles = await storage.getAllUserProfiles();
            const profile = profiles.find(p => p.stripeCustomerId === customerId);
            if (profile) {
              await storage.upsertUserProfile(profile.userId, {
                subscriptionStatus: 'inactive',
                subscriptionTier: 'free',
                profileType: 'general' as any,
              });
            }
          }
          break;
        }
      }
    } catch (e) {
      console.error('Stripe webhook processing error:', e);
    }
    res.json({ received: true });
  });

  // ---- ADMIN STRIPE ROUTES ----
  app.post('/api/admin/stripe/activate-subscription', isAuthenticated, async (req: any, res) => {
    if (!(await isAdminUser(req.user.claims.sub))) return res.status(403).json({ message: "Forbidden" });
    const { userId, tier, status } = req.body;
    if (!userId || !tier) return res.status(400).json({ message: "userId and tier required." });
    const validTier = ['vendor_pro', 'event_owner_pro', 'free'].includes(tier) ? tier : 'free';
    const validStatus = status === 'active' ? 'active' : 'inactive';
    await storage.upsertUserProfile(userId, {
      subscriptionTier: validTier as any,
      subscriptionStatus: validStatus,
      profileType: (validStatus === 'active' ? tierToProfileType(validTier) : 'general') as any,
    });
    if (validStatus === 'active' && ['vendor_pro', 'event_owner_pro'].includes(validTier)) {
      sendWelcomeLetterIfEnabled(userId, 'pro');
    }
    res.json({ success: true });
  });

  // ---- Promo Codes ----
  app.get('/api/admin/promo-codes', isAuthenticated, async (req: any, res) => {
    if (!(await isAdminUser(req.user.claims.sub))) return res.status(403).json({ message: "Forbidden" });
    const codes = await storage.getAllPromoCodes();
    res.json(codes);
  });

  app.post('/api/admin/promo-codes', isAuthenticated, async (req: any, res) => {
    if (!(await isAdminUser(req.user.claims.sub))) return res.status(403).json({ message: "Forbidden" });
    const { code, type, discountPercent, discountDurationMonths, applicableTier, expiresAt, maxUses } = req.body;
    if (!code || !type) return res.status(400).json({ message: "Code and type are required." });
    if (type === 'discount' && (!discountPercent || discountPercent < 1 || discountPercent > 100)) {
      return res.status(400).json({ message: "Discount percent must be 1–100 for discount codes." });
    }
    try {
      const promo = await storage.createPromoCode(req.user.claims.sub, { code, type, discountPercent, discountDurationMonths: discountDurationMonths || null, applicableTier: applicableTier || null, expiresAt: expiresAt || null, maxUses: maxUses || null });
      res.json(promo);
    } catch (e: any) {
      if (e.message?.includes('unique')) return res.status(409).json({ message: "A promo code with that name already exists." });
      throw e;
    }
  });

  app.delete('/api/admin/promo-codes/:id', isAuthenticated, async (req: any, res) => {
    if (!(await isAdminUser(req.user.claims.sub))) return res.status(403).json({ message: "Forbidden" });
    const id = parseInt(req.params.id);
    const code = (await storage.getAllPromoCodes()).find(c => c.id === id);
    if (code?.type === 'temp_admin') {
      await storage.revokePromoCodeAccess(id);
    } else {
      await storage.deactivatePromoCode(id);
    }
    res.json({ success: true });
  });

  app.post('/api/promo-codes/validate', isAuthenticated, async (req: any, res) => {
    const { code, tier } = req.body;
    if (!code || !tier) return res.status(400).json({ message: "Code and tier required." });
    const result = await storage.validatePromoCode(code, tier);
    if (result.valid && result.promoCode?.type === 'referral') {
      const refResult = await storage.validateReferralCode(code, req.user.claims.sub);
      if (!refResult.valid) return res.json(refResult);
    }
    return res.json(result);
  });

  // ---- Referral gift codes ----
  app.get('/api/referral-code', isAuthenticated, async (req: any, res) => {
    const code = await storage.getReferralCodeForUser(req.user.claims.sub);
    res.json(code || { code: null });
  });

  app.post('/api/referral-code', isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const profile = await storage.getUserProfile(userId);
    if (!isPro(profile)) return res.status(403).json({ message: "An active Pro subscription is required to create a gift code." });
    const { code } = req.body;
    if (!code || typeof code !== 'string') return res.status(400).json({ message: "Code required." });
    try {
      const created = await storage.createReferralCode(userId, code);
      return res.json(created);
    } catch (e: any) {
      if (e.message?.includes('unique')) return res.status(409).json({ message: "That gift code is already taken. Try another one." });
      return res.status(400).json({ message: e.message || "Could not create gift code." });
    }
  });

  app.post('/api/promo-codes/redeem-admin', isAuthenticated, async (req: any, res) => {
    const { code } = req.body;
    const userId = req.user.claims.sub;
    if (!code) return res.status(400).json({ message: "Code required." });
    const result = await storage.validatePromoCode(code, 'temp_admin');
    if (!result.valid || result.promoCode?.type !== 'temp_admin') {
      return res.status(400).json({ message: result.error || "Invalid temp admin code." });
    }
    await storage.redeemPromoCode(code, userId, 'temp_admin');
    await storage.upsertUserProfile(userId, { isAdmin: true });
    res.json({ success: true });
  });

  // Image proxy for OG images — ensures Facebook/social bots get the image
  // served from vendorgrid.net with clean Content-Type headers rather than
  // hitting Supabase storage directly (which can cause "corrupted image" errors).
  app.get('/api/og-image', async (req: any, res) => {
    const rawUrl = req.query.url as string;
    if (!rawUrl) return res.status(400).end();
    try {
      const decodedUrl = decodeURIComponent(rawUrl);
      // Only proxy images from trusted origins
      const trusted = ['supabase.co', 'images.unsplash.com', 'vendorgrid.net'];
      const urlObj = new URL(decodedUrl);
      if (!trusted.some(h => urlObj.hostname.endsWith(h))) return res.status(403).end();

      const fetch = (await import('node-fetch')).default;
      const upstream = await (fetch as any)(decodedUrl, {
        headers: { 'User-Agent': 'VendorGrid/1.0' },
        timeout: 10000,
      });
      if (!upstream.ok) return res.status(upstream.status).end();

      const contentType = upstream.headers.get('content-type') || 'image/jpeg';
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.setHeader('Access-Control-Allow-Origin', '*');
      (upstream.body as any).pipe(res);
    } catch {
      res.status(502).end();
    }
  });

  // Open Graph meta tag injection for social link previews on event pages.
  // X, Facebook, and WhatsApp scrape the page URL server-side (no JS) and
  // read OG tags to build the link preview card shown in the compose window.
  // NOTE: Facebook's bot sends Accept: */* — do NOT filter on Accept header.
  app.get('/events/:id', async (req: any, res, next) => {
    const eventId = Number(req.params.id);
    if (isNaN(eventId)) return next();

    try {
      const result = await pool.query(
        `SELECT title, description, location, date, banner_url, area_code FROM events WHERE id = $1`,
        [eventId]
      );
      if (result.rows.length === 0) return next();

      const ev = result.rows[0];
      const siteUrl = 'https://www.vendorgrid.net';
      const eventUrl = `${siteUrl}/events/${eventId}`;
      const rawImageUrl = ev.banner_url ||
        `https://images.unsplash.com/photo-1488459716781-31db52582fe9?q=80&w=1200&auto=format&fit=crop&sig=${eventId}`;
      // Proxy through our server so Facebook/social bots get correct headers
      const imageUrl = `https://www.vendorgrid.net/api/og-image?url=${encodeURIComponent(rawImageUrl)}`;
      const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const evDate = ev.date ? new Date(ev.date).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) : '';
      const ogTitle = esc(`${ev.title} | VendorGrid`);
      const ogDesc = esc([ev.location, evDate].filter(Boolean).join(' \u2022 '));
      const ogImage = esc(imageUrl);
      const ogUrl = esc(eventUrl);

      const ogTags = `
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="VendorGrid" />
    <meta property="og:url" content="${ogUrl}" />
    <meta property="og:title" content="${ogTitle}" />
    <meta property="og:description" content="${ogDesc}" />
    <meta property="og:image" content="${ogImage}" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:site" content="@VendorGrid" />
    <meta name="twitter:title" content="${ogTitle}" />
    <meta name="twitter:description" content="${ogDesc}" />
    <meta name="twitter:image" content="${ogImage}" />`;

      let html: string;
      if (process.env.NODE_ENV === 'production') {
        const distPath = path.resolve(__dirname, 'public', 'index.html');
        html = fs.readFileSync(distPath, 'utf8');
      } else {
        const devPath = path.resolve(__dirname, '..', 'client', 'index.html');
        html = fs.readFileSync(devPath, 'utf8');
      }

      html = html.replace('</head>', `${ogTags}\n  </head>`);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(html);
    } catch {
      next();
    }
  });

  // ---- COGS Tracker ----
  app.get("/api/vendor/cogs/inventory", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const profile = await storage.getUserProfile(userId);
      if (!isPro(profile)) return res.status(403).json({ message: "Pro subscription required" });
      const summary = await storage.getCatalogInventorySummary(userId);
      res.json(summary);
    } catch (e: any) { res.status(500).json({ message: e.message }); }
  });

  app.get("/api/vendor/cogs/events", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const profile = await storage.getUserProfile(userId);
      if (!isPro(profile)) return res.status(403).json({ message: "Pro subscription required" });
      const eventsWithAssignments = await storage.getEventsWithCatalogAssignments(userId);
      const eventIds = eventsWithAssignments.map(e => e.id);
      const extraDates = eventIds.length > 0 ? await storage.getBulkEventDates(eventIds) : [];
      const extraDatesMap = new Map<number, typeof extraDates>();
      for (const d of extraDates) {
        if (!extraDatesMap.has(d.eventId)) extraDatesMap.set(d.eventId, []);
        extraDatesMap.get(d.eventId)!.push(d);
      }
      res.json(eventsWithAssignments.map(e => ({
        ...e,
        extraDates: extraDatesMap.get(e.id) ?? [],
      })));
    } catch (e: any) { res.status(500).json({ message: e.message }); }
  });

  app.get("/api/vendor/cogs/item/:catalogItemId", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const profile = await storage.getUserProfile(userId);
      if (!isPro(profile)) return res.status(403).json({ message: "Pro subscription required" });
      const catalogItemId = parseInt(req.params.catalogItemId);
      const cogs = await storage.getItemCogs(userId, catalogItemId);
      res.json(cogs);
    } catch (e: any) { res.status(500).json({ message: e.message }); }
  });

  app.put("/api/vendor/cogs/item/:catalogItemId", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const profile = await storage.getUserProfile(userId);
      if (!isPro(profile)) return res.status(403).json({ message: "Pro subscription required" });
      const catalogItemId = parseInt(req.params.catalogItemId);
      const { category, amountCents } = req.body;
      if (!category || typeof amountCents !== "number") return res.status(400).json({ message: "category and amountCents required" });
      const row = await storage.upsertItemCogs(userId, catalogItemId, category, amountCents);
      res.json(row);
    } catch (e: any) { res.status(500).json({ message: e.message }); }
  });

  app.delete("/api/vendor/cogs/item/:catalogItemId/:category", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const profile = await storage.getUserProfile(userId);
      if (!isPro(profile)) return res.status(403).json({ message: "Pro subscription required" });
      const catalogItemId = parseInt(req.params.catalogItemId);
      await storage.deleteItemCogs(userId, catalogItemId, req.params.category);
      res.json({ ok: true });
    } catch (e: any) { res.status(500).json({ message: e.message }); }
  });

  app.get("/api/vendor/cogs/overhead/:eventId", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const profile = await storage.getUserProfile(userId);
      if (!isPro(profile)) return res.status(403).json({ message: "Pro subscription required" });
      const eventId = parseInt(req.params.eventId);
      const overhead = await storage.getEventOverhead(userId, eventId);
      res.json(overhead ?? { boothRentalCents: 0, travelCents: 0, lodgingCents: 0 });
    } catch (e: any) { res.status(500).json({ message: e.message }); }
  });

  app.put("/api/vendor/cogs/overhead/:eventId", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const profile = await storage.getUserProfile(userId);
      if (!isPro(profile)) return res.status(403).json({ message: "Pro subscription required" });
      const eventId = parseInt(req.params.eventId);
      const { boothRentalCents, travelCents, lodgingCents } = req.body;
      const row = await storage.upsertEventOverhead(userId, eventId, {
        boothRentalCents: boothRentalCents ?? 0,
        travelCents: travelCents ?? 0,
        lodgingCents: lodgingCents ?? 0,
      });
      res.json(row);
    } catch (e: any) { res.status(500).json({ message: e.message }); }
  });

  app.get("/api/vendor/cogs/summary/:eventId", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const profile = await storage.getUserProfile(userId);
      if (!isPro(profile)) return res.status(403).json({ message: "Pro subscription required" });
      const eventId = parseInt(req.params.eventId);
      const summary = await storage.getCogsSummaryForEvent(userId, eventId);
      res.json(summary);
    } catch (e: any) { res.status(500).json({ message: e.message }); }
  });

  // ---- MARKET DAY REPORT ----
  app.post("/api/events/:id/generate-report", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const eventId = parseInt(req.params.id);
      if (isNaN(eventId)) return res.status(400).json({ message: "Invalid event ID" });

      const profile = await storage.getUserProfile(userId);
      const event = await storage.getEvent(eventId);
      if (!event) return res.status(404).json({ message: "Event not found" });

      // Determine role: event owner/admin generate for all eligible Pro vendors;
      // vendors must have catalog assignments at this event and generate only for themselves.
      const callerIsOwner = event.createdBy === userId || profile?.isAdmin === true;
      // Owners may generate their market's report without Pro; vendors still need Pro.
      if (!isPro(profile) && !callerIsOwner) return res.status(403).json({ message: "Pro subscription required" });

      if (new Date(event.date) > new Date()) {
        return res.status(400).json({ message: "Report can only be generated after the event date has passed" });
      }

      if (!callerIsOwner) {
        const assignments = await storage.getCatalogAssignmentsForEvent(eventId, userId);
        if (!assignments || assignments.length === 0) {
          return res.status(403).json({ message: "You must be the event owner or have inventory assigned to this event to generate a report" });
        }
      }

      // Owner/admin → all eligible Pro vendors; vendor → self only
      const targetVendorId = callerIsOwner ? undefined : userId;
      const result = await generateReportsForEvent(eventId, targetVendorId);
      res.json(result);
    } catch (e: any) {
      res.status(500).json({ message: e.message || "Failed to generate report" });
    }
  });

  // Vendor: end event — generate report for self + deduct sold inventory from catalog quantities
  app.post("/api/vendor/event/:eventId/end", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const eventId = Number(req.params.eventId);
      if (isNaN(eventId)) return res.status(400).json({ message: "Invalid event ID" });

      const profile = await storage.getUserProfile(userId);
      if (!isPro(profile)) return res.status(403).json({ message: "Pro subscription required" });

      const { generateReport } = req.body;

      let reportResult = { generated: 0, skipped: 0 };
      if (generateReport) {
        reportResult = await generateReportsForEvent(eventId, userId);
      }

      const itemsUpdated = await storage.deductSoldInventoryFromCatalog(userId, eventId);

      res.json({ ...reportResult, itemsUpdated });
    } catch (e: any) {
      res.status(500).json({ message: e.message || "Failed to end event" });
    }
  });

  // ---- Dynamic event sitemap ----
  // One URL per event the public board shows: storage.getEvents() already
  // encodes the board's rules (an upcoming date on the event or one of its
  // additional dates, no drafts, recently-cancelled grace period), so the
  // sitemap can never drift from what visitors see. Served at the site root
  // beside the static /sitemap.xml; robots.txt points crawlers here.
  // URLs use the canonical www host (not the request host) so the sitemap
  // never lists the bare domain, which has no www redirect yet.
  app.get("/sitemap-events.xml", async (req: any, res) => {
    if (circuitIsOpen()) {
      return res.status(503).json({ message: "Database temporarily unavailable — retrying shortly" });
    }
    try {
      // Hard 5-second timeout, mirroring the public events list route.
      const dbTimeout = new Promise<never>((_, reject) =>
        setTimeout(() => {
          const err = new Error("DB connection timeout") as any;
          err.code = "ETIMEOUT";
          reject(err);
        }, 5_000)
      );
      const events = await Promise.race([storage.getEvents(), dbTimeout]);
      circuitSuccess();
      const base = "https://www.vendorgrid.net";
      const urls = events.map((e) => {
        const lastmod = e.createdAt ? new Date(e.createdAt).toISOString().slice(0, 10) : "";
        return (
          `  <url>\n    <loc>${base}/events/${e.id}</loc>\n` +
          (lastmod ? `    <lastmod>${lastmod}</lastmod>\n` : "") +
          `    <changefreq>weekly</changefreq>\n    <priority>0.7</priority>\n  </url>`
        );
      }).join("\n");
      const xml =
        `<?xml version="1.0" encoding="UTF-8"?>\n` +
        `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
        (urls ? urls + "\n" : "") +
        `</urlset>\n`;
      res.setHeader("Content-Type", "application/xml; charset=utf-8");
      // Overrides app.ts's global no-store: event lists change at most
      // daily (the scan), so an hour of caching is safe and keeps crawler
      // traffic off the database.
      res.setHeader("Cache-Control", "public, max-age=3600");
      return res.send(xml);
    } catch (err: any) {
      circuitFailure();
      req.log.warn({ errCode: err.code, errMsg: err.message }, "events sitemap DB error — circuit recorded");
      return res.status(503).json({ message: "Database temporarily unavailable — please refresh in a moment" });
    }
  });

  // ---- Dynamic locations sitemap ----
  // One URL per place the location pages serve: /locations plus every
  // state and city with at least one upcoming event. Events come from
  // storage.getEvents(), so the same board rules apply (upcoming date on
  // the event or one of its additional dates, no drafts, recently-cancelled
  // grace period). State comes from the event ZIP via the same prefix
  // ranges the board's state filter uses; city names resolve from ZIP codes
  // via zippopotam (the same source the board's city labels use), so the
  // sitemap's city slugs always match the slugs the frontend derives from
  // live data. ZIPs that fail to resolve are skipped for this generation —
  // states never depend on them, and the 1-hour cache means the next crawl
  // retries the cities.
  app.get("/sitemap-locations.xml", async (req: any, res) => {
    if (circuitIsOpen()) {
      return res.status(503).json({ message: "Database temporarily unavailable — retrying shortly" });
    }
    try {
      // Hard 5-second timeout, mirroring the public events list route.
      const dbTimeout = new Promise<never>((_, reject) =>
        setTimeout(() => {
          const err = new Error("DB connection timeout") as any;
          err.code = "ETIMEOUT";
          reject(err);
        }, 5_000)
      );
      const events = await Promise.race([storage.getEvents(), dbTimeout]);
      circuitSuccess();
      const base = "https://www.vendorgrid.net";

      const zips = [...new Set(events.map(e => e.areaCode).filter(Boolean) as string[])];
      const fetchFn = (await import("node-fetch")).default as any;
      const cityByZip = new Map<string, string>();
      await Promise.all(zips.map(async (zip) => {
        try {
          const geoResp = await Promise.race([
            fetchFn(`https://api.zippopotam.us/us/${zip}`),
            new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), 4000)),
          ]) as any;
          if (geoResp.ok) {
            const geo = await geoResp.json() as any;
            const city = geo.places?.[0]?.["place name"];
            if (city) cityByZip.set(zip, city);
          }
        } catch { /* skipped for this generation */ }
      }));

      const stateSlugs = new Set<string>();
      const citySlugs = new Set<string>();
      for (const e of events) {
        if (!e.areaCode) continue;
        const abbr = zipToStateAbbr(e.areaCode);
        if (!abbr) continue;
        const stateName = US_STATE_NAMES[abbr];
        if (stateName) stateSlugs.add(slugify(stateName));
        const city = cityByZip.get(e.areaCode);
        if (city) citySlugs.add(`${slugify(city)}-${abbr.toLowerCase()}`);
      }
      const urlEntry = (loc: string, priority: string) =>
        `  <url>\n    <loc>${base}${loc}</loc>\n    <changefreq>weekly</changefreq>\n    <priority>${priority}</priority>\n  </url>`;
      const urls = [
        urlEntry("/locations", "0.5"),
        ...[...stateSlugs].sort().map(slug => urlEntry(`/${slug}`, "0.6")),
        ...[...citySlugs].sort().map(slug => urlEntry(`/${slug}`, "0.6")),
      ].join("\n");
      const xml =
        `<?xml version="1.0" encoding="UTF-8"?>\n` +
        `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
        urls + `\n</urlset>\n`;
      res.setHeader("Content-Type", "application/xml; charset=utf-8");
      // Same reasoning as the events sitemap: place lists change at most
      // daily (the scan), so an hour of caching is safe.
      res.setHeader("Cache-Control", "public, max-age=3600");
      return res.send(xml);
    } catch (err: any) {
      circuitFailure();
      req.log.warn({ errCode: err.code, errMsg: err.message }, "locations sitemap DB error — circuit recorded");
      return res.status(503).json({ message: "Database temporarily unavailable — please refresh in a moment" });
    }
  });

  // Railway runs VendorGrid as one service and copies the frontend build into
  // the API bundle. Replit artifact deployments serve the web artifact
  // separately, so enabling this there would look for a nonexistent directory
  // and prevent the API health-check port from opening.
  if (process.env.RAILWAY_ENVIRONMENT || process.env.SERVE_STATIC === "true") {
    serveStatic(app);
  }

  return httpServer;
}
