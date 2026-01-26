import type { Express } from "express";
import express from "express";
import { createServer, type Server } from "http";
import { storage } from "./storage";
// Use database auth instead of Clerk
import { setupDbAuth, isAuthenticated, getUserId, getUserFromDb, upsertUserToDb, requireAdmin, requireSuperadmin, requirePickoneRole } from "./dbAuth";
import { registerChatRoutes } from "./replit_integrations/chat";
import { registerImageRoutes, openai as openaiClient } from "./replit_integrations/image";
import { api } from "@shared/routes";
import { z } from "zod";
import multer from "multer";
import fs from "fs";
import path from "path";
import axios from "axios";
import { generateVerifiedSwotAnalysis, SWOT_MODEL, OPENROUTER_MODELS, getModelInfo, openrouter } from "./services/openrouter";
import { generateSwotReportHtml } from "./services/pdfGenerator";
import { db } from "./db";
import { videos, users, companies, userSocialAccounts, videoOperations, type UserRole } from "@shared/schema";
import { eq } from "drizzle-orm";
import { exec } from "child_process";
import { promisify } from "util";

const execAsync = promisify(exec);

// In-memory progress store for FFmpeg operations
// Key: operationId, Value: progress data
const operationProgress = new Map<number, {
  operationId: number;
  videoId: number;
  stage: 'submitted' | 'downloading' | 'processing' | 'uploading' | 'complete' | 'failed';
  percent: number;
  message: string;
  frame?: number;
  fps?: number;
  time?: string;
  bitrate?: string;
  speed?: string;
  updatedAt: number;
}>();

// Auto-cleanup old progress entries after 30 minutes
setInterval(() => {
  const now = Date.now();
  for (const [key, value] of operationProgress) {
    if (now - value.updatedAt > 30 * 60 * 1000) {
      operationProgress.delete(key);
    }
  }
}, 5 * 60 * 1000);

// Configure Multer - 4GB limit for large video files (Zoom recordings, etc.)
const upload = multer({
  dest: 'uploads/',
  limits: { fileSize: 4 * 1024 * 1024 * 1024 } // 4GB limit
});

// Video enhancement presets for Zoom calls and low-quality recordings
const VIDEO_ENHANCEMENT_PRESETS = {
  // Light enhancement - subtle improvements without artifacts
  light: {
    name: "Light Enhancement",
    description: "Subtle sharpening and noise reduction for slightly soft video",
    filters: "unsharp=3:3:0.5:3:3:0.0,hqdn3d=2:2:3:3"
  },
  // Standard enhancement - good for typical Zoom calls
  standard: {
    name: "Standard Enhancement",
    description: "Balanced sharpening, noise reduction, and contrast for Zoom calls",
    filters: "unsharp=5:5:1.0:5:5:0.0,hqdn3d=4:4:6:6,eq=brightness=0.02:contrast=1.1:saturation=1.1"
  },
  // Heavy enhancement - for very poor quality video
  heavy: {
    name: "Heavy Enhancement",
    description: "Strong enhancement for very low quality recordings",
    filters: "unsharp=7:7:1.5:7:7:0.0,hqdn3d=6:6:9:9,eq=brightness=0.04:contrast=1.2:saturation=1.2"
  },
  // Audio focus - prioritize audio quality, minimal video changes
  audio_focus: {
    name: "Audio Focus",
    description: "Light video enhancement with audio normalization",
    filters: "unsharp=3:3:0.3:3:3:0.0",
    audioFilters: "loudnorm=I=-16:TP=-1.5:LRA=11"
  }
};

export async function registerRoutes(
  httpServer: Server,
  app: Express
): Promise<Server> {
  // 1. Setup Database Auth (login/register/logout endpoints)
  setupDbAuth(app);

  // 2. Setup AI Integrations
  registerChatRoutes(app);
  registerImageRoutes(app);

  // Serve uploads publicly so the external transcription API can access them
  app.use('/uploads', express.static('uploads'));

  // 4. Video Routes

  // Upload Video
  app.post(api.videos.upload.path, isAuthenticated, upload.single('file'), async (req: any, res) => {
    try {
      if (!req.file) return res.status(400).json({ message: "No file uploaded" });
      const userId = getUserId(req);
      if (!userId) return res.status(401).json({ message: "Unauthorized" });

      const video = await storage.createVideo({
        userId, // From Clerk
        originalFilename: req.file.originalname,
        storagePath: req.file.path,
        status: "uploading",
      });

      // Start processing in background
      // Use the host header to construct the URL
      const protocol = req.protocol;
      const host = req.get('host');
      const publicUrl = `${protocol}://${host}/uploads/${path.basename(req.file.path)}`;
      
      processVideo(video.id, publicUrl).catch(console.error);

      res.status(201).json(video);
    } catch (err) {
      console.error(err);
      res.status(500).json({ message: "Upload failed" });
    }
  });

  // List Videos
  app.get(api.videos.list.path, isAuthenticated, async (req, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });
    const videos = await storage.getVideosByUser(userId);
    res.json(videos);
  });

  // Get Video
  app.get(api.videos.get.path, async (req, res) => {
    const video = await storage.getVideo(Number(req.params.id));
    if (!video) return res.status(404).json({ message: "Video not found" });
    res.json(video);
  });

  // Get Status (Optimization for polling)
  app.get(api.videos.status.path, async (req, res) => {
    const video = await storage.getVideo(Number(req.params.id));
    if (!video) return res.status(404).json({ message: "Video not found" });
    res.json({ status: video.status });
  });

  // Upload Speaker Image
  app.post("/api/videos/:id/speaker-image", upload.single('file'), async (req: any, res) => {
    try {
      const id = Number(req.params.id);
      if (!req.file) return res.status(400).json({ message: "No file uploaded" });
      
      const protocol = req.protocol;
      const host = req.get('host');
      const publicUrl = `${protocol}://${host}/uploads/${path.basename(req.file.path)}`;
      
      await storage.updateVideo(id, { speakerImageUrl: publicUrl });
      res.json({ url: publicUrl });
    } catch (err) {
      console.error(err);
      res.status(500).json({ message: "Upload failed" });
    }
  });

  // Upload Thumbnail directly
  app.post("/api/videos/:id/upload-thumbnail", upload.single('file'), async (req: any, res) => {
    try {
      const id = Number(req.params.id);
      if (!req.file) return res.status(400).json({ message: "No file uploaded" });
      
      // Use relative path for consistency (frontend will prepend host when needed)
      const url = `/uploads/${path.basename(req.file.path)}`;
      
      await storage.updateVideo(id, { thumbnailUrl: url });
      res.json({ url });
    } catch (err) {
      console.error(err);
      res.status(500).json({ message: "Thumbnail upload failed" });
    }
  });

  // Update Metadata
  app.patch(api.videos.update.path, async (req, res) => {
    const id = Number(req.params.id);
    const video = await storage.getVideo(id);
    if (!video) return res.status(404).json({ message: "Video not found" });
    
    // Parse partial input
    const updates = api.videos.update.input.parse(req.body);
    const updated = await storage.updateVideo(id, updates);
    res.json(updated);
  });

  // AI Analyze Content Boundaries - suggests where educational content begins and ends
  app.post("/api/videos/:id/analyze-content-start", async (req, res) => {
    const id = Number(req.params.id);
    const video = await storage.getVideo(id);
    if (!video) return res.status(404).json({ message: "Video not found" });
    if (!video.transcript) return res.status(400).json({ message: "No transcript available" });

    try {
      const transcript = video.transcript;
      
      // Analyze the beginning of the transcript for start point
      const startCompletion = await openrouter.chat.completions.create({
        model: "deepseek/deepseek-chat",
        messages: [
          {
            role: "system",
            content: `You analyze SRT transcripts to find where educational content begins.

TRANSCRIPT FORMAT (SRT):
Each entry has: sequence number, timestamp line "HH:MM:SS,mmm --> HH:MM:SS,mmm", then text.
Example: "00:01:59,320 --> 00:02:02,080" means starts at 1 minute 59 seconds 320 milliseconds.

YOUR TASK: Find the FIRST timestamp where actual teaching/valuable content starts.

SKIP ALL OF THIS (it's filler):
- Waiting for people: "we'll give people a minute", "waiting for a few more"
- Small talk: "how's your day", casual conversation
- Technical setup: "can you hear me", "let me share my screen"
- Intros: "I'm John from Company X", speaker backgrounds
- Generic welcomes: "Thanks for joining", "Welcome everyone"

CONTENT STARTS WHEN the presenter says something like:
- "Today we're going to talk about [TOPIC]" - THIS IS THE START
- "Let's dive into..." or "So the first thing..."
- Teaching actual concepts, not just agenda/housekeeping

HOW TO CONVERT TIMESTAMP TO MILLISECONDS:
00:01:59,320 = (0*3600000) + (1*60000) + (59*1000) + 320 = 119320 milliseconds

Return JSON:
{
  "suggestedStartMs": <milliseconds as integer>,
  "timestamp": "<the HH:MM:SS from the SRT entry you chose>",
  "reason": "<what filler was skipped, what content starts here>",
  "confidence": "low|medium|high"
}`
          },
          { 
            role: "user", 
            content: `Analyze this transcript beginning to find where the educational content starts:\n\n${transcript.substring(0, 12000)}`
          }
        ],
        response_format: { type: "json_object" }
      });

      const startContent = startCompletion.choices[0]?.message?.content;
      let suggestedStartMs = 0;
      let startReason = "";
      let startConfidence = "low";
      
      if (startContent) {
        const result = JSON.parse(startContent);
        suggestedStartMs = parseInt(result.suggestedStartMs) || 0;
        startReason = result.reason || "";
        startConfidence = result.confidence || "low";
      }
      
      // Save the suggestion to the database
      await storage.updateVideo(id, { suggestedStartMs });
      
      res.json({
        suggestedStartMs,
        reason: startReason,
        confidence: startConfidence
      });
    } catch (err) {
      console.error("Content start analysis error:", err);
      res.status(500).json({ message: "Analysis failed" });
    }
  });
  
  // AI Analyze Content End - suggests where to end (before sales pitch/closing)
  app.post("/api/videos/:id/analyze-content-end", async (req, res) => {
    const id = Number(req.params.id);
    const video = await storage.getVideo(id);
    if (!video) return res.status(404).json({ message: "Video not found" });
    if (!video.transcript) return res.status(400).json({ message: "No transcript available" });

    try {
      const transcript = video.transcript;
      const transcriptLength = transcript.length;
      
      // Analyze the end portion of the transcript
      const endPortion = transcript.substring(Math.max(0, transcriptLength - 15000));
      
      const endCompletion = await openrouter.chat.completions.create({
        model: "deepseek/deepseek-chat",
        messages: [
          {
            role: "system",
            content: `You analyze SRT transcripts to find where educational content ENDS.

TRANSCRIPT FORMAT (SRT):
Each entry has: sequence number, timestamp line "HH:MM:SS,mmm --> HH:MM:SS,mmm", then text.
Example: "00:55:30,000 --> 00:55:35,000" means 55 minutes 30 seconds.

YOUR TASK: Find the LAST timestamp of valuable content (before filler/closing).

CUT ALL OF THIS (it's closing filler):
- Sales pitches: pricing, "special offers", "sign up now"
- CTAs: "visit our website", "schedule a demo", "contact us"
- Closing pleasantries: "thanks everyone", "have a great day", "bye"
- Housekeeping: "we'll send the slides", "recording will be available"
- Q&A wrap-up: "thanks for the questions", "any final questions?"

CONTENT ENDS WHEN presenter transitions from teaching to:
- Selling/pricing
- Thank-yous and goodbyes
- "That's all for today" type statements

HOW TO CONVERT TIMESTAMP TO MILLISECONDS:
00:55:30,500 = (0*3600000) + (55*60000) + (30*1000) + 500 = 3330500 milliseconds

IMPORTANT: A 1-hour video is about 3,600,000 milliseconds. Never return values over that for a 1-hour video.

Return JSON:
{
  "suggestedEndMs": <milliseconds as integer, or null if no trim needed>,
  "timestamp": "<the HH:MM:SS from the SRT entry you chose, or null>",
  "reason": "<what closing content would be cut>",
  "confidence": "low|medium|high",
  "shouldTrim": true/false
}`
          },
          {
            role: "user",
            content: `Video duration: ${video.durationMs ? Math.round(video.durationMs / 60000) + ' minutes' : 'unknown'} (${video.durationMs || 0} ms)

Analyze this transcript ending to find where the educational content ends:

${endPortion}`
          }
        ],
        response_format: { type: "json_object" }
      });

      const endContent = endCompletion.choices[0]?.message?.content;
      if (endContent) {
        const result = JSON.parse(endContent);
        res.json({
          suggestedEndMs: result.shouldTrim ? (parseInt(result.suggestedEndMs) || null) : null,
          reason: result.reason || "",
          confidence: result.confidence || "low",
          shouldTrim: result.shouldTrim || false
        });
      } else {
        res.status(500).json({ message: "AI analysis failed" });
      }
    } catch (err) {
      console.error("Content end analysis error:", err);
      res.status(500).json({ message: "Analysis failed" });
    }
  });

  // AI Suggest Clips - analyzes transcript to suggest shorter clip segments
  app.post("/api/videos/:id/suggest-clips", isAuthenticated, async (req: any, res) => {
    const id = Number(req.params.id);
    const video = await storage.getVideo(id);
    if (!video) return res.status(404).json({ message: "Video not found" });
    if (!video.transcript) return res.status(400).json({ message: "No transcript available" });

    try {
      const transcript = video.transcript;
      const durationMs = video.durationMs || 3600000; // Default 1 hour if unknown

      const completion = await openrouter.chat.completions.create({
        model: "deepseek/deepseek-chat",
        messages: [
          {
            role: "system",
            content: `You analyze video transcripts to suggest standalone clips that would work well as separate short-form content (1-5 minutes each).

TRANSCRIPT FORMAT (SRT):
Each entry has: sequence number, timestamp line "HH:MM:SS,mmm --> HH:MM:SS,mmm", then text.

YOUR TASK: Find 3-5 segments that could be extracted as standalone clips. Each clip should:
- Be self-contained with a clear beginning and end
- Cover a single topic, story, tip, or insight
- Be engaging enough to stand alone without context
- Be 1-5 minutes in length (ideal for social media)

Good clips are often:
- A complete story or anecdote
- A single actionable tip or lesson
- An interesting insight or surprising fact
- A compelling example or case study
- A memorable quote or statement

HOW TO CONVERT TIMESTAMP TO MILLISECONDS:
00:05:30,000 = (0*3600000) + (5*60000) + (30*1000) + 0 = 330000 milliseconds

Return JSON:
{
  "clips": [
    {
      "title": "Suggested title for this clip (catchy, YouTube-style)",
      "description": "Brief description of what this clip covers",
      "startMs": <start in milliseconds>,
      "endMs": <end in milliseconds>,
      "startTime": "HH:MM:SS",
      "endTime": "HH:MM:SS",
      "hook": "The attention-grabbing first line or moment",
      "topics": ["topic1", "topic2"]
    }
  ]
}`
          },
          {
            role: "user",
            content: `Video duration: ${Math.round(durationMs / 60000)} minutes

Analyze this transcript and suggest 3-5 standalone clips:

${transcript.substring(0, 30000)}`
          }
        ],
        response_format: { type: "json_object" }
      });

      const content = completion.choices[0]?.message?.content;
      if (content) {
        const result = JSON.parse(content);

        // Store suggestions in video record
        await storage.updateVideo(id, {
          clipSuggestions: result.clips || []
        });

        res.json({ clips: result.clips || [] });
      } else {
        res.status(500).json({ message: "AI analysis failed" });
      }
    } catch (err) {
      console.error("Clip suggestion error:", err);
      res.status(500).json({ message: "Failed to suggest clips" });
    }
  });

  // Create a clip from a parent video
  app.post("/api/videos/:id/create-clip", isAuthenticated, async (req: any, res) => {
    const parentId = Number(req.params.id);
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    const parentVideo = await storage.getVideo(parentId);
    if (!parentVideo) return res.status(404).json({ message: "Parent video not found" });
    if (parentVideo.userId !== userId) return res.status(403).json({ message: "Access denied" });

    const { startMs, endMs, title, description } = req.body;

    if (typeof startMs !== 'number' || typeof endMs !== 'number') {
      return res.status(400).json({ message: "startMs and endMs are required" });
    }

    try {
      // Recalculate transcript timestamps to start at 0
      let clippedTranscript = "";
      if (parentVideo.transcript) {
        clippedTranscript = extractAndRebaseTranscript(parentVideo.transcript, startMs, endMs);
      }

      // Create new video record as a clip
      const clipVideo = await storage.createVideo({
        userId,
        originalFilename: `[Clip] ${parentVideo.originalFilename || 'Untitled'}`,
        storagePath: parentVideo.storagePath, // Same source file
        status: "ready_to_edit",
        title: title || `Clip from ${parentVideo.title || 'Untitled'}`,
        description: description || "",
        transcript: clippedTranscript,
        trimStartMs: startMs,
        trimEndMs: endMs,
        durationMs: endMs - startMs,
        parentVideoId: parentId,
        thumbnailUrl: parentVideo.thumbnailUrl,
        tags: parentVideo.tags,
        privacyStatus: "private",
      });

      console.log(`[Clip] Created clip ${clipVideo.id} from parent ${parentId} (${startMs}ms - ${endMs}ms)`);
      res.json(clipVideo);
    } catch (err) {
      console.error("Create clip error:", err);
      res.status(500).json({ message: "Failed to create clip" });
    }
  });

  // Save trim times and optionally regenerate metadata for trimmed portion
  app.patch("/api/videos/:id/trim", async (req, res) => {
    const id = Number(req.params.id);
    const video = await storage.getVideo(id);
    if (!video) return res.status(404).json({ message: "Video not found" });

    const { trimStartMs, trimEndMs, regenerateMetadata } = req.body;

    // Validate trim times
    if (trimStartMs !== undefined && trimStartMs !== null) {
      if (typeof trimStartMs !== 'number' || trimStartMs < 0) {
        return res.status(400).json({ message: "Invalid start time" });
      }
    }
    if (trimEndMs !== undefined && trimEndMs !== null) {
      if (typeof trimEndMs !== 'number' || trimEndMs < 0) {
        return res.status(400).json({ message: "Invalid end time" });
      }
      if (trimStartMs !== undefined && trimEndMs <= trimStartMs) {
        return res.status(400).json({ message: "End time must be after start time" });
      }
    }

    const updated = await storage.updateVideo(id, {
      trimStartMs: trimStartMs ?? null,
      trimEndMs: trimEndMs ?? null
    });

    // If requested and we have a transcript, regenerate metadata for the trimmed portion
    if (regenerateMetadata && video.transcript) {
      console.log(`[Trim] Regenerating metadata for video ${id} with new trim times`);
      // Get trimmed transcript (based on SRT timestamps)
      const trimmedTranscript = trimTranscriptToRange(video.transcript, trimStartMs || 0, trimEndMs || video.durationMs || Infinity);
      // Regenerate metadata in background
      generateMetadata(id, trimmedTranscript).catch(err => {
        console.error(`[Trim] Failed to regenerate metadata for video ${id}:`, err.message);
      });
    }

    res.json(updated);
  });

  // Helper function to trim SRT transcript to a time range
  function trimTranscriptToRange(srt: string, startMs: number, endMs: number): string {
    const lines = srt.split('\n');
    const result: string[] = [];
    let i = 0;

    while (i < lines.length) {
      // Look for timestamp line
      const timestampMatch = lines[i]?.match(/(\d{2}):(\d{2}):(\d{2}),(\d{3}) --> (\d{2}):(\d{2}):(\d{2}),(\d{3})/);

      if (timestampMatch) {
        const captionStartMs = parseInt(timestampMatch[1]) * 3600000 + parseInt(timestampMatch[2]) * 60000 +
                               parseInt(timestampMatch[3]) * 1000 + parseInt(timestampMatch[4]);
        const captionEndMs = parseInt(timestampMatch[5]) * 3600000 + parseInt(timestampMatch[6]) * 60000 +
                             parseInt(timestampMatch[7]) * 1000 + parseInt(timestampMatch[8]);

        // Include caption if it overlaps with the trim range
        if (captionEndMs > startMs && captionStartMs < endMs) {
          // Include the index line before timestamp if present
          if (i > 0 && /^\d+$/.test(lines[i-1]?.trim() || '')) {
            result.push(lines[i-1]);
          }
          result.push(lines[i]); // timestamp line
          // Include text lines until empty line or next timestamp
          i++;
          while (i < lines.length && lines[i]?.trim() && !lines[i]?.match(/^\d+$/)) {
            result.push(lines[i]);
            i++;
          }
          result.push(''); // Empty line separator
        } else {
          i++;
        }
      } else {
        i++;
      }
    }

    return result.join('\n');
  }

  // ========== IMMEDIATE VIDEO CUT OPERATIONS (with reversibility) ==========

  // Get next version number for a video
  async function getNextVideoVersion(videoId: number): Promise<number> {
    const ops = await db.select().from(videoOperations).where(eq(videoOperations.videoId, videoId));
    if (ops.length === 0) return 1;
    return Math.max(...ops.map(op => op.version)) + 1;
  }

  // Apply trim NOW (immediately process the video)
  app.post("/api/videos/:id/apply-trim", isAuthenticated, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    try {
      const id = Number(req.params.id);
      const video = await storage.getVideo(id);
      if (!video) return res.status(404).json({ message: "Video not found" });
      if (video.userId !== userId) return res.status(403).json({ message: "Access denied" });

      const { trimStartMs, trimEndMs } = req.body;

      // Validate
      if (trimStartMs === undefined && trimEndMs === undefined) {
        return res.status(400).json({ message: "Provide trimStartMs and/or trimEndMs" });
      }

      const inputPath = video.storagePath;
      const version = await getNextVideoVersion(id);
      const ext = path.extname(inputPath) || '.mp4'; // Default to .mp4 if no extension
      const baseName = path.basename(inputPath, path.extname(inputPath));
      const outputFileName = `${baseName}_v${version}${ext}`;
      const outputPath = path.join(path.dirname(inputPath), outputFileName);

      console.log(`[ApplyTrim] Video ${id}: v${version} - trimming ${trimStartMs || 0}ms to ${trimEndMs || 'end'} (async)`);

      // Log the operation as "processing"
      const [operation] = await db.insert(videoOperations).values({
        videoId: id,
        userId,
        operationType: trimStartMs ? "trim_start" : "trim_end",
        startMs: trimStartMs || null,
        endMs: trimEndMs || null,
        inputFile: inputPath,
        outputFile: outputPath,
        version,
        description: `Processing: Trim ${trimStartMs || 0}ms to ${trimEndMs || 'end'}`,
      }).returning();

      // Check if FFmpeg API is configured (direct call, no n8n middleware)
      const ffmpegApiUrl = process.env.FFMPEG_API_URL;
      const ffmpegApiKey = process.env.FFMPEG_API_KEY;
      const appBaseUrl = process.env.APP_BASE_URL || `http://${req.headers.host}`;

      if (ffmpegApiUrl && ffmpegApiKey) {
        // Use FFmpeg API directly for processing (offload to remote server)
        console.log(`[ApplyTrim] Using FFmpeg API at ${ffmpegApiUrl}`);

        const videoUrl = `${appBaseUrl}/uploads/${path.basename(inputPath)}`;
        const callbackUrl = `${appBaseUrl}/api/videos/cut-complete`;

        try {
          await axios.post(`${ffmpegApiUrl}/cut`, {
            videoId: id,
            operationId: operation.id,
            version,
            operationType: 'trim',
            videoUrl,
            startMs: trimStartMs || 0,
            endMs: trimEndMs || null,
            callbackUrl,
          }, {
            headers: { 'X-Api-Key': ffmpegApiKey },
            timeout: 10000  // 10s to accept job (not process it)
          });

          return res.json({
            success: true,
            processing: true,
            operationId: operation.id,
            version,
            message: `Trim started on remote server. Processing in background...`,
          });
        } catch (ffmpegErr: any) {
          console.error(`[ApplyTrim] FFmpeg API failed, falling back to local:`, ffmpegErr.message);
          // Fall through to local processing
        }
      }

      // Return immediately (local processing)
      res.json({
        success: true,
        processing: true,
        operationId: operation.id,
        version,
        message: `Trim started. Processing locally in background...`,
      });

      // Process in background
      trimVideo(inputPath, outputPath, trimStartMs || 0, trimEndMs)
        .then(async () => {
          console.log(`[ApplyTrim] Video ${id}: v${version} - completed successfully`);
          await db.update(videoOperations)
            .set({ description: `Trimmed video: ${trimStartMs || 0}ms to ${trimEndMs || 'end'}` })
            .where(eq(videoOperations.id, operation.id));
          await storage.updateVideo(id, {
            storagePath: outputPath,
            trimStartMs: 0,
            trimEndMs: null,
            status: "ready_to_edit",
          });
          // Adjust captions if they exist
          if (video.transcript && trimStartMs) {
            const adjustedTranscript = adjustCaptions(video.transcript, trimStartMs);
            await storage.updateVideo(id, { transcript: adjustedTranscript });
          }
        })
        .catch(async (err) => {
          console.error(`[ApplyTrim] Video ${id}: v${version} - failed:`, err.message);
          await db.update(videoOperations)
            .set({ description: `FAILED: ${err.message}`, isReverted: true })
            .where(eq(videoOperations.id, operation.id));
        });
    } catch (err: any) {
      console.error("Apply trim error:", err);
      res.status(500).json({ message: "Failed to apply trim", error: err.message });
    }
  });

  // Apply a single confidentiality segment cut NOW
  app.post("/api/videos/:id/apply-cut", isAuthenticated, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    try {
      const id = Number(req.params.id);
      const video = await storage.getVideo(id);
      if (!video) return res.status(404).json({ message: "Video not found" });
      if (video.userId !== userId) return res.status(403).json({ message: "Access denied" });

      const { startTime, endTime, segmentId } = req.body;

      if (!startTime || !endTime) {
        return res.status(400).json({ message: "Provide startTime and endTime (HH:MM:SS format)" });
      }

      const inputPath = video.storagePath;
      const version = await getNextVideoVersion(id);
      const ext = path.extname(inputPath) || '.mp4';
      const baseName = path.basename(inputPath, path.extname(inputPath));
      const outputFileName = `${baseName}_v${version}${ext}`;
      const outputPath = path.join(path.dirname(inputPath), outputFileName);

      const startMs = parseTimeToMs(startTime);
      const endMs = parseTimeToMs(endTime);

      if (startMs === null || endMs === null) {
        return res.status(400).json({ message: "Invalid time format. Use HH:MM:SS or MM:SS" });
      }

      console.log(`[ApplyCut] Video ${id}: v${version} - cutting ${startTime} to ${endTime}`);

      // Log the operation as "processing"
      const [operation] = await db.insert(videoOperations).values({
        videoId: id,
        userId,
        operationType: "cut_segment",
        startMs,
        endMs,
        inputFile: inputPath,
        outputFile: outputPath,
        version,
        confidentialitySegmentId: segmentId || null,
        description: `Processing: Cut segment ${startTime} to ${endTime}`,
      }).returning();

      // Check if FFmpeg API is configured (direct call, no n8n middleware)
      const ffmpegApiUrl = process.env.FFMPEG_API_URL;
      const ffmpegApiKey = process.env.FFMPEG_API_KEY;
      const appBaseUrl = process.env.APP_BASE_URL || `http://${req.headers.host}`;

      if (ffmpegApiUrl && ffmpegApiKey) {
        // Use FFmpeg API directly for processing (offload to remote server)
        console.log(`[ApplyCut] Using FFmpeg API at ${ffmpegApiUrl}`);

        const videoUrl = `${appBaseUrl}/uploads/${path.basename(inputPath)}`;
        const callbackUrl = `${appBaseUrl}/api/videos/cut-complete`;
        const progressUrl = `${appBaseUrl}/api/videos/cut-progress`;

        // Initialize progress in memory
        operationProgress.set(operation.id, {
          operationId: operation.id,
          videoId: id,
          stage: 'submitted',
          percent: 5,
          message: 'Submitting to FFmpeg server...',
          updatedAt: Date.now(),
        });

        try {
          await axios.post(`${ffmpegApiUrl}/cut`, {
            videoId: id,
            operationId: operation.id,
            version,
            operationType: 'cut_segment',
            videoUrl,
            cutStartTime: startTime,
            cutEndTime: endTime,
            callbackUrl,
            progressUrl,  // NEW: FFmpeg server will POST progress updates here
          }, {
            headers: { 'X-Api-Key': ffmpegApiKey },
            timeout: 10000  // 10s to accept job (not process it)
          });

          return res.json({
            success: true,
            processing: true,
            operationId: operation.id,
            version,
            message: `Cut started on remote server. Processing in background...`,
          });
        } catch (ffmpegErr: any) {
          console.error(`[ApplyCut] FFmpeg API failed, falling back to local:`, ffmpegErr.message);
          // Fall through to local processing
        }
      }

      // Local processing (fallback or default)
      res.json({
        success: true,
        processing: true,
        operationId: operation.id,
        version,
        message: `Cut started. Processing locally in background...`,
      });

      // Process in background (after response sent)
      processVideoWithCuts(inputPath, outputPath, 0, null, [{ startTime, endTime }])
        .then(async () => {
          console.log(`[ApplyCut] Video ${id}: v${version} - completed successfully`);
          await db.update(videoOperations)
            .set({ description: `Cut segment: ${startTime} to ${endTime}` })
            .where(eq(videoOperations.id, operation.id));
          await storage.updateVideo(id, { storagePath: outputPath, status: "ready_to_edit" });
        })
        .catch(async (err) => {
          console.error(`[ApplyCut] Video ${id}: v${version} - failed:`, err.message);
          await db.update(videoOperations)
            .set({ description: `FAILED: ${err.message}`, isReverted: true })
            .where(eq(videoOperations.id, operation.id));
        });

    } catch (err: any) {
      console.error("Apply cut error:", err);
      res.status(500).json({ message: "Failed to start cut", error: err.message });
    }
  });

  // Callback endpoint for FFmpeg API video cut completion (public - ffmpeg server calls this)
  app.post("/api/videos/cut-complete", async (req, res) => {
    try {
      const { videoId, operationId, version, success, outputFile, error, outputUrl } = req.body;

      console.log(`[CutComplete] Received callback for video ${videoId}, operation ${operationId}, success=${success}`);

      if (!videoId || !operationId) {
        return res.status(400).json({ message: "Missing videoId or operationId" });
      }

      if (success) {
        // Download the processed file from ffmpeg server if outputUrl provided
        if (outputUrl) {
          const outputFileName = `processed_v${version}_${Date.now()}.mp4`;
          const outputPath = path.join('uploads', outputFileName);

          console.log(`[CutComplete] Downloading processed file from ${outputUrl}`);
          const response = await axios.get(outputUrl, { responseType: 'stream' });
          const writer = fs.createWriteStream(outputPath);
          response.data.pipe(writer);

          await new Promise((resolve, reject) => {
            writer.on('finish', resolve);
            writer.on('error', reject);
          });

          // Update video to point to new file
          await storage.updateVideo(videoId, {
            storagePath: outputPath,
            status: "ready_to_edit",
          });

          // Update operation as complete
          await db.update(videoOperations)
            .set({
              description: `Cut completed via FFmpeg API`,
              outputFile: outputPath
            })
            .where(eq(videoOperations.id, operationId));

          console.log(`[CutComplete] Video ${videoId} updated to ${outputPath}`);

          // Trigger automatic retranscription in background
          triggerRetranscription(videoId, outputPath).catch(err => {
            console.error(`[CutComplete] Auto-retranscription failed for video ${videoId}:`, err.message);
          });
        } else {
          // Just mark as complete (file already in place)
          await db.update(videoOperations)
            .set({ description: `Cut completed` })
            .where(eq(videoOperations.id, operationId));

          await storage.updateVideo(videoId, { status: "ready_to_edit" });

          // Trigger automatic retranscription in background
          const video = await storage.getVideo(videoId);
          if (video?.storagePath) {
            triggerRetranscription(videoId, video.storagePath).catch(err => {
              console.error(`[CutComplete] Auto-retranscription failed for video ${videoId}:`, err.message);
            });
          }
        }

        res.json({ success: true, message: "Video updated, retranscription started" });
      } else {
        // Mark operation as failed
        await db.update(videoOperations)
          .set({
            description: `FAILED: ${error || 'Unknown error'}`,
            isReverted: true
          })
          .where(eq(videoOperations.id, operationId));

        await storage.updateVideo(videoId, { status: "ready_to_edit" });

        console.log(`[CutComplete] Operation ${operationId} failed: ${error}`);
        res.json({ success: false, message: error });
      }
    } catch (err: any) {
      console.error("[CutComplete] Error processing callback:", err);
      res.status(500).json({ message: err.message });
    }
  });

  // Progress webhook for FFmpeg server to POST updates (public - no auth needed)
  app.post("/api/videos/cut-progress", async (req, res) => {
    try {
      const { operationId, videoId, stage, percent, message, frame, fps, time, bitrate, speed } = req.body;

      if (!operationId) {
        return res.status(400).json({ message: "Missing operationId" });
      }

      console.log(`[CutProgress] Op ${operationId}: ${stage} ${percent}% - ${message || ''} ${time || ''} ${speed || ''}`);

      operationProgress.set(operationId, {
        operationId,
        videoId,
        stage: stage || 'processing',
        percent: percent || 0,
        message: message || '',
        frame,
        fps,
        time,
        bitrate,
        speed,
        updatedAt: Date.now(),
      });

      res.json({ success: true });
    } catch (err: any) {
      console.error("[CutProgress] Error:", err);
      res.status(500).json({ message: err.message });
    }
  });

  // Get progress for an operation (frontend polls this)
  app.get("/api/videos/:videoId/operation/:operationId/progress", async (req, res) => {
    try {
      const operationId = Number(req.params.operationId);
      const progress = operationProgress.get(operationId);

      if (progress) {
        res.json(progress);
      } else {
        // No progress yet - return initial state
        res.json({
          operationId,
          videoId: Number(req.params.videoId),
          stage: 'submitted',
          percent: 5,
          message: 'Waiting for server...',
          updatedAt: Date.now(),
        });
      }
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  // Get operation history for a video
  app.get("/api/videos/:id/operations", isAuthenticated, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    try {
      const id = Number(req.params.id);
      const video = await storage.getVideo(id);
      if (!video) return res.status(404).json({ message: "Video not found" });
      if (video.userId !== userId) return res.status(403).json({ message: "Access denied" });

      const ops = await db.select().from(videoOperations)
        .where(eq(videoOperations.videoId, id))
        .orderBy(videoOperations.version);

      res.json(ops);
    } catch (err: any) {
      console.error("Get operations error:", err);
      res.status(500).json({ message: "Failed to get operations" });
    }
  });

  // Undo an operation (revert to previous version)
  app.post("/api/videos/:id/undo", isAuthenticated, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    try {
      const id = Number(req.params.id);
      const video = await storage.getVideo(id);
      if (!video) return res.status(404).json({ message: "Video not found" });
      if (video.userId !== userId) return res.status(403).json({ message: "Access denied" });

      // Get all operations for this video
      const ops = await db.select().from(videoOperations)
        .where(eq(videoOperations.videoId, id))
        .orderBy(videoOperations.version);

      // Find the last non-reverted operation
      const lastOp = ops.filter(op => !op.isReverted).pop();
      if (!lastOp) {
        return res.status(400).json({ message: "No operations to undo" });
      }

      // Check if the input file still exists
      if (!fs.existsSync(lastOp.inputFile)) {
        return res.status(400).json({ message: "Previous version file no longer exists" });
      }

      console.log(`[Undo] Video ${id}: reverting from v${lastOp.version} to input file`);

      // Mark operation as reverted
      await db.update(videoOperations)
        .set({
          isReverted: true,
          revertedAt: new Date(),
          revertedBy: userId,
        })
        .where(eq(videoOperations.id, lastOp.id));

      // Log the undo operation
      const undoVersion = await getNextVideoVersion(id);
      await db.insert(videoOperations).values({
        videoId: id,
        userId,
        operationType: "undo",
        inputFile: lastOp.outputFile,
        outputFile: lastOp.inputFile,
        version: undoVersion,
        description: `Undo: reverted from v${lastOp.version}`,
      });

      // Update video to point back to previous file
      const updated = await storage.updateVideo(id, {
        storagePath: lastOp.inputFile,
      });

      res.json({
        success: true,
        message: `Reverted to previous version`,
        revertedOperation: lastOp,
        video: updated,
      });
    } catch (err: any) {
      console.error("Undo error:", err);
      res.status(500).json({ message: "Failed to undo operation", error: err.message });
    }
  });

  // Re-transcribe a video (after trim/cut operations)
  app.post("/api/videos/:id/retranscribe", isAuthenticated, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    try {
      const id = Number(req.params.id);
      const video = await storage.getVideo(id);
      if (!video) return res.status(404).json({ message: "Video not found" });
      if (video.userId !== userId) return res.status(403).json({ message: "Access denied" });

      if (!video.storagePath) {
        return res.status(400).json({ message: "No video file available" });
      }

      // Mark as transcribing
      await storage.updateVideo(id, { status: "transcribing" });

      // Return immediately - process in background
      res.json({
        success: true,
        message: "Transcription started. This may take a few minutes.",
      });

      // Process in background
      const publicBaseUrl = process.env.PUBLIC_BASE_URL || `http://${req.headers.host}`;
      const filename = path.basename(video.storagePath);
      const publicUrl = `${publicBaseUrl}/uploads/${filename}`;

      console.log(`[ReTranscribe] Video ${id}: sending to transcription API: ${publicUrl}`);

      try {
        const params = new URLSearchParams();
        params.append('video_url', publicUrl);
        params.append('language_code', 'en');

        const response = await axios.post('http://72.60.225.136:8001/transcribe', params, {
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          timeout: 300000
        });

        const { text, srt } = response.data || {};
        const rawTranscript = srt || text;

        if (!rawTranscript) {
          throw new Error("No transcript returned from API");
        }

        // Strip milliseconds from SRT timecodes (00:01:23,456 --> 00:01:23)
        const transcript = stripMillisecondsFromSrt(rawTranscript);

        await storage.updateVideo(id, {
          status: "ready_to_edit",
          transcript: transcript,
        });

        console.log(`[ReTranscribe] Video ${id}: transcription complete, ${transcript.length} chars`);

        // Regenerate metadata with new transcript
        generateMetadata(id, transcript).catch(err => {
          console.error(`[ReTranscribe] Video ${id}: metadata generation failed:`, err.message);
        });

      } catch (err: any) {
        console.error(`[ReTranscribe] Video ${id}: failed:`, err.message);
        await storage.updateVideo(id, {
          status: "ready_to_edit", // Don't mark as failed, just keep old transcript
          errorMessage: `Re-transcription failed: ${err.message}`,
        });
      }
    } catch (err: any) {
      console.error("Re-transcribe error:", err);
      res.status(500).json({ message: "Failed to start transcription", error: err.message });
    }
  });

  // ========== VIDEO ENHANCEMENT ROUTES ==========

  // Get available enhancement presets
  app.get("/api/videos/enhancement-presets", isAuthenticated, async (req, res) => {
    res.json(VIDEO_ENHANCEMENT_PRESETS);
  });

  // Get video quality metrics
  app.get("/api/videos/:id/quality-metrics", isAuthenticated, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    try {
      const id = Number(req.params.id);
      const video = await storage.getVideo(id);
      if (!video) return res.status(404).json({ message: "Video not found" });
      if (video.userId !== userId) return res.status(403).json({ message: "Access denied" });

      const metrics = await getVideoQualityMetrics(video.storagePath);
      res.json(metrics);
    } catch (err) {
      console.error("Quality metrics error:", err);
      res.status(500).json({ message: "Failed to get quality metrics" });
    }
  });

  // Enhance video quality (for Zoom calls, low-quality recordings)
  app.post("/api/videos/:id/enhance", isAuthenticated, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    try {
      const id = Number(req.params.id);
      const video = await storage.getVideo(id);
      if (!video) return res.status(404).json({ message: "Video not found" });
      if (video.userId !== userId) return res.status(403).json({ message: "Access denied" });

      const { preset = 'standard' } = req.body;

      // Validate preset
      if (!VIDEO_ENHANCEMENT_PRESETS[preset as keyof typeof VIDEO_ENHANCEMENT_PRESETS]) {
        return res.status(400).json({
          message: "Invalid preset",
          availablePresets: Object.keys(VIDEO_ENHANCEMENT_PRESETS)
        });
      }

      // Generate output path
      const inputPath = video.storagePath;
      const timestamp = Date.now();
      const outputPath = `uploads/enhanced_${id}_${preset}_${timestamp}.mp4`;

      // Start enhancement in background
      res.json({
        message: "Video enhancement started",
        preset,
        estimatedTime: "This may take several minutes depending on video length"
      });

      // Process in background
      try {
        console.log(`[Enhancement] Starting ${preset} enhancement for video ${id}`);
        await enhanceVideo(inputPath, outputPath, preset as keyof typeof VIDEO_ENHANCEMENT_PRESETS);

        // Update video with new enhanced path (backup original)
        const originalPath = video.storagePath;
        await storage.updateVideo(id, {
          storagePath: outputPath,
          // Store original path in metadata or a backup field if needed
        });

        console.log(`[Enhancement] Completed for video ${id}. Original: ${originalPath}, Enhanced: ${outputPath}`);
      } catch (enhanceError) {
        console.error(`[Enhancement] Failed for video ${id}:`, enhanceError);
        // Clean up failed output file
        try {
          await fs.promises.unlink(outputPath);
        } catch {}
      }
    } catch (err) {
      console.error("Enhancement error:", err);
      res.status(500).json({ message: "Failed to start enhancement" });
    }
  });

  // ========== CLIP ROUTES ==========

  // Get all clips for a parent video
  app.get('/api/videos/:id/clips', async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });
    try {
      const parentId = Number(req.params.id);
      
      // Verify user owns the parent video
      const parentVideo = await storage.getVideo(parentId);
      if (!parentVideo) {
        return res.status(404).json({ message: "Video not found" });
      }
      if (parentVideo.userId !== userId) {
        return res.status(403).json({ message: "Access denied" });
      }
      
      const clips = await storage.getClipsForVideo(parentId, userId);
      res.json(clips);
    } catch (error) {
      console.error("Error fetching clips:", error);
      res.status(500).json({ message: "Failed to fetch clips" });
    }
  });

  // AI-powered clip suggestion
  app.post('/api/videos/:id/suggest-clips', async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });
    try {
      const parentId = Number(req.params.id);
      const { customPrompt } = req.body || {};
      const video = await storage.getVideo(parentId);
      
      if (!video) {
        return res.status(404).json({ message: "Video not found" });
      }
      if (video.userId !== userId) {
        return res.status(403).json({ message: "Access denied" });
      }
      if (!video.transcript) {
        return res.status(400).json({ message: "No transcript available for clip analysis" });
      }
      if (!video.youtubeId) {
        return res.status(400).json({ message: "Video must be published to YouTube first" });
      }

      // Calculate trim offset - if video was trimmed, transcript timestamps need adjustment
      const trimOffsetSec = video.trimStartMs ? Math.floor(video.trimStartMs / 1000) : 0;
      const hasOffset = trimOffsetSec > 0;
      
      console.log(`[Clip Suggest] Analyzing video ${parentId} for viral clips (trim offset: ${trimOffsetSec}s)`);

      // Build custom instruction if user provided one
      const customInstruction = customPrompt && typeof customPrompt === 'string' && customPrompt.trim()
        ? `\n\nUSER GUIDANCE: ${customPrompt.trim().substring(0, 500)}\n`
        : '';

      // Use OpenAI to analyze transcript and suggest viral clips
      const prompt = `You are a viral content expert. Analyze this video transcript and identify the best 3-5 potential viral short clips (30-90 seconds each).
${hasOffset ? `\nIMPORTANT: This transcript has timestamps from the ORIGINAL recording. The published YouTube video was TRIMMED - it starts ${trimOffsetSec} seconds into the original. So timestamp "00:05:00" in the transcript corresponds to 0:00 in the published video. When you provide startSec and endSec values, give times relative to the PUBLISHED YouTube video (subtract ${trimOffsetSec} seconds from any transcript timestamps you reference). Do not suggest clips that would have negative start times.` : ''}
${customInstruction}
For each clip, provide:
1. startSec: Start time in seconds (relative to the published YouTube video, NOT the original transcript)
2. endSec: End time in seconds (clip should be 30-90 seconds)
3. title: A catchy, clickable title under 60 characters
4. description: Brief description under 200 characters
5. hashtags: 3-5 relevant hashtags (comma-separated, include #shorts)
6. sentiment: The emotional tone (positive, negative, neutral, inspiring, controversial, humorous)
7. priority: Score 1-10 based on viral potential
8. reason: Brief explanation of why this clip would go viral

Look for:
- Emotional peaks or surprising moments
- Quotable statements or strong opinions
- Controversial or thought-provoking content
- Inspiring or motivational segments
- Funny or entertaining moments
- Key insights or revelations

TRANSCRIPT:
${video.transcript.substring(0, 15000)}

Respond with a JSON object: { "clips": [...] }`;

      const response = await openaiClient.chat.completions.create({
        model: "gpt-4o",
        messages: [{ role: "user", content: prompt }],
        response_format: { type: "json_object" },
        max_tokens: 2000,
      });

      const content = response.choices[0]?.message?.content || "{}";
      let parsed;
      try {
        parsed = JSON.parse(content);
      } catch {
        console.error("[Clip Suggest] Failed to parse AI response:", content);
        return res.status(500).json({ message: "Failed to parse AI suggestions" });
      }

      console.log(`[Clip Suggest] Found ${parsed.clips?.length || 0} potential clips`);
      res.json({ clips: parsed.clips || [] });
    } catch (error: any) {
      console.error("Error suggesting clips:", error);
      res.status(500).json({ message: error.message || "Failed to suggest clips" });
    }
  });

  // Create a new clip from a parent video
  app.post('/api/videos/:id/clips', async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });
    try {
      const parentId = Number(req.params.id);
      const { startSec, endSec, title, description, hashtags, thumbnailPrompt } = req.body;

      const parentVideo = await storage.getVideo(parentId);
      if (!parentVideo) {
        return res.status(404).json({ message: "Parent video not found" });
      }
      if (parentVideo.userId !== userId) {
        return res.status(403).json({ message: "Access denied" });
      }

      // Validate times
      if (typeof startSec !== 'number' || typeof endSec !== 'number') {
        return res.status(400).json({ message: "Start and end times are required" });
      }
      if (endSec <= startSec) {
        return res.status(400).json({ message: "End time must be after start time" });
      }

      // Create clip as a new video entry with parent reference
      // Sanitize inputs - only allow specific whitelisted fields
      const safeTitle = typeof title === 'string' ? title.substring(0, 200) : "";
      const safeDescription = typeof description === 'string' ? description.substring(0, 2000) : "";
      const safeHashtags = typeof hashtags === 'string' ? hashtags.substring(0, 500) : "";
      const safeThumbnailPrompt = typeof thumbnailPrompt === 'string' ? thumbnailPrompt.substring(0, 500) : "";
      
      const clip = await storage.createVideo({
        userId, // userId is derived from req.user.claims.sub above, not from client
        originalFilename: `clip_${parentId}_${startSec}-${endSec}.mp4`,
        storagePath: parentVideo.storagePath,
        status: "ready_to_edit",
        parentVideoId: parentId,
        startSec,
        endSec,
        title: safeTitle,
        description: safeDescription,
        hashtags: safeHashtags,
        thumbnailPrompt: safeThumbnailPrompt,
        language: parentVideo.language,
        speakerImageUrl: parentVideo.speakerImageUrl,
      });

      console.log(`[Clip Create] Created clip ${clip.id} from parent ${parentId} (${startSec}s - ${endSec}s)`);
      res.status(201).json(clip);
    } catch (error: any) {
      console.error("Error creating clip:", error);
      res.status(500).json({ message: error.message || "Failed to create clip" });
    }
  });

  // Admin: Get all videos across the platform
  app.get('/api/admin/all-videos', async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });
    
    const user = await getUserFromDb(userId);
    
    if (!user || (user.role !== 'superadmin' && user.role !== 'admin')) {
      return res.status(403).json({ message: "Admin access required" });
    }
    
    try {
      const allVideos = await storage.getAllVideos();
      res.json(allVideos);
    } catch (error) {
      console.error("Error fetching all videos:", error);
      res.status(500).json({ message: "Failed to fetch videos" });
    }
  });

  // Generate Metadata (AI)
  app.post(api.videos.generateMetadata.path, async (req, res) => {
    const id = Number(req.params.id);
    const video = await storage.getVideo(id);
    if (!video) return res.status(404).json({ message: "Video not found" });
    if (!video.transcript) return res.status(400).json({ message: "No transcript available yet" });

    // Update status
    await storage.updateVideo(id, { status: "generating_metadata" });

    // Background generation
    generateMetadata(id, video.transcript).catch(console.error);

    res.json(await storage.getVideo(id));
  });

  // Generate Thumbnail (AI) with speaker image compositing
    app.post(api.videos.generateThumbnail.path, async (req, res) => {
        const id = Number(req.params.id);
        const { prompt } = req.body;
        
        try {
            console.log(`[Image Gen] Triggering image generation for video ${id} with prompt: ${prompt}`);
            
            if (!prompt) {
                return res.status(400).json({ message: "Thumbnail prompt is required" });
            }

            const video = await storage.getVideo(id);
            if (!video) return res.status(404).json({ message: "Video not found" });

            // Check for speaker image to include
            let speakerFilePath: string | null = null;
            if (video.speakerImageUrl) {
                // Extract filename from URL
                try {
                    const urlObj = new URL(video.speakerImageUrl);
                    const fileName = path.basename(urlObj.pathname);
                    const testPath = path.join('uploads', fileName);
                    if (fs.existsSync(testPath)) {
                        speakerFilePath = testPath;
                    }
                } catch {
                    const testPath = path.join('uploads', path.basename(video.speakerImageUrl));
                    if (fs.existsSync(testPath)) {
                        speakerFilePath = testPath;
                    }
                }
            }
            
            let imageBuffer: Buffer;
            
            if (speakerFilePath) {
                // Send speaker image to Gemini and ask it to create a hyper-realistic thumbnail
                // featuring THAT person in the described scene
                console.log(`[Image Gen] Creating photorealistic thumbnail with speaker: ${speakerFilePath}`);

                const sharp = (await import('sharp')).default;
                const { openrouter } = await import('./services/openrouter');

                // Read and convert speaker image to base64
                const speakerImageBuffer = fs.readFileSync(speakerFilePath);
                const speakerB64 = speakerImageBuffer.toString('base64');

                // Detect image type
                const speakerMeta = await sharp(speakerImageBuffer).metadata();
                const mimeType = speakerMeta.format === 'png' ? 'image/png' : 'image/jpeg';

                console.log(`[Image Gen] Speaker image: ${speakerMeta.width}x${speakerMeta.height} ${mimeType}`);

                // Warn if image is too small for good AI recreation
                const minDimension = Math.min(speakerMeta.width || 0, speakerMeta.height || 0);
                if (minDimension < 256) {
                    console.log(`[Image Gen] WARNING: Speaker image is small (${minDimension}px). Recommend 512x512+ for better likeness recreation.`);
                }

                // Extract the text overlay and subtitle from the prompt if present
                const textOverlayMatch = prompt.match(/TEXT OVERLAY:\s*"([^"]+)"/i);
                const textOverlay = textOverlayMatch ? textOverlayMatch[1] : "";
                const subtitleMatch = prompt.match(/SUBTITLE:\s*"([^"]+)"/i);
                const subtitle = subtitleMatch ? subtitleMatch[1] : "";

                // Create the prompt for Gemini - ask it to reimagine this person in thumbnail style
                const reimaginePrompt = `You are creating a YouTube thumbnail. Look at this person's photo and create a NEW hyper-realistic image of THIS SAME PERSON in a dramatic thumbnail style.

IMPORTANT: The generated image must feature the SAME PERSON from the reference photo - same face, same features, same identity. Transform them into a professional YouTube thumbnail.

Style requirements:
- Hyper-realistic, 8K quality
- Dramatic, high-contrast lighting (like studio lighting)
- Vibrant, bold colors
- Close-up or medium shot
- The person should be wearing business casual clothing (no ties or formal suits)
- Expressive facial expression matching the mood
- 16:9 aspect ratio
- Professional YouTube thumbnail aesthetic

Scene/mood from the video: ${prompt.replace(/TEXT OVERLAY:.*$/i, '').replace(/SUBTITLE:.*$/i, '').trim()}

TEXT ON THE THUMBNAIL:
${textOverlay ? `1. MAIN TEXT (large, bold, white/yellow with dark outline): "${textOverlay}"` : ''}
${subtitle ? `2. SUBTITLE (smaller text below the main text, white with dark outline): "${subtitle}"` : ''}

${textOverlay && subtitle ? `Layout example:
   "${textOverlay}" (BIG, BOLD)
   "${subtitle}" (smaller, below)` : ''}

Create a scroll-stopping thumbnail featuring this person with the text rendered on the image.`;

                try {
                    const response = await openrouter.chat.completions.create({
                        model: "google/gemini-2.5-flash-image",
                        messages: [
                            {
                                role: "user",
                                content: [
                                    {
                                        type: "image_url",
                                        image_url: {
                                            url: `data:${mimeType};base64,${speakerB64}`
                                        }
                                    },
                                    {
                                        type: "text",
                                        text: reimaginePrompt
                                    }
                                ]
                            }
                        ],
                        // @ts-ignore - OpenRouter extension
                        modalities: ["image", "text"],
                        // @ts-ignore
                        image_config: {
                            aspect_ratio: "16:9",
                            image_size: "1K"
                        }
                    });

                    const message = response.choices[0]?.message;

                    // Extract image from response
                    // @ts-ignore
                    if (message?.images && Array.isArray(message.images) && message.images.length > 0) {
                        // @ts-ignore
                        const imageData = message.images[0];
                        if (imageData?.image_url?.url) {
                            const base64Match = imageData.image_url.url.match(/data:image\/[^;]+;base64,(.+)/);
                            if (base64Match) {
                                imageBuffer = Buffer.from(base64Match[1], 'base64');
                                console.log(`[Image Gen] Successfully generated photorealistic thumbnail with speaker`);
                            }
                        }
                    }

                    if (!imageBuffer) {
                        throw new Error("No image in Gemini response");
                    }
                } catch (geminiErr: any) {
                    console.log(`[Image Gen] Gemini with speaker failed: ${geminiErr.message}, falling back to standard generation`);

                    // Fallback: generate without speaker reference
                    const { generateImageWithOpenRouter } = await import('./services/openrouter');
                    const bgB64 = await generateImageWithOpenRouter(prompt);
                    imageBuffer = Buffer.from(bgB64, 'base64');
                }
            } else {
                // No speaker image - just generate a background
                console.log(`[Image Gen] No speaker image, generating with text prompt only`);
                
                let bgB64: string | undefined;

                // 1. Try OpenRouter with Gemini image model (free tier)
                try {
                    const { generateImageWithOpenRouter } = await import('./services/openrouter');
                    bgB64 = await generateImageWithOpenRouter(prompt);
                    console.log(`[Image Gen] Successfully generated with OpenRouter Gemini`);
                } catch (openRouterErr: any) {
                    console.log(`[Image Gen] OpenRouter Gemini failed: ${openRouterErr.message}, trying Hugging Face...`);

                    // 2. Try Hugging Face Stable Diffusion as fallback
                    try {
                        const { generateImageWithStableDiffusion } = await import('./replit_integrations/image/client');
                        bgB64 = await generateImageWithStableDiffusion(prompt);
                        console.log(`[Image Gen] Successfully generated with Hugging Face`);
                    } catch (hfErr: any) {
                        console.log(`[Image Gen] Hugging Face failed: ${hfErr.message}, extracting video frame...`);

                        // 3. Extract video frame as final fallback
                        try {
                            const video = await storage.getVideo(id);
                            if (video?.storagePath && fs.existsSync(video.storagePath)) {
                                const frameTime = video.trimStartMs ? Math.floor(video.trimStartMs / 1000) + 5 : 10;
                                const tempFramePath = `/tmp/frame_${id}_${Date.now()}.png`;

                                await new Promise<void>((resolve, reject) => {
                                    const ffmpeg = require('child_process').spawn('ffmpeg', [
                                        '-ss', String(frameTime),
                                        '-i', video.storagePath,
                                        '-vframes', '1',
                                        '-vf', 'scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2',
                                        '-y',
                                        tempFramePath
                                    ]);
                                    ffmpeg.on('close', (code: number) => code === 0 ? resolve() : reject(new Error(`ffmpeg exited with ${code}`)));
                                    ffmpeg.on('error', reject);
                                });

                                if (fs.existsSync(tempFramePath)) {
                                    const frameBuffer = fs.readFileSync(tempFramePath);
                                    bgB64 = frameBuffer.toString('base64');
                                    fs.unlinkSync(tempFramePath);
                                    console.log(`[Image Gen] Extracted video frame at ${frameTime}s as thumbnail`);
                                }
                            }
                        } catch (frameErr: any) {
                            console.log(`[Image Gen] Frame extraction failed: ${frameErr.message}`);
                        }
                    }
                }

                if (!bgB64) {
                    return res.status(500).json({ message: "Failed to generate image" });
                }
                imageBuffer = Buffer.from(bgB64, 'base64');
            }
            
            // Save the final image
            const fileName = `thumb_${id}_${Date.now()}.png`;
            const filePath = path.join('uploads', fileName);
            fs.writeFileSync(filePath, imageBuffer);
            const url = `/uploads/${fileName}`;
            
            console.log(`[Image Gen] Successfully generated thumbnail: ${url}`);
            await storage.updateVideo(id, { thumbnailUrl: url });
            res.json({ url });
            
        } catch (e: any) {
            console.error(`[Image Gen] Error generating thumbnail for video ${id}:`, e.message || e);
            const errorMessage = e.message || "Unknown error";
            res.status(500).json({ message: `Failed to generate thumbnail: ${errorMessage}` });
        }
    });


  // Publish to YouTube
  app.post(api.videos.publish.path, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });
    
    const id = Number(req.params.id);
    const video = await storage.getVideo(id);
    if (!video) return res.status(404).json({ message: "Video not found" });
    
    // Get user role and default channel
    const user = await getUserFromDb(userId);
    const userRole = user?.role as UserRole || 'search';
    
    // Check permission - only admin, superadmin, and creative can publish
    if (!['superadmin', 'admin', 'creative'].includes(userRole)) {
      return res.status(403).json({ message: "You do not have permission to publish videos" });
    }
    
    // Determine channel ID based on role
    let channelId: string | undefined;
    
    if (userRole === 'creative') {
      // Creative users MUST use their default channel - ignore any request body
      if (!user?.defaultChannelId) {
        return res.status(403).json({ message: "No default channel assigned. Contact an admin." });
      }
      channelId = user.defaultChannelId;
      console.log(`[YouTube Publish] Creative user publishing to default channel: ${channelId}`);
    } else {
      // Admin/superadmin can choose any channel
      channelId = req.body?.channel_id;
      if (channelId) {
        console.log(`[YouTube Publish] Admin/superadmin using channel: ${channelId}`);
      }
    }

    await storage.updateVideo(id, { status: "publishing" });
    
    // Background publish with channel_id
    publishToYouTube(id, video, channelId).then(()=>{}).catch(async (e: any) => {
        const errorDetails = {
          message: e.message,
          status: e.response?.status,
          statusText: e.response?.statusText,
          data: e.response?.data,
          code: e.code
        };
        console.error("[YouTube Publish] FAILED:", errorDetails);
        
        // Build user-friendly error message
        let errorMessage = e.message || "Unknown error";
        if (e.response?.status) {
          errorMessage = `HTTP ${e.response.status}: ${e.response.statusText || e.message}`;
        }
        if (e.response?.data?.error) {
          errorMessage += ` - ${JSON.stringify(e.response.data.error)}`;
        } else if (e.response?.data?.message) {
          errorMessage += ` - ${e.response.data.message}`;
        }
        if (e.code) {
          errorMessage += ` (Code: ${e.code})`;
        }
        
        await storage.updateVideo(id, { status: "failed", errorMessage });
    });

    res.json(await storage.getVideo(id));
  });

  // ========== CONFIDENTIALITY CHECK ROUTES ==========

  // Run confidentiality check on video transcript
  app.post('/api/videos/:id/confidentiality-check', isAuthenticated, async (req: any, res) => {
    try {
      const userId = getUserId(req);
      if (!userId) return res.status(401).json({ message: "Unauthorized" });
      const videoId = Number(req.params.id);
      
      const video = await storage.getVideo(videoId);
      if (!video) {
        return res.status(404).json({ message: "Video not found" });
      }
      if (video.userId !== userId) {
        return res.status(403).json({ message: "Access denied" });
      }
      if (!video.transcript) {
        return res.status(400).json({ message: "No transcript available. Video must be transcribed first." });
      }
      
      console.log(`[Confidentiality Check] Starting analysis for video ${videoId}`);

      // Use OpenRouter model for confidentiality analysis (configurable via env)
      // Default to Llama 3.3 70B (free tier, open source, good accuracy)
      const confidentialityModel = process.env.OPENROUTER_CONFIDENTIALITY_MODEL || "meta-llama/llama-3.3-70b-instruct";

      // Create the check record
      const check = await storage.createConfidentialityCheck({
        videoId,
        status: "running",
        triggeredBy: userId,
        modelUsed: confidentialityModel
      });
      
      // Update video status
      await storage.updateVideo(videoId, { 
        confidentialityStatus: "checking",
        lastConfidentialityCheckId: check.id
      });
      
      // AI analysis prompt
      const prompt = `You are a compliance auditor reviewing video transcripts before public publishing. Analyze this transcript and identify any content that may be confidential, proprietary, or sensitive.

Flag content that contains:
1. **Proprietary Information**: Trade secrets, proprietary processes, internal strategies, competitive advantages
2. **Financial Information**: Revenue numbers, profit margins, budget details, salary information, stock/investment details
3. **Personal/Health Information (PII/PHI)**: Names of private individuals (not public figures), addresses, phone numbers, medical conditions, personal situations
4. **Company Secrets**: Internal company names (especially clients/partners), undisclosed business relationships, internal project codenames, confidential agreements

SEVERITY GUIDELINES (be precise):
- **high**: Specific names, numbers, or identifiable details are mentioned (e.g., "we acquired Acme Corp", "$2M revenue", "John Smith's medical condition")
- **medium**: Topic is discussed but details are vague (e.g., "we acquired a company" without naming it, "significant revenue growth" without numbers)
- **low**: General discussion that could apply to any company (e.g., "companies often face acquisition challenges", generic business advice)

IMPORTANT: If someone discusses a topic (like an acquisition or growth) but does NOT name specific companies, people, or numbers, mark it as **low** severity and note "no specific names/numbers given" in the reason.

For each flagged segment, provide:
- startTime: Start time in HH:MM:SS format (find the EXACT timestamp from the transcript)
- endTime: End time in HH:MM:SS format (find the EXACT timestamp from the transcript)
- category: One of "proprietary", "financial", "personal_health", "company_secret", "other"
- severity: "low", "medium", or "high" (see guidelines above)
- reason: Brief explanation including whether specific names/numbers were mentioned
- confidence: 0.0-1.0 confidence score

If the transcript appears safe for public publishing, return an empty segments array.

TRANSCRIPT:
${video.transcript.substring(0, 20000)}

Respond with JSON only:
{
  "status": "clear" or "flagged",
  "summary": "Brief overall assessment",
  "segments": [
    {
      "startTime": "HH:MM:SS",
      "endTime": "HH:MM:SS", 
      "category": "category_name",
      "severity": "low|medium|high",
      "reason": "explanation",
      "confidence": 0.0-1.0
    }
  ]
}`;

      try {
        console.log(`[Confidentiality Check] Using model: ${confidentialityModel}`);

        const response = await openrouter.chat.completions.create({
          model: confidentialityModel,
          messages: [{ role: "user", content: prompt }],
          max_tokens: 3000,
        });

        const rawContent = response.choices[0]?.message?.content || "{}";
        // Extract JSON from response (some models include reasoning text before JSON)
        const jsonMatch = rawContent.match(/\{[\s\S]*\}/);
        const content = jsonMatch ? jsonMatch[0] : "{}";
        let parsed;
        try {
          parsed = JSON.parse(content);
        } catch {
          console.error("[Confidentiality Check] Failed to parse AI response:", content);
          await storage.updateConfidentialityCheck(check.id, { 
            status: "error", 
            errorMessage: "Failed to parse AI response" 
          });
          await storage.updateVideo(videoId, { confidentialityStatus: "error" });
          return res.status(500).json({ message: "Failed to parse AI response" });
        }

        // Count severities and add IDs to segments
        const rawSegments = parsed.segments || [];
        const segments = rawSegments.map((s: any, idx: number) => ({
          ...s,
          id: `seg_${check.id}_${idx}`,
          resolutionStatus: "pending"
        }));
        
        const highCount = segments.filter((s: any) => s.severity === 'high').length;
        const mediumCount = segments.filter((s: any) => s.severity === 'medium').length;
        const lowCount = segments.filter((s: any) => s.severity === 'low').length;

        // Update the check record
        const updatedCheck = await storage.updateConfidentialityCheck(check.id, {
          status: "completed",
          overallStatus: segments.length > 0 ? "flagged" : "clear",
          segments,
          summary: parsed.summary || null,
          highCount,
          mediumCount,
          lowCount,
        });

        // Update video status
        await storage.updateVideo(videoId, { 
          confidentialityStatus: segments.length > 0 ? "flagged" : "clear"
        });

        console.log(`[Confidentiality Check] Completed for video ${videoId}: ${segments.length} segments flagged`);
        res.json(updatedCheck);
        
      } catch (aiError: any) {
        console.error("[Confidentiality Check] AI error:", aiError);
        await storage.updateConfidentialityCheck(check.id, { 
          status: "error", 
          errorMessage: aiError.message || "AI analysis failed" 
        });
        await storage.updateVideo(videoId, { confidentialityStatus: "error" });
        res.status(500).json({ message: aiError.message || "AI analysis failed" });
      }
      
    } catch (error: any) {
      console.error("Error running confidentiality check:", error);
      res.status(500).json({ message: error.message || "Failed to run confidentiality check" });
    }
  });

  // Get latest confidentiality check for a video
  app.get('/api/videos/:id/confidentiality-check', isAuthenticated, async (req: any, res) => {
    try {
      const userId = getUserId(req);
      if (!userId) return res.status(401).json({ message: "Unauthorized" });
      const videoId = Number(req.params.id);
      
      const video = await storage.getVideo(videoId);
      if (!video) {
        return res.status(404).json({ message: "Video not found" });
      }
      if (video.userId !== userId) {
        return res.status(403).json({ message: "Access denied" });
      }
      
      const check = await storage.getLatestConfidentialityCheck(videoId);
      res.json(check || null);
    } catch (error: any) {
      console.error("Error fetching confidentiality check:", error);
      res.status(500).json({ message: error.message || "Failed to fetch confidentiality check" });
    }
  });

  // Update confidentiality segment (times and/or resolution status)
  const updateSegmentResolutionSchema = z.object({
    resolutionStatus: z.enum(["pending", "resolved", "ignored"]).optional(),
    resolutionNote: z.string().optional(),
    startTime: z.string().optional(),
    endTime: z.string().optional(),
  });

  app.patch('/api/videos/:id/confidentiality-check/segments/:segmentId', isAuthenticated, async (req: any, res) => {
    try {
      const userId = getUserId(req);
      if (!userId) return res.status(401).json({ message: "Unauthorized" });

      const videoId = Number(req.params.id);
      const segmentId = req.params.segmentId;

      // Verify video ownership
      const video = await storage.getVideo(videoId);
      if (!video) {
        return res.status(404).json({ message: "Video not found" });
      }
      if (video.userId !== userId) {
        return res.status(403).json({ message: "Access denied" });
      }

      // Get the latest check
      const check = await storage.getLatestConfidentialityCheck(videoId);
      if (!check) {
        return res.status(404).json({ message: "No confidentiality check found for this video" });
      }

      // Validate request body
      const parseResult = updateSegmentResolutionSchema.safeParse(req.body);
      if (!parseResult.success) {
        return res.status(400).json({ message: "Invalid request", errors: parseResult.error.errors });
      }

      const { resolutionStatus, resolutionNote, startTime, endTime } = parseResult.data;

      // Find and update the segment
      const segments = (check.segments as any[]) || [];
      const segmentIndex = segments.findIndex((s: any) => s.id === segmentId);

      if (segmentIndex === -1) {
        return res.status(404).json({ message: "Segment not found" });
      }

      // Build update object
      const segmentUpdate: any = { ...segments[segmentIndex] };

      // Update times if provided
      if (startTime !== undefined) {
        segmentUpdate.startTime = startTime;
      }
      if (endTime !== undefined) {
        segmentUpdate.endTime = endTime;
      }

      // Update resolution status if provided
      if (resolutionStatus !== undefined) {
        segmentUpdate.resolutionStatus = resolutionStatus;
        segmentUpdate.resolutionNote = resolutionNote || null;
        segmentUpdate.resolvedAt = resolutionStatus !== "pending" ? new Date().toISOString() : null;
        segmentUpdate.resolvedBy = resolutionStatus !== "pending" ? userId : null;
      }

      segments[segmentIndex] = segmentUpdate;

      // Update the check record
      const updatedCheck = await storage.updateConfidentialityCheck(check.id, {
        segments,
      });

      // Recalculate unresolved counts if resolution status changed
      if (resolutionStatus !== undefined) {
        const unresolvedSegments = segments.filter((s: any) => s.resolutionStatus === "pending");

        // Update video confidentiality status if all segments resolved
        if (unresolvedSegments.length === 0 && segments.length > 0) {
          await storage.updateVideo(videoId, { confidentialityStatus: "resolved" });
        } else if (unresolvedSegments.length > 0) {
          await storage.updateVideo(videoId, { confidentialityStatus: "flagged" });
        }
      }

      console.log(`[Confidentiality] Updated segment ${segmentId}`, { resolutionStatus, startTime, endTime });
      res.json(updatedCheck);

    } catch (error: any) {
      console.error("Error updating segment resolution:", error);
      res.status(500).json({ message: error.message || "Failed to update segment resolution" });
    }
  });

  // ========== VIDEO CAPTIONS (multi-language) ==========

  // GET /api/videos/:id/captions - List all captions for a video
  app.get('/api/videos/:id/captions', isAuthenticated, async (req: any, res) => {
    try {
      const videoId = parseInt(req.params.id);
      const captions = await storage.getVideoCaptions(videoId);
      res.json(captions);
    } catch (error: any) {
      console.error("Error fetching captions:", error);
      res.status(500).json({ message: error.message || "Failed to fetch captions" });
    }
  });

  // POST /api/videos/:id/captions - Create/update caption for a language
  app.post('/api/videos/:id/captions', isAuthenticated, async (req: any, res) => {
    try {
      const videoId = parseInt(req.params.id);
      const { language, languageName, content, isOriginal } = req.body;

      if (!language || !content) {
        return res.status(400).json({ message: "Language and content are required" });
      }

      // Check if caption already exists for this language
      const existing = await storage.getVideoCaption(videoId, language);

      let caption;
      if (existing) {
        caption = await storage.updateVideoCaption(existing.id, {
          content,
          languageName: languageName || existing.languageName,
          isOriginal: isOriginal ?? existing.isOriginal,
        });
      } else {
        caption = await storage.createVideoCaption({
          videoId,
          language,
          languageName: languageName || language.toUpperCase(),
          content,
          format: "srt",
          isOriginal: isOriginal ?? false,
          isAutoTranslated: false,
        });
      }

      res.json(caption);
    } catch (error: any) {
      console.error("Error saving caption:", error);
      res.status(500).json({ message: error.message || "Failed to save caption" });
    }
  });

  // DELETE /api/videos/:id/captions/:language - Delete caption
  app.delete('/api/videos/:id/captions/:language', isAuthenticated, async (req: any, res) => {
    try {
      const videoId = parseInt(req.params.id);
      const language = req.params.language;

      await storage.deleteVideoCaption(videoId, language);
      res.json({ success: true });
    } catch (error: any) {
      console.error("Error deleting caption:", error);
      res.status(500).json({ message: error.message || "Failed to delete caption" });
    }
  });

  // POST /api/videos/captions/translate - Translate captions to multiple languages
  app.post('/api/videos/captions/translate', isAuthenticated, async (req: any, res) => {
    try {
      const { videoId, sourceLanguage, targetLanguages } = req.body;

      if (!videoId || !sourceLanguage || !targetLanguages || !Array.isArray(targetLanguages)) {
        return res.status(400).json({ message: "videoId, sourceLanguage, and targetLanguages array are required" });
      }

      // Get source caption - try exact match first, then fall back to base language code
      let sourceCaption = await storage.getVideoCaption(videoId, sourceLanguage);

      // If not found and source has a region code (e.g., "en-US"), try base code (e.g., "en")
      if (!sourceCaption && sourceLanguage.includes("-")) {
        const baseLanguage = sourceLanguage.split("-")[0];
        console.log(`[Caption Translation] Source ${sourceLanguage} not found, trying base language ${baseLanguage}`);
        sourceCaption = await storage.getVideoCaption(videoId, baseLanguage);
      }

      if (!sourceCaption) {
        return res.status(404).json({ message: `No caption found for source language: ${sourceLanguage}` });
      }

      console.log(`[Caption Translation] Found source caption with language: ${sourceCaption.language}`);

      // Import translation service
      const { translateSrt } = await import("./services/captionTranslation");
      const { SUPPORTED_LANGUAGES } = await import("@shared/schema");

      const translations: Record<string, string> = {};
      const errors: Record<string, string> = {};

      // Helper to add delay between API calls
      const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

      // Translate to each target language (sequentially with delay to avoid rate limiting)
      for (let i = 0; i < targetLanguages.length; i++) {
        const targetLang = targetLanguages[i];
        try {
          const targetLangName = SUPPORTED_LANGUAGES[targetLang] || targetLang;
          console.log(`[Caption Translation] Translating ${videoId} from ${sourceLanguage} to ${targetLang} (${i + 1}/${targetLanguages.length})`);

          const translated = await translateSrt(
            sourceCaption.content,
            sourceLanguage,
            targetLang,
            targetLangName
          );

          translations[targetLang] = translated;

          // Save the translated caption
          const existing = await storage.getVideoCaption(videoId, targetLang);
          if (existing) {
            await storage.updateVideoCaption(existing.id, {
              content: translated,
              isAutoTranslated: true,
            });
          } else {
            await storage.createVideoCaption({
              videoId,
              language: targetLang,
              languageName: targetLangName,
              content: translated,
              format: "srt",
              isOriginal: false,
              isAutoTranslated: true,
            });
          }

          console.log(`[Caption Translation] Saved translation for ${targetLang}`);

          // Add delay between translations to avoid rate limiting (skip delay after last one)
          if (i < targetLanguages.length - 1) {
            console.log(`[Caption Translation] Waiting 1s before next translation...`);
            await sleep(1000);
          }
        } catch (langError: any) {
          console.error(`[Caption Translation] Error translating to ${targetLang}:`, langError.message || langError);
          errors[targetLang] = langError.message || "Translation failed";

          // Still add delay after errors to let the API recover
          if (i < targetLanguages.length - 1) {
            await sleep(2000);
          }
        }
      }

      res.json({ translations, errors: Object.keys(errors).length > 0 ? errors : undefined });
    } catch (error: any) {
      console.error("Error translating captions:", error);
      res.status(500).json({ message: error.message || "Failed to translate captions" });
    }
  });

  // ========== ADMIN ROUTES ==========
  
  // Helper to get user with role from database
  async function getUserWithRole(userId: string): Promise<{ role: UserRole | null; defaultChannelId: string | null }> {
    const user = await getUserFromDb(userId);
    return { 
      role: user?.role as UserRole || null,
      defaultChannelId: user?.defaultChannelId || null
    };
  }
  
  // Get all users (superadmin only)
  app.get('/api/admin/users', requireSuperadmin, async (req, res) => {
    try {
      const allUsers = await storage.getAllUsers();
      // For each user, also get their assigned channels
      const usersWithChannels = await Promise.all(
        allUsers.map(async (user) => ({
          ...user,
          channels: await storage.getUserChannels(user.id)
        }))
      );
      res.json(usersWithChannels);
    } catch (error) {
      console.error("Error fetching users:", error);
      res.status(500).json({ message: "Failed to fetch users" });
    }
  });
  
  // Create user manually (superadmin only)
  const createUserSchema = z.object({
    email: z.string().email("Valid email is required"),
    firstName: z.string().optional(),
    lastName: z.string().optional(),
    role: z.enum(["admin", "creative", "search"]),
    defaultChannelId: z.string().nullable().optional(),
    notes: z.string().nullable().optional(),
    channelIds: z.array(z.string()).optional(),
  });
  
  app.post('/api/admin/users', requireSuperadmin, async (req, res) => {
    try {
      const parsed = createUserSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: parsed.error.errors[0].message });
      }
      // Generate a unique ID for manual users (prefix with 'manual_')
      const userId = `manual_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
      const user = await storage.createUserManual({
        id: userId,
        email: parsed.data.email,
        firstName: parsed.data.firstName,
        lastName: parsed.data.lastName,
        role: parsed.data.role,
        defaultChannelId: parsed.data.defaultChannelId || null,
        notes: parsed.data.notes || null,
      });
      // Set assigned channels if provided
      if (parsed.data.channelIds) {
        await storage.setUserChannels(userId, parsed.data.channelIds);
      }
      // Return user with channels
      const channels = await storage.getUserChannels(userId);
      res.status(201).json({ ...user, channels });
    } catch (error: any) {
      console.error("Error creating user:", error);
      if (error.code === '23505') { // Unique constraint violation
        return res.status(409).json({ message: "A user with this email already exists" });
      }
      res.status(500).json({ message: "Failed to create user" });
    }
  });
  
  // Update user details (superadmin only)
  const updateUserSchema = z.object({
    email: z.string().email("Valid email is required").optional(),
    firstName: z.string().optional(),
    lastName: z.string().optional(),
    role: z.enum(["admin", "creative", "search"]).optional(),
    defaultChannelId: z.string().nullable().optional(),
    notes: z.string().nullable().optional(),
    channelIds: z.array(z.string()).optional(),
  });
  
  app.patch('/api/admin/users/:userId', requireSuperadmin, async (req, res) => {
    try {
      const { userId } = req.params;
      const parsed = updateUserSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: parsed.error.errors[0].message });
      }
      const { channelIds, ...userUpdates } = parsed.data;
      const updated = await storage.updateUserDetails(userId, userUpdates);
      if (!updated) {
        return res.status(404).json({ message: "User not found" });
      }
      // Update assigned channels if provided
      if (channelIds !== undefined) {
        await storage.setUserChannels(userId, channelIds);
      }
      // Return user with channels
      const channels = await storage.getUserChannels(userId);
      res.json({ ...updated, channels });
    } catch (error: any) {
      console.error("Error updating user:", error);
      if (error.code === '23505') {
        return res.status(409).json({ message: "A user with this email already exists" });
      }
      res.status(500).json({ message: "Failed to update user" });
    }
  });
  
  // Update user role (superadmin only)
  app.patch('/api/admin/users/:userId/role', requireSuperadmin, async (req, res) => {
    try {
      const { userId } = req.params;
      const { role } = req.body;
      if (!['admin', 'creative', 'search'].includes(role)) {
        return res.status(400).json({ message: "Invalid role. Use: admin, creative, or search" });
      }
      const updated = await storage.updateUserRole(userId, role);
      if (!updated) {
        return res.status(404).json({ message: "User not found" });
      }
      res.json(updated);
    } catch (error) {
      console.error("Error updating user role:", error);
      res.status(500).json({ message: "Failed to update role" });
    }
  });
  
  // Update user's default channel (superadmin only - for creatives)
  app.patch('/api/admin/users/:userId/default-channel', requireSuperadmin, async (req, res) => {
    try {
      const { userId } = req.params;
      const { channelId } = req.body;
      const updated = await storage.updateUserDefaultChannel(userId, channelId || null);
      if (!updated) {
        return res.status(404).json({ message: "User not found" });
      }
      res.json(updated);
    } catch (error) {
      console.error("Error updating default channel:", error);
      res.status(500).json({ message: "Failed to update default channel" });
    }
  });
  
  // Delete user (superadmin only)
  app.delete('/api/admin/users/:userId', requireSuperadmin, async (req: any, res) => {
    try {
      const { userId } = req.params;
      const currentUserId = getUserId(req);
      // Prevent deleting yourself
      if (userId === currentUserId) {
        return res.status(400).json({ message: "You cannot delete yourself" });
      }
      await storage.deleteUser(userId);
      res.json({ message: "User deleted successfully" });
    } catch (error) {
      console.error("Error deleting user:", error);
      res.status(500).json({ message: "Failed to delete user" });
    }
  });
  
  // Get all YouTube channels
  app.get('/api/admin/channels', requireAdmin, async (req, res) => {
    try {
      const channels = await storage.getAllChannels();
      res.json(channels);
    } catch (error) {
      console.error("Error fetching channels:", error);
      res.status(500).json({ message: "Failed to fetch channels" });
    }
  });
  
  // Add a new YouTube channel (admin only)
  const createChannelSchema = z.object({
    id: z.string().min(1, "Channel ID is required"),
    name: z.string().min(1, "Channel name is required"),
  });
  
  app.post('/api/admin/channels', requireAdmin, async (req, res) => {
    try {
      const parsed = createChannelSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: parsed.error.errors[0].message });
      }
      const channel = await storage.createChannel(parsed.data);
      if (!channel) {
        return res.status(409).json({ message: "Channel with this ID already exists" });
      }
      res.status(201).json(channel);
    } catch (error) {
      console.error("Error creating channel:", error);
      res.status(500).json({ message: "Failed to create channel" });
    }
  });
  
  // Delete a YouTube channel (admin only)
  app.delete('/api/admin/channels/:channelId', requireAdmin, async (req, res) => {
    try {
      await storage.deleteChannel(req.params.channelId);
      res.json({ success: true });
    } catch (error) {
      console.error("Error deleting channel:", error);
      res.status(500).json({ message: "Failed to delete channel" });
    }
  });
  
  // Assign channel to user (superadmin only)
  const assignChannelSchema = z.object({
    channelId: z.string().min(1, "Channel ID is required"),
  });
  
  app.post('/api/admin/users/:userId/channels', requireSuperadmin, async (req, res) => {
    try {
      const { userId } = req.params;
      const parsed = assignChannelSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: parsed.error.errors[0].message });
      }
      // Verify channel exists
      const channel = await storage.getChannel(parsed.data.channelId);
      if (!channel) {
        return res.status(404).json({ message: "Channel not found" });
      }
      await storage.assignUserChannel(userId, parsed.data.channelId);
      const channels = await storage.getUserChannels(userId);
      res.json(channels);
    } catch (error) {
      console.error("Error assigning channel:", error);
      res.status(500).json({ message: "Failed to assign channel" });
    }
  });
  
  // Remove channel from user (superadmin only)
  app.delete('/api/admin/users/:userId/channels/:channelId', requireSuperadmin, async (req, res) => {
    try {
      const { userId, channelId } = req.params;
      await storage.removeUserChannel(userId, channelId);
      const channels = await storage.getUserChannels(userId);
      res.json(channels);
    } catch (error) {
      console.error("Error removing channel:", error);
      res.status(500).json({ message: "Failed to remove channel" });
    }
  });

  // ============================================
  // COMPANY MANAGEMENT (superadmin only)
  // ============================================

  // Get all companies
  app.get('/api/admin/companies', requireSuperadmin, async (req, res) => {
    try {
      const allCompanies = await storage.getAllCompanies();
      res.json(allCompanies);
    } catch (error) {
      console.error("Error fetching companies:", error);
      res.status(500).json({ message: "Failed to fetch companies" });
    }
  });

  // Create a new company
  app.post('/api/admin/companies', requireSuperadmin, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });
    try {
      const { name, industry, description, address, city, state, zipCode, country, phone, email, website } = req.body;
      if (!name) {
        return res.status(400).json({ message: "Company name is required" });
      }
      const newCompany = await storage.createCompany({
        name,
        industry,
        description,
        address,
        city,
        state,
        zipCode,
        country: country || "USA",
        phone,
        email,
        website,
        ownerId: userId,
      });

      // Trigger n8n local business research workflow asynchronously
      const geo = zipCode || city || address;
      if (geo) {
        const webhookUrl = process.env.LEADS_WEBHOOK_URL;
        if (webhookUrl) {
          // Fire and forget - don't block the response
          (async () => {
            try {
              const callbackUrl = process.env.APP_BASE_URL
                ? `${process.env.APP_BASE_URL}/api/companies/webhook/research-results`
                : process.env.PUBLIC_BASE_URL
                  ? `${process.env.PUBLIC_BASE_URL}/api/companies/webhook/research-results`
                  : 'https://app.askstephen.ai/api/companies/webhook/research-results';

              const webhookPayload = {
                domain: "askstephen.ai",
                webapp: "Video-Publisher-AI",
                source: "admin-company-create",
                user_id: userId,
                company_id: newCompany.id,
                company_name: name,
                keyword: industry || name,
                geo,
                address,
                city,
                state,
                zip_code: zipCode,
                search_types: ["competitor", "ideal_customer", "partner"],
                verify_emails: false,
                callback_url: callbackUrl,
              };

              console.log(`[Company Research] Triggering n8n workflow for company ${newCompany.id}:`, JSON.stringify(webhookPayload));

              const response = await axios.post(webhookUrl, webhookPayload, { timeout: 30000 });
              console.log(`[Company Research] n8n webhook response for company ${newCompany.id}:`, response.status);
            } catch (webhookError: any) {
              console.error(`[Company Research] Failed to trigger n8n for company ${newCompany.id}:`, webhookError.message);
              // Don't fail the company creation if webhook fails
            }
          })();
        } else {
          console.log(`[Company Research] LEADS_WEBHOOK_URL not configured, skipping research trigger for company ${newCompany.id}`);
        }
      } else {
        console.log(`[Company Research] No location data for company ${newCompany.id}, skipping research trigger`);
      }

      res.status(201).json(newCompany);
    } catch (error) {
      console.error("Error creating company:", error);
      res.status(500).json({ message: "Failed to create company" });
    }
  });

  // Update a company
  app.patch('/api/admin/companies/:id', requireSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const updates = req.body;
      const updated = await storage.updateCompany(parseInt(id), updates);
      res.json(updated);
    } catch (error) {
      console.error("Error updating company:", error);
      res.status(500).json({ message: "Failed to update company" });
    }
  });

  // Trigger local business research for a company
  app.post('/api/admin/companies/:id/research', requireSuperadmin, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    try {
      const companyId = parseInt(req.params.id);
      const company = await storage.getCompany(companyId);

      if (!company) {
        return res.status(404).json({ message: "Company not found" });
      }

      const geo = company.zipCode || company.city || company.address;
      if (!geo) {
        return res.status(400).json({ message: "Company needs a location (ZIP, city, or address) to run research" });
      }

      const webhookUrl = process.env.LEADS_WEBHOOK_URL;
      if (!webhookUrl) {
        return res.status(500).json({ message: "LEADS_WEBHOOK_URL not configured" });
      }

      // Mark research as pending
      await storage.updateCompany(companyId, {
        metadata: {
          ...((company.metadata as object) || {}),
          researchStatus: 'pending',
          researchTriggeredAt: new Date().toISOString(),
          researchTriggeredBy: userId,
        }
      });

      // Fire async - don't block response
      (async () => {
        try {
          const callbackUrl = process.env.APP_BASE_URL
            ? `${process.env.APP_BASE_URL}/api/companies/webhook/research-results`
            : process.env.PUBLIC_BASE_URL
              ? `${process.env.PUBLIC_BASE_URL}/api/companies/webhook/research-results`
              : 'https://app.askstephen.ai/api/companies/webhook/research-results';

          const webhookPayload = {
            domain: "askstephen.ai",
            webapp: "Video-Publisher-AI",
            source: "admin-manual-research",
            user_id: userId,
            company_id: companyId,
            company_name: company.name,
            keyword: company.industry || company.name,
            geo,
            address: company.address,
            city: company.city,
            state: company.state,
            zip_code: company.zipCode,
            search_types: ["competitor", "ideal_customer", "partner"],
            verify_emails: false,
            callback_url: callbackUrl,
          };

          console.log(`[Company Research] Manual trigger for company ${companyId}:`, JSON.stringify(webhookPayload));

          await storage.updateCompany(companyId, {
            metadata: {
              ...((company.metadata as object) || {}),
              researchStatus: 'running',
              researchTriggeredAt: new Date().toISOString(),
            }
          });

          const response = await axios.post(webhookUrl, webhookPayload, { timeout: 30000 });
          console.log(`[Company Research] n8n response for company ${companyId}:`, response.status);
        } catch (webhookError: any) {
          console.error(`[Company Research] Failed for company ${companyId}:`, webhookError.message);
          await storage.updateCompany(companyId, {
            metadata: {
              ...((company.metadata as object) || {}),
              researchStatus: 'error',
              researchError: webhookError.message,
            }
          });
        }
      })();

      res.json({ message: "Research triggered", companyId, status: "pending" });
    } catch (error: any) {
      console.error("Error triggering company research:", error);
      res.status(500).json({ message: error.message || "Failed to trigger research" });
    }
  });

  // Get company research results
  app.get('/api/admin/companies/:id/research', requireSuperadmin, async (req, res) => {
    try {
      const companyId = parseInt(req.params.id);
      const company = await storage.getCompany(companyId);

      if (!company) {
        return res.status(404).json({ message: "Company not found" });
      }

      const metadata = (company.metadata as any) || {};
      res.json({
        companyId,
        companyName: company.name,
        status: metadata.researchStatus || 'not_started',
        triggeredAt: metadata.researchTriggeredAt,
        completedAt: metadata.researchCompletedAt,
        error: metadata.researchError,
        data: metadata.researchData,
        counts: {
          competitors: metadata.competitorCount || 0,
          idealCustomers: metadata.idealCustomerCount || 0,
          partners: metadata.partnerCount || 0,
        }
      });
    } catch (error: any) {
      console.error("Error fetching company research:", error);
      res.status(500).json({ message: error.message || "Failed to fetch research" });
    }
  });

  // Delete a company
  app.delete('/api/admin/companies/:id', requireSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      await storage.deleteCompany(parseInt(id));
      res.json({ message: "Company deleted" });
    } catch (error) {
      console.error("Error deleting company:", error);
      res.status(500).json({ message: "Failed to delete company" });
    }
  });

  // Callback endpoint for n8n to send company research results (public - no auth)
  app.post('/api/companies/webhook/research-results', async (req, res) => {
    try {
      console.log(`[Company Research Webhook] Received callback:`, JSON.stringify(req.body).slice(0, 1000));

      const { company_id, results, competitors, ideal_customers, partners, error } = req.body;

      if (!company_id) {
        return res.status(400).json({ message: "Missing company_id" });
      }

      const companyId = typeof company_id === 'string' ? parseInt(company_id) : company_id;
      if (isNaN(companyId)) {
        return res.status(400).json({ message: "Invalid company_id format" });
      }

      const company = await storage.getCompany(companyId);
      if (!company) {
        return res.status(404).json({ message: "Company not found" });
      }

      if (error) {
        console.error(`[Company Research Webhook] Research failed for company ${companyId}:`, error);
        // Store error in company metadata
        await storage.updateCompany(companyId, {
          metadata: {
            ...((company.metadata as object) || {}),
            researchStatus: 'error',
            researchError: error,
            researchCompletedAt: new Date().toISOString(),
          }
        });
        return res.json({ success: false, company_id: companyId, error });
      }

      // Combine all results into structured format
      const researchData = {
        competitors: competitors || results?.competitors || [],
        idealCustomers: ideal_customers || results?.ideal_customers || [],
        partners: partners || results?.partners || [],
        rawResults: results,
      };

      // Store results in company metadata
      await storage.updateCompany(companyId, {
        metadata: {
          ...((company.metadata as object) || {}),
          researchStatus: 'completed',
          researchData,
          researchCompletedAt: new Date().toISOString(),
          competitorCount: researchData.competitors.length,
          idealCustomerCount: researchData.idealCustomers.length,
          partnerCount: researchData.partners.length,
        }
      });

      console.log(`[Company Research Webhook] Research completed for company ${companyId}: ${researchData.competitors.length} competitors, ${researchData.idealCustomers.length} customers, ${researchData.partners.length} partners`);

      res.json({
        success: true,
        company_id: companyId,
        counts: {
          competitors: researchData.competitors.length,
          idealCustomers: researchData.idealCustomers.length,
          partners: researchData.partners.length,
        }
      });
    } catch (error: any) {
      console.error("[Company Research Webhook] Error processing callback:", error.message);
      res.status(500).json({ message: error.message || "Failed to process webhook callback" });
    }
  });

  // ============================================
  // SOCIAL ACCOUNTS MANAGEMENT (superadmin only)
  // ============================================

  // Get all social accounts
  app.get('/api/admin/social-accounts', requireSuperadmin, async (req, res) => {
    try {
      const accounts = await storage.getAllSocialAccounts();
      res.json(accounts);
    } catch (error) {
      console.error("Error fetching social accounts:", error);
      res.status(500).json({ message: "Failed to fetch social accounts" });
    }
  });

  // Create a new social account
  app.post('/api/admin/social-accounts', requireSuperadmin, async (req, res) => {
    try {
      const { userId, platform, accountId, accountName, accountEmail, channelId, profileImageUrl } = req.body;
      if (!userId || !platform) {
        return res.status(400).json({ message: "User ID and platform are required" });
      }
      const newAccount = await storage.createSocialAccount({
        userId,
        platform,
        accountId,
        accountName,
        accountEmail,
        channelId,
        profileImageUrl,
        isActive: true,
      });
      res.status(201).json(newAccount);
    } catch (error) {
      console.error("Error creating social account:", error);
      res.status(500).json({ message: "Failed to create social account" });
    }
  });

  // Update a social account
  app.patch('/api/admin/social-accounts/:id', requireSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const updates = req.body;
      const updated = await storage.updateSocialAccount(parseInt(id), updates);
      res.json(updated);
    } catch (error) {
      console.error("Error updating social account:", error);
      res.status(500).json({ message: "Failed to update social account" });
    }
  });

  // Delete a social account
  app.delete('/api/admin/social-accounts/:id', requireSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      await storage.deleteSocialAccount(parseInt(id));
      res.json({ message: "Social account deleted" });
    } catch (error) {
      console.error("Error deleting social account:", error);
      res.status(500).json({ message: "Failed to delete social account" });
    }
  });

  // Get user's social accounts
  app.get('/api/admin/users/:userId/social-accounts', requireSuperadmin, async (req, res) => {
    try {
      const { userId } = req.params;
      const accounts = await storage.getUserSocialAccounts(userId);
      res.json(accounts);
    } catch (error) {
      console.error("Error fetching user social accounts:", error);
      res.status(500).json({ message: "Failed to fetch user social accounts" });
    }
  });

  // Get current user's channels (for publish dropdown - admins only)
  app.get('/api/my-channels', isAuthenticated, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });
    try {
      const channels = await storage.getUserChannels(userId);
      res.json(channels);
    } catch (error) {
      console.error("Error fetching user channels:", error);
      res.status(500).json({ message: "Failed to fetch channels" });
    }
  });
  
  // Get current user's role and publish info
  app.get('/api/me/publish-info', isAuthenticated, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });
    try {
      const user = await getUserFromDb(userId);
      if (!user) return res.status(404).json({ message: "User not found" });
      
      const role = user.role as UserRole || 'search';
      const canPublish = role === 'superadmin' || role === 'admin' || role === 'creative';
      const showChannelSelector = role === 'superadmin' || role === 'admin';
      
      let channels: { id: string; name: string }[] = [];
      let defaultChannel: { id: string; name: string } | null = null;
      
      if (showChannelSelector) {
        // Superadmin and admin see ALL channels
        channels = await storage.getAllChannels();
      } else if (role === 'creative' && user.defaultChannelId) {
        const channel = await storage.getChannel(user.defaultChannelId);
        if (channel) {
          defaultChannel = { id: channel.id, name: channel.name };
        }
      }
      
      res.json({ role, canPublish, showChannelSelector, channels, defaultChannel });
    } catch (error) {
      console.error("Error fetching publish info:", error);
      res.status(500).json({ message: "Failed to fetch publish info" });
    }
  });
  
  // Seed initial YouTube channels (one-time setup)
  app.post('/api/admin/seed', requireAdmin, async (req, res) => {
    try {
      const initialChannels = [
        { id: "UCa586yWZnTTfLXtZNTa5vBw", name: "askstephenai" },
        { id: "UCVAGjWUUc-5TxtD8u_VSgvg", name: "Global Realtor 4a Cause" },
        { id: "UCrc-psIutcn0R-WJxQ2TBKw", name: "ZOE: Abundant Living" },
        { id: "UCvveL795n4PD_Z5mF-fvMoQ", name: "Patching2aHealthierYou!!" },
        { id: "UCyallR3vmWKVyGqCbQXfVbg", name: "Truth in Data" },
      ];
      
      const created = [];
      for (const ch of initialChannels) {
        const result = await storage.createChannel(ch);
        if (result) created.push(result);
      }
      
      res.json({ message: `Seeded ${created.length} channels`, channels: created });
    } catch (error) {
      console.error("Error seeding channels:", error);
      res.status(500).json({ message: "Failed to seed channels" });
    }
  });
  
  // Make vanwilson the superadmin (bootstrap endpoint - only works if no superadmin exists)
  app.post('/api/bootstrap-superadmin', isAuthenticated, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });
    try {
      const userEmail = req.auth?.claims?.email as string | undefined;
      
      // Only the designated owner can become superadmin - strict email match
      const SUPERADMIN_EMAIL = 'vfw4444@gmail.com';
      console.log("[Bootstrap] Attempting bootstrap for email:", userEmail);
      if (!userEmail || userEmail.toLowerCase() !== SUPERADMIN_EMAIL.toLowerCase()) {
        return res.status(403).json({ message: "Unauthorized" });
      }
      
      // Check if any superadmin exists
      const allUsers = await storage.getAllUsers();
      const hasSuperadmin = allUsers.some(u => u.role === 'superadmin');
      
      if (hasSuperadmin) {
        return res.status(403).json({ message: "Superadmin already exists" });
      }
      
      // Make current user superadmin
      const updated = await storage.updateUserRole(userId, 'superadmin');
      res.json({ message: "You are now the superadmin", user: updated });
    } catch (error) {
      console.error("Error bootstrapping superadmin:", error);
      res.status(500).json({ message: "Failed to bootstrap superadmin" });
    }
  });

  // Export all admin data as CSV (superadmin only)
  app.get('/api/admin/export-csv', requireSuperadmin, async (req, res) => {
    try {
      const allUsers = await storage.getAllUsers();
      // Get users with their channels (same pattern as /api/admin/users)
      const users = await Promise.all(
        allUsers.map(async (user) => ({
          ...user,
          channels: await storage.getUserChannels(user.id)
        }))
      );
      const channels = await storage.getAllChannels();
      
      // Build CSV content
      let csv = '';
      
      // Users section
      csv += '=== USERS ===\n';
      csv += 'ID,Email,First Name,Last Name,Role,Default Channel ID,Notes,Assigned Channels\n';
      for (const user of users) {
        const channelNames = user.channels?.map((c: any) => c.name).join('; ') || '';
        const escapeCsv = (val: string | null | undefined) => {
          if (!val) return '';
          // Escape quotes and wrap in quotes if contains comma, quote, or newline
          if (val.includes(',') || val.includes('"') || val.includes('\n')) {
            return `"${val.replace(/"/g, '""')}"`;
          }
          return val;
        };
        csv += `${escapeCsv(user.id)},${escapeCsv(user.email)},${escapeCsv(user.firstName)},${escapeCsv(user.lastName)},${escapeCsv(user.role)},${escapeCsv(user.defaultChannelId)},${escapeCsv(user.notes)},${escapeCsv(channelNames)}\n`;
      }
      
      csv += '\n=== CHANNELS ===\n';
      csv += 'Channel ID,Channel Name\n';
      for (const channel of channels) {
        const escapeCsv = (val: string | null | undefined) => {
          if (!val) return '';
          if (val.includes(',') || val.includes('"') || val.includes('\n')) {
            return `"${val.replace(/"/g, '""')}"`;
          }
          return val;
        };
        csv += `${escapeCsv(channel.id)},${escapeCsv(channel.name)}\n`;
      }
      
      // Set headers for file download
      const timestamp = new Date().toISOString().split('T')[0];
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename="admin-export-${timestamp}.csv"`);
      res.send(csv);
    } catch (error) {
      console.error("Error exporting CSV:", error);
      res.status(500).json({ message: "Failed to export data" });
    }
  });

  // ===================
  // WORKBOOK ROUTES
  // ===================
  
  // Get workbook progress for current user
  app.get('/api/workbook/progress', requirePickoneRole, async (req: any, res) => {
    try {
      const userId = getUserId(req)!
      const progress = await storage.getWorkbookProgress(userId);
      res.json(progress);
    } catch (error) {
      console.error("Error fetching workbook progress:", error);
      res.status(500).json({ message: "Failed to fetch progress" });
    }
  });

  // Create or update workbook progress
  app.post('/api/workbook/progress', requirePickoneRole, async (req: any, res) => {
    try {
      const userId = getUserId(req)!
      const progress = await storage.upsertWorkbookProgress(userId, req.body);
      res.json(progress);
    } catch (error) {
      console.error("Error saving workbook progress:", error);
      res.status(500).json({ message: "Failed to save progress" });
    }
  });

  // Get core value for current user
  app.get('/api/workbook/core-value', requirePickoneRole, async (req: any, res) => {
    try {
      const userId = getUserId(req)!
      const coreValue = await storage.getCoreValue(userId);
      res.json(coreValue);
    } catch (error) {
      console.error("Error fetching core value:", error);
      res.status(500).json({ message: "Failed to fetch core value" });
    }
  });

  // Save core value
  app.post('/api/workbook/core-value', requirePickoneRole, async (req: any, res) => {
    try {
      const userId = getUserId(req)!
      const coreValue = await storage.upsertCoreValue(userId, req.body);
      res.json(coreValue);
    } catch (error) {
      console.error("Error saving core value:", error);
      res.status(500).json({ message: "Failed to save core value" });
    }
  });

  // Get SWOT analysis for current user
  app.get('/api/workbook/swot', requirePickoneRole, async (req: any, res) => {
    try {
      const userId = getUserId(req)!
      const businessArea = req.query.businessArea as string || 'overall';
      const swot = await storage.getSwotAnalysis(userId, businessArea);
      res.json(swot);
    } catch (error) {
      console.error("Error fetching SWOT:", error);
      res.status(500).json({ message: "Failed to fetch SWOT" });
    }
  });

  // Get all SWOT analyses for current user
  app.get('/api/workbook/swot/all', requirePickoneRole, async (req: any, res) => {
    try {
      const userId = getUserId(req)!
      const swots = await storage.getAllSwotAnalyses(userId);
      res.json(swots);
    } catch (error) {
      console.error("Error fetching all SWOTs:", error);
      res.status(500).json({ message: "Failed to fetch SWOTs" });
    }
  });

  // Save SWOT analysis
  app.post('/api/workbook/swot', requirePickoneRole, async (req: any, res) => {
    try {
      const userId = getUserId(req)!
      const swot = await storage.upsertSwotAnalysis(userId, req.body);
      res.json(swot);
    } catch (error) {
      console.error("Error saving SWOT:", error);
      res.status(500).json({ message: "Failed to save SWOT" });
    }
  });

  // Get root cause chart for current user
  app.get('/api/workbook/root-cause', requirePickoneRole, async (req: any, res) => {
    try {
      const userId = getUserId(req)!
      const rootCause = await storage.getRootCauseChart(userId);
      res.json(rootCause);
    } catch (error) {
      console.error("Error fetching root cause:", error);
      res.status(500).json({ message: "Failed to fetch root cause" });
    }
  });

  // Save root cause chart
  app.post('/api/workbook/root-cause', requirePickoneRole, async (req: any, res) => {
    try {
      const userId = getUserId(req)!
      const rootCause = await storage.upsertRootCauseChart(userId, req.body);
      res.json(rootCause);
    } catch (error) {
      console.error("Error saving root cause:", error);
      res.status(500).json({ message: "Failed to save root cause" });
    }
  });

  // Get time audit for current user
  app.get('/api/workbook/time-audit', requirePickoneRole, async (req: any, res) => {
    try {
      const userId = getUserId(req)!
      const timeAudit = await storage.getTimeAudit(userId);
      res.json(timeAudit);
    } catch (error) {
      console.error("Error fetching time audit:", error);
      res.status(500).json({ message: "Failed to fetch time audit" });
    }
  });

  // Save time audit
  app.post('/api/workbook/time-audit', requirePickoneRole, async (req: any, res) => {
    try {
      const userId = getUserId(req)!
      const timeAudit = await storage.upsertTimeAudit(userId, req.body);
      res.json(timeAudit);
    } catch (error) {
      console.error("Error saving time audit:", error);
      res.status(500).json({ message: "Failed to save time audit" });
    }
  });

  // Get action plan for current user
  app.get('/api/workbook/action-plan', requirePickoneRole, async (req: any, res) => {
    try {
      const userId = getUserId(req)!
      const actionPlan = await storage.getActionPlan(userId);
      res.json(actionPlan);
    } catch (error) {
      console.error("Error fetching action plan:", error);
      res.status(500).json({ message: "Failed to fetch action plan" });
    }
  });

  // Save action plan
  app.post('/api/workbook/action-plan', requirePickoneRole, async (req: any, res) => {
    try {
      const userId = getUserId(req)!
      const actionPlan = await storage.upsertActionPlan(userId, req.body);
      res.json(actionPlan);
    } catch (error) {
      console.error("Error saving action plan:", error);
      res.status(500).json({ message: "Failed to save action plan" });
    }
  });

  // AI Coach endpoint
  app.post('/api/workbook/ai-coach', requirePickoneRole, async (req: any, res) => {
    try {
      const { section, action, currentAnswers, message } = req.body;
      const response = await getAICoachResponse(section, action, currentAnswers, message);
      res.json(response);
    } catch (error) {
      console.error("Error with AI coach:", error);
      res.status(500).json({ message: "AI coach unavailable" });
    }
  });

  // ===================
  // DROPBOX ROUTES
  // ===================
  
  // Integration: connection:conn_dropbox_01KE9PFV0VB4NCY65BHVMTKAXE
  const { listDropboxFiles, getDropboxAccountInfo, isDropboxConnected, getDropboxFileTemporaryLink } = await import('./cloud-providers/dropbox');
  
  // Check Dropbox connection status
  app.get('/api/dropbox/status', async (req: any, res) => {
    try {
      if (!req.user) return res.status(401).json({ message: "Unauthorized" });
      const connected = await isDropboxConnected();
      if (connected) {
        const accountInfo = await getDropboxAccountInfo();
        res.json({ connected: true, account: accountInfo });
      } else {
        res.json({ connected: false });
      }
    } catch (error) {
      console.error("Error checking Dropbox status:", error);
      res.json({ connected: false });
    }
  });
  
  // List Dropbox files in a folder
  app.get('/api/dropbox/files', async (req: any, res) => {
    try {
      if (!req.user) return res.status(401).json({ message: "Unauthorized" });
      const path = (req.query.path as string) || '';
      const files = await listDropboxFiles(path);
      res.json(files);
    } catch (error) {
      console.error("Error listing Dropbox files:", error);
      res.status(500).json({ message: "Failed to list files" });
    }
  });
  
  // Get temporary download link for a file
  app.get('/api/dropbox/download-link', async (req: any, res) => {
    try {
      if (!req.user) return res.status(401).json({ message: "Unauthorized" });
      const filePath = req.query.path as string;
      if (!filePath) return res.status(400).json({ message: "Path is required" });
      const link = await getDropboxFileTemporaryLink(filePath);
      res.json({ link });
    } catch (error) {
      console.error("Error getting download link:", error);
      res.status(500).json({ message: "Failed to get download link" });
    }
  });
  
  // Save Dropbox connection for a user
  app.post('/api/dropbox/connect', isAuthenticated, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });
    try {
      const accountInfo = await getDropboxAccountInfo();
      
      const connection = await storage.upsertCloudConnection(userId, 'dropbox', {
        accountId: accountInfo.accountId,
        accountName: accountInfo.name,
        accountEmail: accountInfo.email,
        profilePhotoUrl: accountInfo.profilePhotoUrl,
        isActive: 'true',
        lastSyncedAt: new Date(),
      });
      
      res.json(connection);
    } catch (error) {
      console.error("Error saving Dropbox connection:", error);
      res.status(500).json({ message: "Failed to save connection" });
    }
  });
  
  // Set selected folder for Dropbox
  app.post('/api/dropbox/select-folder', isAuthenticated, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });
    try {
      const { folderPath, folderName } = req.body;
      
      const connection = await storage.upsertCloudConnection(userId, 'dropbox', {
        selectedFolderPath: folderPath,
        selectedFolderName: folderName,
        lastSyncedAt: new Date(),
      });
      
      res.json(connection);
    } catch (error) {
      console.error("Error setting folder:", error);
      res.status(500).json({ message: "Failed to set folder" });
    }
  });
  
  // Get user's cloud connections
  app.get('/api/cloud-connections', isAuthenticated, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });
    try {
      const connections = await storage.getAllCloudConnections(userId);
      res.json(connections);
    } catch (error) {
      console.error("Error fetching cloud connections:", error);
      res.status(500).json({ message: "Failed to fetch connections" });
    }
  });
  
  // Search for video files recursively in Dropbox
  const { searchDropboxVideosRecursive } = await import('./cloud-providers/dropbox');
  
  app.get('/api/dropbox/search-videos', isAuthenticated, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });
    try {
      
      // Check user has connection
      const connection = await storage.getCloudConnection(userId, 'dropbox');
      if (!connection || connection.isActive !== 'true') {
        return res.status(403).json({ message: "Dropbox not connected. Please connect your account first." });
      }
      
      const basePath = (req.query.path as string) || connection.selectedFolderPath || '';
      const videos = await searchDropboxVideosRecursive(basePath);
      res.json(videos);
    } catch (error) {
      console.error("Error searching Dropbox videos:", error);
      res.status(500).json({ message: "Failed to search videos" });
    }
  });
  
  // ===================
  // VIDEO INGEST REQUESTS
  // ===================
  
  // Create ingest requests for selected videos
  app.post('/api/ingest-requests', isAuthenticated, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });
    try {
      const { videos, provider = 'dropbox' } = req.body;
      
      if (!videos || !Array.isArray(videos) || videos.length === 0) {
        return res.status(400).json({ message: "No videos selected" });
      }
      
      const requests = videos.map((video: any) => ({
        userId,
        provider,
        sourcePath: video.path,
        sourceFileName: video.name,
        sourceFileSize: video.size,
        status: 'queued' as const,
      }));
      
      const created = await storage.createVideoIngestRequests(requests);
      res.json(created);
    } catch (error) {
      console.error("Error creating ingest requests:", error);
      res.status(500).json({ message: "Failed to create ingest requests" });
    }
  });
  
  // Get user's ingest requests
  app.get('/api/ingest-requests', isAuthenticated, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });
    try {
      const requests = await storage.getVideoIngestRequestsByUser(userId);
      res.json(requests);
    } catch (error) {
      console.error("Error fetching ingest requests:", error);
      res.status(500).json({ message: "Failed to fetch ingest requests" });
    }
  });
  
  // Get single ingest request
  app.get('/api/ingest-requests/:id', isAuthenticated, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });
    try {
      const id = parseInt(req.params.id);
      
      const request = await storage.getVideoIngestRequest(id);
      if (!request || request.userId !== userId) {
        return res.status(404).json({ message: "Request not found" });
      }
      
      res.json(request);
    } catch (error) {
      console.error("Error fetching ingest request:", error);
      res.status(500).json({ message: "Failed to fetch ingest request" });
    }
  });
  
  // Cancel ingest request
  app.delete('/api/ingest-requests/:id', isAuthenticated, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });
    try {
      const id = parseInt(req.params.id);
      
      const request = await storage.getVideoIngestRequest(id);
      if (!request || request.userId !== userId) {
        return res.status(404).json({ message: "Request not found" });
      }
      
      if (request.status !== 'queued') {
        return res.status(400).json({ message: "Can only cancel queued requests" });
      }
      
      await storage.cancelVideoIngestRequest(id);
      res.json({ success: true });
    } catch (error) {
      console.error("Error cancelling ingest request:", error);
      res.status(500).json({ message: "Failed to cancel ingest request" });
    }
  });

  // ========== SEMANTIC SEARCH ROUTES ==========
  
  // Search videos using AI semantic analysis
  app.post("/api/search", isAuthenticated, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });
    try {
      const { query, limit = 10 } = req.body;
      if (!query || typeof query !== 'string' || query.trim().length === 0) {
        return res.status(400).json({ message: "Query is required" });
      }
      
      // Get all videos with transcripts
      const allVideos = await storage.getPublishedVideosWithTranscripts();
      
      if (allVideos.length === 0) {
        return res.json({ 
          success: true, 
          query: query.trim(), 
          results: [], 
          totalFound: 0,
          message: "No videos with transcripts available for search"
        });
      }
      
      // Score videos using AI
      const scoredResults = await Promise.all(
        allVideos.map(async (video) => {
          try {
            const transcriptPreview = (video.transcript || '').substring(0, 3000);
            
            const completion = await openaiClient.chat.completions.create({
              model: "gpt-4o",
              messages: [
                { 
                  role: "system", 
                  content: `You are a video content analyzer. Rate how well this video answers the user's question. Return JSON with:
                  - relevanceScore: number 0-100 (how relevant is this video to the query)
                  - relevantSegments: array of {startTime: number (seconds), endTime: number (seconds), reason: string}
                  - matchSummary: string (brief explanation of why this video is or isn't relevant)`
                },
                { 
                  role: "user", 
                  content: `User Question: "${query}"
                  
Video Title: ${video.title || video.originalFilename}
Video Transcript (excerpt):
${transcriptPreview}

Analyze this video's relevance to the user's question.`
                }
              ],
              response_format: { type: "json_object" }
            });
            
            const content = completion.choices[0].message.content;
            if (!content) throw new Error("No response from AI");
            
            let analysis;
            try {
              analysis = JSON.parse(content);
            } catch (parseErr) {
              console.error(`Failed to parse AI response for video ${video.id}:`, content);
              return null;
            }
            
            const relevanceScore = Math.min(100, Math.max(0, 
              typeof analysis.relevanceScore === 'number' ? analysis.relevanceScore :
              typeof analysis.relevance_score === 'number' ? analysis.relevance_score : 0
            ));
            
            const matchSummary = analysis.matchSummary || analysis.summary || analysis.match_summary || '';
            
            const rawSegments = analysis.relevantSegments || analysis.relevant_segments || [];
            const relevantSegments = Array.isArray(rawSegments) ? rawSegments.map((seg: any) => ({
              startTime: typeof seg.startTime === 'number' ? seg.startTime : 
                         typeof seg.start_time === 'number' ? seg.start_time : 0,
              endTime: typeof seg.endTime === 'number' ? seg.endTime : 
                       typeof seg.end_time === 'number' ? seg.end_time : 0,
              reason: seg.reason || ''
            })) : [];
            
            return {
              videoId: video.id,
              videoTitle: video.title || video.originalFilename || 'Untitled',
              thumbnailUrl: video.thumbnailUrl || null,
              youtubeId: video.youtubeId || null,
              relevanceScore,
              matchSummary,
              relevantSegments
            };
          } catch (error) {
            console.error(`Error analyzing video ${video.id}:`, error);
            return null;
          }
        })
      );
      
      const validResults = scoredResults
        .filter((r): r is NonNullable<typeof r> => r !== null && r.relevanceScore > 20)
        .sort((a, b) => b.relevanceScore - a.relevanceScore)
        .slice(0, limit);
      
      await storage.saveSearchQuery({
        userId,
        query: query.trim(),
        results: validResults,
        totalFound: validResults.length
      });
      
      res.json({
        success: true,
        query: query.trim(),
        results: validResults,
        totalFound: validResults.length
      });
      
    } catch (error: any) {
      console.error("Semantic search error:", error);
      res.status(500).json({ message: "Search failed", error: error.message });
    }
  });
  
  // Get recent search history
  app.get("/api/search/history", isAuthenticated, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });
    try {
      const limit = parseInt(req.query.limit as string) || 10;
      
      const history = await storage.getRecentSearches(userId, limit);
      res.json(history);
    } catch (error: any) {
      console.error("Search history error:", error);
      res.status(500).json({ message: "Failed to get search history" });
    }
  });

  // ========== LOCAL LEADS ROUTES ==========
  
  // Get all client businesses
  app.get('/api/leads/clients', isAuthenticated, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });
    try {
      const clients = await storage.getClientBusinesses(userId);
      res.json(clients);
    } catch (error: any) {
      console.error("Error fetching client businesses:", error);
      res.status(500).json({ message: error.message || "Failed to fetch client businesses" });
    }
  });
  
  // Create client business - auto-triggers local business research
  app.post('/api/leads/clients', isAuthenticated, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });
    try {
      // Check for duplicate business (same name for same user)
      const existingClients = await storage.getClientBusinesses(userId);
      const duplicate = existingClients.find(c =>
        c.name.toLowerCase().trim() === req.body.name?.toLowerCase()?.trim()
      );
      if (duplicate) {
        return res.status(409).json({
          message: `A business named "${req.body.name}" already exists`,
          existingId: duplicate.id
        });
      }

      const client = await storage.createClientBusiness({ ...req.body, userId });

      // Auto-trigger local business research if location data is available
      const geo = client.zipCode || client.city || client.address;
      if (geo && client.keyword) {
        // Fire and forget - don't block the response
        (async () => {
          try {
            const { executeLeadSearch } = await import("./schedulers/leadsScheduler");
            // Search for all types: competitors, ideal customers (leads), and partners
            const searchTypes: ("competitor" | "ideal_customer" | "partner")[] = ["competitor", "ideal_customer", "partner"];
            const result = await executeLeadSearch(client.id, userId, searchTypes, false, 'auto');
            console.log(`[Leads] Auto-triggered research for new client ${client.id}: searchId=${result.searchId}, status=${result.status}`);
          } catch (researchError: any) {
            console.error(`[Leads] Failed to auto-trigger research for client ${client.id}:`, researchError.message);
            // Don't fail the client creation if research trigger fails
          }
        })();
      } else {
        console.log(`[Leads] Skipping auto-research for client ${client.id}: missing location or keyword`);
      }

      res.json(client);
    } catch (error: any) {
      console.error("Error creating client business:", error);
      res.status(500).json({ message: error.message || "Failed to create client business" });
    }
  });
  
  // Delete client business
  app.delete('/api/leads/clients/:id', isAuthenticated, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });
    try {
      const id = parseInt(req.params.id);
      const client = await storage.getClientBusiness(id);
      if (!client || client.userId !== userId) {
        return res.status(404).json({ message: "Client business not found" });
      }
      await storage.deleteClientBusiness(id);
      res.json({ success: true });
    } catch (error: any) {
      console.error("Error deleting client business:", error);
      res.status(500).json({ message: error.message || "Failed to delete client business" });
    }
  });
  
  // Get SWOT analyses for a client
  app.get('/api/leads/clients/:id/swot', isAuthenticated, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });
    try {
      const clientId = parseInt(req.params.id);
      const client = await storage.getClientBusiness(clientId);
      if (!client || client.userId !== userId) {
        return res.status(404).json({ message: "Client business not found" });
      }
      const analyses = await storage.getSwotAnalysesForClient(clientId);
      res.json(analyses);
    } catch (error: any) {
      console.error("Error fetching SWOT analyses:", error);
      res.status(500).json({ message: error.message || "Failed to fetch SWOT analyses" });
    }
  });
  
  // Generate SWOT analysis for a client
  // First time: generates BOTH local and national analyses
  // Regenerate: only regenerates local (national is static industry data)
  app.post('/api/leads/clients/:id/swot', isAuthenticated, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });
    try {
      const clientId = parseInt(req.params.id);
      const client = await storage.getClientBusiness(clientId);
      if (!client || client.userId !== userId) {
        return res.status(404).json({ message: "Client business not found" });
      }

      // Get local businesses data (from Google Places via n8n)
      const localBusinesses = await storage.getLocalBusinessesByClient(clientId);
      const competitors = localBusinesses.filter(b => b.businessType === "competitor");
      const partners = localBusinesses.filter(b => b.businessType === "partner");
      const leads = localBusinesses.filter(b => b.businessType === "lead");

      // Check if national analysis already exists (only generate once)
      const existingAnalyses = await storage.getSwotAnalysesForClient(clientId);
      const hasNational = existingAnalyses.some(a => (a as any).scope === "national" && a.status === "completed");

      const results: any[] = [];

      // Helper function to generate a single SWOT analysis
      const generateSwot = async (scope: "local" | "national") => {
        const analysis = await storage.createSwotAnalysis({
          clientBusinessId: clientId,
          userId,
          scope,
          status: "generating",
          leadsAnalyzed: localBusinesses.length,
          competitorsAnalyzed: competitors.length,
          partnersAnalyzed: partners.length,
        } as any);

        try {
          console.log(`[SWOT] Generating ${scope.toUpperCase()} analysis for ${client.name} using ${SWOT_MODEL}`);

          const result = await generateVerifiedSwotAnalysis(
            client.name,
            client.businessType || "local business",
            client.address,
            client.city || undefined,
            client.state || undefined,
            client.keyword,
            localBusinesses as any[],
            scope
          );

          const updated = await storage.updateSwotAnalysis(analysis.id, {
            strengths: result.strengths,
            weaknesses: result.weaknesses,
            opportunities: result.opportunities,
            threats: result.threats,
            summary: result.summary,
            sources: result.sources,
            verificationNotes: result.verificationNotes,
            status: "completed",
            modelUsed: `${SWOT_MODEL} (${scope})`,
          });

          return updated;
        } catch (aiError: any) {
          console.error(`[SWOT] ${scope} analysis failed:`, aiError.message);
          await storage.updateSwotAnalysis(analysis.id, {
            status: "error",
            errorMessage: aiError.message,
          });
          throw aiError;
        }
      };

      // First time: generate both local AND national
      if (!hasNational) {
        console.log(`[SWOT] First run for ${client.name} - generating both LOCAL and NATIONAL analyses`);

        // Run both in parallel
        const [localResult, nationalResult] = await Promise.all([
          generateSwot("local"),
          generateSwot("national"),
        ]);

        results.push(localResult, nationalResult);
      } else {
        // Regenerate: only local (national stays the same)
        console.log(`[SWOT] Regenerating LOCAL analysis for ${client.name} (national already exists)`);
        const localResult = await generateSwot("local");
        results.push(localResult);
      }

      // Return all generated analyses
      res.json(results.length === 1 ? results[0] : results);
    } catch (error: any) {
      console.error("Error generating SWOT analysis:", error);
      res.status(500).json({ message: error.message || "Failed to generate SWOT analysis" });
    }
  });

  // Export combined SWOT analysis as PDF (both local + national + local businesses)
  app.get('/api/leads/clients/:id/swot/pdf', isAuthenticated, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    try {
      const clientId = parseInt(req.params.id);

      const client = await storage.getClientBusiness(clientId);
      if (!client || client.userId !== userId) {
        return res.status(404).json({ message: "Client business not found" });
      }

      // Get all analyses and local businesses
      const analyses = await storage.getSwotAnalysesForClient(clientId);
      const localBusinesses = await storage.getLocalBusinessesByClient(clientId);

      // Find local and national analyses
      const localAnalysis = analyses.find(a => (a as any).scope === "local" && a.status === "completed");
      const nationalAnalysis = analyses.find(a => (a as any).scope === "national" && a.status === "completed");

      // Fallback for legacy analyses without scope
      const legacyAnalysis = !localAnalysis && !nationalAnalysis ? analyses.find(a => a.status === "completed") : null;

      const { generateCombinedSwotReportHtml } = await import("./services/pdfGenerator");
      const html = generateCombinedSwotReportHtml(
        (localAnalysis || legacyAnalysis) as any,
        nationalAnalysis as any,
        client as any,
        localBusinesses as any[]
      );

      res.setHeader('Content-Type', 'text/html');
      res.setHeader('Content-Disposition', `inline; filename="SWOT-Report-${client.name.replace(/[^a-z0-9]/gi, '-')}.html"`);
      res.send(html);
    } catch (error: any) {
      console.error("Error generating combined SWOT PDF:", error);
      res.status(500).json({ message: error.message || "Failed to generate PDF" });
    }
  });

  // Export single SWOT analysis as PDF (legacy)
  app.get('/api/leads/clients/:id/swot/:swotId/pdf', isAuthenticated, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    try {
      const clientId = parseInt(req.params.id);
      const swotId = parseInt(req.params.swotId);

      const client = await storage.getClientBusiness(clientId);
      if (!client || client.userId !== userId) {
        return res.status(404).json({ message: "Client business not found" });
      }

      const analyses = await storage.getSwotAnalysesForClient(clientId);
      const analysis = analyses.find(a => a.id === swotId);

      if (!analysis) {
        return res.status(404).json({ message: "SWOT analysis not found" });
      }

      // Generate HTML report
      const html = generateSwotReportHtml(analysis as any, client as any);

      // Return HTML that can be printed to PDF via browser
      res.setHeader('Content-Type', 'text/html');
      res.setHeader('Content-Disposition', `inline; filename="SWOT-${client.name.replace(/[^a-z0-9]/gi, '-')}.html"`);
      res.send(html);
    } catch (error: any) {
      console.error("Error generating SWOT PDF:", error);
      res.status(500).json({ message: error.message || "Failed to generate PDF" });
    }
  });

  // Get available OpenRouter models for AI tasks
  app.get('/api/ai/models', isAuthenticated, async (req: any, res) => {
    res.json({
      currentModel: SWOT_MODEL,
      models: OPENROUTER_MODELS,
    });
  });

  // Get local businesses for a client (competitors, partners, leads)
  app.get('/api/leads/clients/:id/businesses', isAuthenticated, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });
    const clientId = parseInt(req.params.id);
    try {
      const client = await storage.getClientBusiness(clientId);
      if (!client) {
        return res.status(404).json({ message: "Client business not found" });
      }
      if (client.userId !== userId) {
        return res.status(403).json({ message: "Access denied" });
      }

      const localBusinesses = await storage.getLocalBusinessesByClient(clientId);
      const competitors = localBusinesses.filter(b => b.businessType === "competitor");
      const partners = localBusinesses.filter(b => b.businessType === "partner");
      const leads = localBusinesses.filter(b => b.businessType === "lead");

      res.json({
        total: localBusinesses.length,
        competitors: competitors.length,
        partners: partners.length,
        leads: leads.length,
        businesses: localBusinesses
      });
    } catch (error: any) {
      console.error("[Leads] Error fetching local businesses:", error.message);
      res.status(500).json({ message: "Failed to fetch local businesses" });
    }
  });

  // Get a single local business by clientId and businessId (secure compound key route)
  app.get('/api/local-businesses/:clientId/:businessId', isAuthenticated, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });
    try {
      const clientId = parseInt(req.params.clientId);
      const businessId = parseInt(req.params.businessId);

      // First verify the client business ownership
      const client = await storage.getClientBusiness(clientId);
      if (!client) {
        return res.status(404).json({ message: "Client business not found" });
      }
      const userRole = (req as any).session?.role;
      if (userRole !== 'superadmin' && client.userId !== userId) {
        return res.status(403).json({ message: "Access denied" });
      }

      // Then get the local business and verify it belongs to this client
      const business = await storage.getLocalBusiness(businessId);
      if (!business) {
        return res.status(404).json({ message: "Local business not found" });
      }
      if (business.clientBusinessId !== clientId) {
        return res.status(403).json({ message: "Business does not belong to this client" });
      }

      res.json(business);
    } catch (error: any) {
      console.error("Error fetching local business:", error);
      res.status(500).json({ message: error.message || "Failed to fetch local business" });
    }
  });

  // Get lead searches for a client (includes local business counts)
  app.get('/api/leads/clients/:id/searches', isAuthenticated, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });
    const clientId = parseInt(req.params.id);
    try {
      const client = await storage.getClientBusiness(clientId);
      if (!client) {
        return res.status(404).json({ message: "Client business not found" });
      }
      if (client.userId !== userId) {
        return res.status(403).json({ message: "Access denied" });
      }

      const searches = await storage.getSearchHistoryForClient(clientId);

      // Get local businesses to show actual discovered businesses
      const localBusinesses = await storage.getLocalBusinessesByClient(clientId);
      const localBusinessCounts = {
        total: localBusinesses.length,
        competitors: localBusinesses.filter(b => b.businessType === "competitor").length,
        partners: localBusinesses.filter(b => b.businessType === "partner").length,
        leads: localBusinesses.filter(b => b.businessType === "lead").length,
      };

      // Map local businesses with IDs for detail page links
      const localBusinessResults = localBusinesses.map(b => ({
        id: b.id,
        title: b.name,
        placeId: b.placeId,
        address: b.address,
        city: b.city,
        state: b.state,
        phone: b.phone,
        website: b.website,
        email: b.email,
        rating: b.rating,
        reviews: b.reviewCount,
        businessType: b.businessType,
        industry: b.industryLabel,
      }));

      // Always prefer local_businesses data (has IDs for detail links) over search history results
      const enhancedSearches = searches.map(search => ({
        ...search,
        results: localBusinesses.length > 0 ? localBusinessResults : (search.results || []),
        totalFound: localBusinesses.length > 0 ? localBusinesses.length : (search.totalFound || 0),
        localBusinessCounts,
      }));

      // If no search history but we have local businesses, create a synthetic search record
      if (searches.length === 0 && localBusinesses.length > 0) {
        const client = await storage.getClientBusiness(clientId);
        res.json([{
          id: 0,
          clientBusinessId: clientId,
          userId: userId,
          keyword: client?.keyword || '',
          geo: client?.zipCode || client?.city || client?.address || '',
          status: "completed",
          results: localBusinessResults,
          totalFound: localBusinesses.length,
          localBusinessCounts,
          createdAt: localBusinesses[0]?.createdAt || new Date(),
        }]);
        return;
      }

      res.json(enhancedSearches);
    } catch (error: any) {
      console.error("[Leads] Error fetching searches:", error.message);
      res.status(500).json({ message: "Failed to fetch lead searches" });
    }
  });

  // Trigger a new lead search for a client business
  app.post('/api/leads/clients/:id/search', isAuthenticated, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });
    const clientId = parseInt(req.params.id);
    try {
      
      const client = await storage.getClientBusiness(clientId);
      if (!client) {
        return res.status(404).json({ message: "Client business not found" });
      }
      if (client.userId !== userId) {
        return res.status(403).json({ message: "Access denied" });
      }
      
      // Validate and parse search options from request body
      const searchOptionsSchema = z.object({
        searchTypes: z.array(z.enum(["ideal_customer", "competitor", "partner"])).min(1).default(["ideal_customer", "competitor", "partner"]),
        verifyEmails: z.boolean().default(false),
      });
      
      const parseResult = searchOptionsSchema.safeParse(req.body);
      if (!parseResult.success) {
        return res.status(400).json({ message: "Invalid search options", errors: parseResult.error.errors });
      }
      
      const { searchTypes, verifyEmails } = parseResult.data;
      console.log(`[Leads] Search options: types=${searchTypes.join(',')}, verifyEmails=${verifyEmails}`);
      
      // Import and execute the lead search
      const { executeLeadSearch } = await import("./schedulers/leadsScheduler");
      const result = await executeLeadSearch(clientId, userId, searchTypes, verifyEmails, 'manual');
      
      res.json({ 
        message: "Search started", 
        searchId: result.searchId, 
        status: result.status 
      });
    } catch (error: any) {
      console.error("[Leads] Error starting search:", error.message);
      res.status(500).json({ message: error.message || "Failed to start lead search" });
    }
  });

  // Callback endpoint for n8n to send lead search results
  // This is a public endpoint (no auth) since n8n calls it
  app.post('/api/leads/webhook/results', async (req, res) => {
    try {
      console.log(`[Leads Webhook] Received callback:`, JSON.stringify(req.body).slice(0, 500));
      
      const { search_id, results, error } = req.body;
      
      if (!search_id) {
        return res.status(400).json({ message: "Missing search_id" });
      }
      
      // Extract numeric ID from "search-123" format
      const searchIdNum = typeof search_id === 'string' && search_id.startsWith('search-') 
        ? parseInt(search_id.replace('search-', ''))
        : parseInt(search_id);
      
      if (isNaN(searchIdNum)) {
        return res.status(400).json({ message: "Invalid search_id format" });
      }
      
      // Import the mapping function
      const { mapN8nResults } = await import("./schedulers/leadsScheduler");
      
      if (error) {
        await storage.updateSearchHistory(searchIdNum, {
          status: "error",
          errorMessage: error,
        } as any);
        console.log(`[Leads Webhook] Search ${searchIdNum} marked as error: ${error}`);
      } else if (results && Array.isArray(results)) {
        const mappedResults = mapN8nResults(results);
        await storage.updateSearchHistory(searchIdNum, {
          status: "completed",
          results: mappedResults,
          totalFound: mappedResults.length,
        } as any);
        console.log(`[Leads Webhook] Search ${searchIdNum} completed with ${mappedResults.length} results`);
      } else {
        console.log(`[Leads Webhook] Search ${searchIdNum} received empty or invalid results`);
      }
      
      res.json({ success: true, search_id: searchIdNum });
    } catch (error: any) {
      console.error("[Leads Webhook] Error processing callback:", error.message);
      res.status(500).json({ message: error.message || "Failed to process webhook callback" });
    }
  });

  // ===========================================
  // BUSINESS INTELLIGENCE ROUTES (n8n integration)
  // ===========================================

  // Callback endpoint for n8n to send BI results (public - no auth)
  app.post('/api/intel/callback', async (req, res) => {
    try {
      console.log('[BI Callback] Received:', JSON.stringify(req.body).slice(0, 500));
      
      const { storeIntelResults } = await import("./services/businessIntelligence");
      await storeIntelResults(req.body);
      
      res.json({ received: true });
    } catch (error: any) {
      console.error('[BI Callback] Error:', error.message);
      res.status(500).json({ error: error.message });
    }
  });

  // Trigger business intelligence analysis (requires auth)
  app.post('/api/intel/analyze', isAuthenticated, async (req: any, res) => {
    try {
      const { requestBusinessIntelligence } = await import("./services/businessIntelligence");
      
      const {
        clientBusinessId,
        businessType,
        businessName,
        geo,
        placeId,
        competitors,
        actions
      } = req.body;

      if (!clientBusinessId || !businessType || !businessName || !geo || !actions) {
        return res.status(400).json({ message: "Missing required fields" });
      }

      const result = await requestBusinessIntelligence({
        clientBusinessId,
        businessType,
        businessName,
        geo,
        placeId,
        competitors: competitors || [],
        actions
      });

      res.json(result);
    } catch (error: any) {
      console.error('[BI Analyze] Error:', error.message);
      res.status(500).json({ error: error.message });
    }
  });

  // Get stored BI results for a client business
  app.get('/api/intel/results/:clientBusinessId', isAuthenticated, async (req: any, res) => {
    try {
      const { clientBusinessId } = req.params;
      const { type } = req.query;

      const { getIntelResults } = await import("./services/businessIntelligence");
      const results = await getIntelResults(Number(clientBusinessId), type as string);

      res.json(results);
    } catch (error: any) {
      console.error('[BI Results] Error:', error.message);
      res.status(500).json({ error: error.message });
    }
  });

  return httpServer;
}

// AI Coach helper function
async function getAICoachResponse(
  section: string, 
  action: string, 
  currentAnswers: any, 
  message?: string
): Promise<any> {
  const systemPrompts: Record<string, string> = {
    'core-value': `You are an AI business coach helping someone discover their core business value. 
Be encouraging but push them to go deeper. Ask clarifying questions. 
Reference their previous answers when giving suggestions.`,
    'swot': `You are an AI business coach helping with SWOT analysis.
Help identify patterns across strengths, weaknesses, opportunities, and threats.
Suggest items they may have missed based on their industry.`,
    'root-cause': `You are an AI coach guiding someone through root cause analysis using the 5 Whys technique.
Help them dig deeper to find the true root cause, not just symptoms.
Ask probing questions that challenge surface-level answers.`,
    'time-audit': `You are an AI coach helping with time management.
Help identify low-value tasks that can be delegated or eliminated.
Calculate the true cost of time spent on various activities.`,
    'action-plan': `You are an AI coach helping create a focused 90-day action plan.
Help prioritize tasks and set realistic milestones.
Ensure the plan aligns with their core value and addresses root causes.`
  };

  const prompt = systemPrompts[section] || systemPrompts['core-value'];
  
  try {
    const completion = await openaiClient.chat.completions.create({
      model: "gpt-4o",
      messages: [
        { role: "system", content: prompt },
        { 
          role: "user", 
          content: `Action: ${action}\nCurrent Answers: ${JSON.stringify(currentAnswers)}\n${message ? `User Message: ${message}` : ''}`
        }
      ],
      max_tokens: 500
    });

    return {
      response: completion.choices[0]?.message?.content || "I'm here to help. What would you like to explore?",
      suggestions: []
    };
  } catch (error) {
    console.error("AI Coach error:", error);
    return {
      response: "I'm having trouble connecting right now. Please try again.",
      suggestions: []
    };
  }
}

// --- Background Processors ---

// Helper to get video duration using ffprobe
async function getVideoDuration(filePath: string): Promise<number | null> {
  try {
    const { stdout } = await execAsync(
      `ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 "${filePath}"`
    );
    const durationSec = parseFloat(stdout.trim());
    return isNaN(durationSec) ? null : Math.floor(durationSec * 1000); // Convert to ms
  } catch (err) {
    console.error("ffprobe duration error:", err);
    return null;
  }
}

async function processVideo(videoId: number, publicUrl: string) {
    try {
        // Get the video record to access the file path
        const videoRecord = await storage.getVideo(videoId);
        if (!videoRecord) throw new Error("Video not found");
        
        // Capture duration using ffprobe
        const durationMs = await getVideoDuration(videoRecord.storagePath);
        if (durationMs) {
          await storage.updateVideo(videoId, { durationMs });
          console.log(`[ffprobe] Video duration: ${durationMs}ms`);
        }
        
        await storage.updateVideo(videoId, { status: "transcribing" });
        console.log(`Sending video to transcription API: ${publicUrl}`);

        const params = new URLSearchParams();
        params.append('video_url', publicUrl);
        params.append('language_code', 'en');

        const response = await axios.post('http://72.60.225.136:8001/transcribe', params, {
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            timeout: 300000 
        });

        const { text, srt } = response.data || {};
        const rawTranscript = srt || text;

        if (!rawTranscript) {
            throw new Error("No transcript returned from API");
        }

        // Strip milliseconds from SRT timecodes (00:01:23,456 --> 00:01:23)
        const transcript = stripMillisecondsFromSrt(rawTranscript);

        await storage.updateVideo(videoId, {
            status: "ready_to_edit",
            transcript: transcript,
        });

        await generateMetadata(videoId, transcript);

    } catch (error) {
        console.error("Processing error:", error);
        await storage.updateVideo(videoId, { status: "failed" });
    }
}

async function generateMetadata(videoId: number, transcript: string) {
    try {
        // Get the video record to access originalFilename for context
        const videoRecord = await storage.getVideo(videoId);
        const originalFilename = videoRecord?.originalFilename || "Untitled Video";

        // Clean up filename for display (remove extension, replace underscores/dashes)
        const cleanFilename = originalFilename
            .replace(/\.[^/.]+$/, '') // Remove extension
            .replace(/[-_]/g, ' ')    // Replace dashes/underscores with spaces
            .trim();

        // Use OpenRouter with open source model for metadata generation
        // Default to DeepSeek V3 - better at following structured instructions ($0.14/1M tokens)
        const metadataModel = process.env.OPENROUTER_METADATA_MODEL || "deepseek/deepseek-chat";
        console.log(`[Metadata Gen] Using model: ${metadataModel} for video ${videoId}, filename: ${originalFilename}`);

        // Smart transcript sampling: use beginning + end for better context
        const transcriptLength = transcript.length;
        let transcriptSample: string;
        if (transcriptLength <= 5000) {
            transcriptSample = transcript;
        } else {
            const firstPart = transcript.substring(0, 2500);
            const lastPart = transcript.substring(transcriptLength - 2500);
            transcriptSample = `${firstPart}\n\n[... middle of transcript omitted for brevity ...]\n\n${lastPart}`;
        }

        const completion = await openrouter.chat.completions.create({
            model: metadataModel,
            messages: [
                { role: "system", content: `You are an elite YouTube viral growth strategist. You understand that THUMBNAIL TEXT and TITLE work together as a system:
- THUMBNAIL TEXT: Stops the scroll (3-5 words, ALL CAPS, creates tension)
- TITLE: Expands on the thumbnail hook with curiosity (30-50 chars, MUST include {subject})

THE FORMULA - Thumbnail text + Title pairs that work (replace {subject} with actual topic):
- "{SUBJECT} OR DIE" → "What Nobody Tells You About {subject}..."
- "I WAS WRONG" → "Why Everything I Said About {subject} Was Wrong"
- "STOP THIS NOW" → "The {subject} Mistake That's Costing You Thousands"
- "THE REAL TRUTH" → "The Truth About {subject} (Nobody Talks About This)"
- "DON'T DO THIS" → "Why {subject} is Killing Your Business"
- "GAME CHANGER" → "The One {subject} Thing That Changed Everything"
- "THE {SUBJECT} LIE" → "Why {subject} is a Lie (Do This Instead)"
- "NOBODY TALKS ABOUT THIS" → "The {subject} Secret Experts Won't Share"

THUMBNAIL TEXT patterns (replace {SUBJECT} with topic in ALL CAPS):
- Stakes: "{SUBJECT} OR DIE", "STOP {SUBJECT} NOW", "{SUBJECT} IS KILLING YOU"
- Truth reveal: "THE REAL TRUTH", "THE {SUBJECT} LIE", "NOBODY TALKS ABOUT THIS"
- Personal: "I WAS WRONG", "I QUIT {SUBJECT}", "MY BIGGEST MISTAKE"
- Warning: "DON'T DO THIS", "AVOID {SUBJECT}", "WARNING"
- Transformation: "GAME CHANGER", "EVERYTHING CHANGED", "THE {SUBJECT} SECRET"

TITLE patterns (MUST include the actual subject word, 30-50 characters):
- "What Nobody Tells You About {subject}..."
- "The Truth About {subject} That Experts Hide"
- "Why {subject} is a Lie (Do This Instead)"
- "{subject} or Die: The Mistake Everyone Makes"
- "Stop {subject} Before It's Too Late"
- "I Tried {subject} for 30 Days - Here's What Happened"
- "The {subject} Mistake 90% of People Make"
- "Why I Stopped {subject} (And What I Do Now)"

Return ONLY valid JSON, no extra text.` },
                { role: "user", content: `Original Filename: ${originalFilename}

Transcript (beginning and end sections, ~5000 chars total):
${transcriptSample}

STEP 1: Identify the core SUBJECT of this video (1-3 words, e.g., "delegation", "hiring", "time management")

STEP 2: Generate 3 PAIRED options where thumbnail text and title work TOGETHER

Generate JSON with:

1. "subject" - The core topic in 1-3 words

2. "options" - Array of 3 paired concepts, each with:
   - "thumbnail_text": 3-5 word ALL CAPS hook using patterns like:
     * Stakes: "{SUBJECT} OR DIE", "STOP {SUBJECT} NOW"
     * Truth: "THE REAL TRUTH", "THE {SUBJECT} LIE", "NOBODY TALKS ABOUT THIS"
     * Personal: "I WAS WRONG", "MY BIGGEST MISTAKE"
     * Warning: "DON'T DO THIS", "AVOID {SUBJECT}"

   - "title": 30-50 char title that MUST include {subject}, using patterns like:
     * "What Nobody Tells You About {subject}..."
     * "The Truth About {subject} That Experts Hide"
     * "Why {subject} is a Lie (Do This Instead)"
     * "{subject} or Die: The Mistake Everyone Makes"
     * "The {subject} Mistake 90% of People Make"

   - "scene": Brief scene description for the thumbnail image (the person's expression, pose, props)
     * Examples: "shocked expression looking at phone", "frustrated face pointing at whiteboard", "confident smile with arms crossed"
     * Keep it short - just describe the human element and emotion
     * NO need to mention lighting/style - that's handled by the template

   Each option should use a DIFFERENT psychological angle:
   - Option 1: Stakes/urgency angle
   - Option 2: Truth/revelation angle
   - Option 3: Contrarian/personal mistake angle

3. "description" - 500-800 chars of CONTENT ONLY. Hook viewers in first 2 sentences with a bold claim or question. Include key takeaways. End with 5 relevant hashtags. Do NOT include contact info - that will be added separately.

4. "tags" - Array of 10-15 SEO keywords

CONTEXT: Filename "${cleanFilename}" hints at the topic.

Return ONLY the JSON object.` }
            ],
            max_tokens: 3000
        });

        const rawContent = completion.choices[0].message.content;
        if (rawContent) {
            // Extract JSON from response (some models include reasoning text)
            const jsonMatch = rawContent.match(/\{[\s\S]*\}/);
            const content = jsonMatch ? jsonMatch[0] : rawContent;
            const metadata = JSON.parse(content);

            // Hyper-realistic thumbnail template - scene gets injected into [subject]
            const THUMBNAIL_TEMPLATE = `Hyper-realistic, close-up, dramatic lighting, 8k, vibrant colors, expressive facial expression, [subject], business casual clothing (no ties or formal suits), 16:9 aspect ratio, high contrast, thumbnail style.

SCENE OPTIONS: shocked expression looking at camera, frustrated face pointing at whiteboard, confident smile with arms crossed, concerned look holding document, excited expression with hands up, thoughtful pose looking away.

SPEAKER IMAGE: If a speaker image is uploaded, remove the background and incorporate the speaker as a photorealistic avatar into the scene. Position the speaker on the right side of the frame with dramatic lighting matching the overall thumbnail style.`;

            // Handle new paired options format or legacy format
            let titleOptions: string[];
            let thumbnailOptions: Array<{text: string, prompt: string, title?: string}>;

            if (metadata.options && Array.isArray(metadata.options)) {
                // New paired format: each option has thumbnail_text, title, and scene
                titleOptions = metadata.options.map((opt: any) => opt.title);
                thumbnailOptions = metadata.options.map((opt: any) => {
                    // Combine scene description with the hyper-realistic template
                    const scene = opt.scene || opt.prompt || "confident person";
                    const fullPrompt = THUMBNAIL_TEMPLATE.replace("[subject]", scene);
                    return {
                        text: opt.thumbnail_text,
                        prompt: fullPrompt,
                        title: opt.title // Include matching title for UI
                    };
                });
            } else {
                // Legacy format fallback
                titleOptions = metadata.title_options ||
                    (metadata.suggested_title ? [metadata.suggested_title] : [cleanFilename]);
                thumbnailOptions = metadata.thumbnail_options ||
                    (metadata.thumbnail_prompt ? [{
                        text: metadata.thumbnail_text || "",
                        prompt: THUMBNAIL_TEMPLATE.replace("[subject]", metadata.thumbnail_prompt)
                    }] : []);
            }

            // Use first option as default
            const defaultTitle = titleOptions[0] || cleanFilename;
            const defaultThumbnail = thumbnailOptions[0];
            const fullThumbnailPrompt = defaultThumbnail
                ? `${defaultThumbnail.prompt}. TEXT OVERLAY: "${defaultThumbnail.text}"`
                : metadata.thumbnail_prompt || "";

            // Log the subject for debugging
            console.log(`[Metadata Gen] Subject identified: "${metadata.subject}"`);

            // Fetch company info for the user to append to description
            let contactSection = "";
            try {
                const video = await storage.getVideo(videoId);
                if (video?.userId) {
                    // Find company where user is owner or member
                    const companyResult = await db.select().from(companies)
                        .where(eq(companies.ownerId, video.userId))
                        .limit(1);

                    const company = companyResult[0];
                    if (company) {
                        const contactParts: string[] = [];
                        if (company.name) contactParts.push(`\n\n📍 ${company.name}`);
                        if (company.website) contactParts.push(`🌐 ${company.website}`);
                        if (company.email) contactParts.push(`📧 ${company.email}`);
                        if (company.phone) contactParts.push(`📞 ${company.phone}`);
                        if (company.address && company.city && company.state) {
                            contactParts.push(`📍 ${company.address}, ${company.city}, ${company.state}`);
                        }
                        if (contactParts.length > 0) {
                            contactSection = contactParts.join("\n");
                        }
                    }

                    // Also try to get social accounts
                    const socialAccounts = await db.select().from(userSocialAccounts)
                        .where(eq(userSocialAccounts.userId, video.userId));

                    if (socialAccounts.length > 0) {
                        const socialLinks = socialAccounts
                            .filter(s => s.accountName)
                            .map(s => `${s.platform}: @${s.accountName}`)
                            .join(" | ");
                        if (socialLinks) {
                            contactSection += `\n\n🔗 Follow us: ${socialLinks}`;
                        }
                    }
                }
            } catch (companyErr) {
                console.log(`[Metadata Gen] Could not fetch company info: ${companyErr}`);
            }

            // Build full description with contact info and disclaimer
            const disclaimer = "\n\n⚠️ Disclaimer: The information in this video is for educational purposes only and does not constitute professional advice. Results may vary.";
            const fullDescription = metadata.description + contactSection + disclaimer;

            await storage.updateVideo(videoId, {
                title: defaultTitle,
                description: fullDescription,
                tags: Array.isArray(metadata.tags) ? metadata.tags.join(', ') : metadata.tags,
                thumbnailPrompt: fullThumbnailPrompt,
                titleOptions: titleOptions,
                thumbnailOptions: thumbnailOptions,
                status: "ready_to_edit"
            });
            console.log(`[Metadata Gen] Successfully generated metadata for video ${videoId}`);
            console.log(`[Metadata Gen] Title options:`, titleOptions);
            console.log(`[Metadata Gen] Thumbnail options:`, thumbnailOptions.map((t: any) => t.text));
        }
    } catch (error) {
        console.error("Metadata generation error:", error);
        await storage.updateVideo(videoId, { status: "ready_to_edit" }); // Fallback
    }
}

import FormData from "form-data";

// Helper to convert milliseconds to ffmpeg time format (HH:MM:SS.mmm)
function msToFfmpegTime(ms: number): string {
  const hours = Math.floor(ms / 3600000);
  const minutes = Math.floor((ms % 3600000) / 60000);
  const seconds = Math.floor((ms % 60000) / 1000);
  const milliseconds = ms % 1000;
  return `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}.${milliseconds.toString().padStart(3, '0')}`;
}

// Helper to adjust SRT captions based on trim offset
function adjustCaptions(srt: string, trimStartMs: number): string {
  // Parse SRT format and adjust timestamps
  const lines = srt.split('\n');
  const adjustedLines: string[] = [];
  
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // Check if this is a timestamp line (format: 00:00:00,000 --> 00:00:00,000)
    const timestampMatch = line.match(/(\d{2}):(\d{2}):(\d{2}),(\d{3}) --> (\d{2}):(\d{2}):(\d{2}),(\d{3})/);
    
    if (timestampMatch) {
      // Parse start and end times
      const startMs = parseInt(timestampMatch[1]) * 3600000 + parseInt(timestampMatch[2]) * 60000 + 
                      parseInt(timestampMatch[3]) * 1000 + parseInt(timestampMatch[4]);
      const endMs = parseInt(timestampMatch[5]) * 3600000 + parseInt(timestampMatch[6]) * 60000 + 
                    parseInt(timestampMatch[7]) * 1000 + parseInt(timestampMatch[8]);
      
      // Adjust by offset - skip captions before trim start
      const newStartMs = startMs - trimStartMs;
      const newEndMs = endMs - trimStartMs;
      
      if (newEndMs <= 0) {
        // Skip captions that end before the trim start
        // Also skip the subtitle number and text lines
        i += 2; // Skip text line and blank line
        continue;
      }
      
      // Format new timestamps
      const formatTime = (ms: number) => {
        const h = Math.floor(Math.max(0, ms) / 3600000);
        const m = Math.floor((Math.max(0, ms) % 3600000) / 60000);
        const s = Math.floor((Math.max(0, ms) % 60000) / 1000);
        const msec = Math.max(0, ms) % 1000;
        return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')},${msec.toString().padStart(3, '0')}`;
      };
      
      adjustedLines.push(`${formatTime(Math.max(0, newStartMs))} --> ${formatTime(newEndMs)}`);
    } else {
      adjustedLines.push(line);
    }
  }
  
  return adjustedLines.join('\n');
}

// Extract a portion of transcript and rebase timestamps to start at 0
function extractAndRebaseTranscript(srt: string, clipStartMs: number, clipEndMs: number): string {
  const lines = srt.split('\n');
  const resultEntries: string[] = [];
  let entryNumber = 1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();

    // Look for timestamp lines
    const timestampMatch = line.match(/(\d{2}):(\d{2}):(\d{2}),(\d{3})\s*-->\s*(\d{2}):(\d{2}):(\d{2}),(\d{3})/);
    if (timestampMatch) {
      const startMs = parseInt(timestampMatch[1]) * 3600000 + parseInt(timestampMatch[2]) * 60000 +
                      parseInt(timestampMatch[3]) * 1000 + parseInt(timestampMatch[4]);
      const endMs = parseInt(timestampMatch[5]) * 3600000 + parseInt(timestampMatch[6]) * 60000 +
                    parseInt(timestampMatch[7]) * 1000 + parseInt(timestampMatch[8]);

      // Skip entries completely outside the clip range
      if (endMs < clipStartMs || startMs > clipEndMs) {
        i += 1; // Skip text line
        continue;
      }

      // Clamp and rebase timestamps
      const newStartMs = Math.max(0, startMs - clipStartMs);
      const newEndMs = Math.min(clipEndMs - clipStartMs, endMs - clipStartMs);

      const formatTime = (ms: number) => {
        const h = Math.floor(ms / 3600000);
        const m = Math.floor((ms % 3600000) / 60000);
        const s = Math.floor((ms % 60000) / 1000);
        const msec = ms % 1000;
        return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')},${msec.toString().padStart(3, '0')}`;
      };

      // Get the text line(s) for this entry
      const textLines: string[] = [];
      i++;
      while (i < lines.length && lines[i].trim() !== '' && !lines[i].match(/^\d+$/)) {
        textLines.push(lines[i]);
        i++;
      }
      i--; // Back up one since the for loop will increment

      if (textLines.length > 0) {
        resultEntries.push(`${entryNumber}`);
        resultEntries.push(`${formatTime(newStartMs)} --> ${formatTime(newEndMs)}`);
        resultEntries.push(...textLines);
        resultEntries.push('');
        entryNumber++;
      }
    }
  }

  return resultEntries.join('\n');
}

// Helper to trim video using ffmpeg
async function trimVideo(inputPath: string, outputPath: string, startMs: number, endMs?: number): Promise<void> {
  const startTime = msToFfmpegTime(startMs);
  let cmd = `ffmpeg -y -ss ${startTime} -i "${inputPath}"`;

  if (endMs !== undefined && endMs !== null) {
    const durationMs = endMs - startMs;
    const duration = msToFfmpegTime(durationMs);
    cmd += ` -t ${duration}`;
  }

  cmd += ` -c copy "${outputPath}"`;

  console.log(`[ffmpeg] Trimming video: ${cmd}`);
  await execAsync(cmd);
}

// Helper to trigger retranscription after cut operations (runs in background)
async function triggerRetranscription(videoId: number, storagePath: string): Promise<void> {
  const publicBaseUrl = process.env.PUBLIC_BASE_URL || 'https://test.askstephen.ai';
  const filename = path.basename(storagePath);
  const publicUrl = `${publicBaseUrl}/uploads/${filename}`;

  console.log(`[AutoRetranscribe] Video ${videoId}: starting automatic retranscription`);
  console.log(`[AutoRetranscribe] Video ${videoId}: public URL = ${publicUrl}`);

  // Mark as transcribing
  await storage.updateVideo(videoId, { status: "transcribing" });

  try {
    const params = new URLSearchParams();
    params.append('video_url', publicUrl);
    params.append('language_code', 'en');

    const response = await axios.post('http://72.60.225.136:8001/transcribe', params, {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      timeout: 300000 // 5 minutes
    });

    const { text, srt } = response.data || {};
    const rawTranscript = srt || text;

    if (!rawTranscript) {
      throw new Error("No transcript returned from API");
    }

    // Strip milliseconds from SRT timecodes (00:01:23,456 --> 00:01:23)
    const transcript = stripMillisecondsFromSrt(rawTranscript);

    await storage.updateVideo(videoId, {
      status: "ready_to_edit",
      transcript: transcript,
    });

    console.log(`[AutoRetranscribe] Video ${videoId}: transcription complete, ${transcript.length} chars`);

    // Regenerate metadata with new transcript
    generateMetadata(videoId, transcript).catch(err => {
      console.error(`[AutoRetranscribe] Video ${videoId}: metadata generation failed:`, err.message);
    });

    // Auto-run confidentiality check after retranscription
    runAutoConfidentialityCheck(videoId, transcript).catch(err => {
      console.error(`[AutoRetranscribe] Video ${videoId}: confidentiality check failed:`, err.message);
    });

  } catch (err: any) {
    console.error(`[AutoRetranscribe] Video ${videoId}: failed:`, err.message);
    await storage.updateVideo(videoId, {
      status: "ready_to_edit", // Don't mark as failed, just keep old transcript
      errorMessage: `Auto-retranscription failed: ${err.message}`,
    });
  }
}

// Helper to run confidentiality check automatically after retranscription
async function runAutoConfidentialityCheck(videoId: number, transcript: string): Promise<void> {
  console.log(`[AutoConfidentialityCheck] Video ${videoId}: starting automatic check`);

  // Get the video to find the owner's userId
  const video = await storage.getVideo(videoId);
  if (!video) {
    console.error(`[AutoConfidentialityCheck] Video ${videoId}: not found`);
    return;
  }

  const confidentialityModel = process.env.OPENROUTER_CONFIDENTIALITY_MODEL || "meta-llama/llama-3.3-70b-instruct";

  // Create the check record (use video owner as triggeredBy)
  const check = await storage.createConfidentialityCheck({
    videoId,
    status: "running",
    triggeredBy: video.userId,
    modelUsed: confidentialityModel
  });

  // Update video status
  await storage.updateVideo(videoId, {
    confidentialityStatus: "checking",
    lastConfidentialityCheckId: check.id
  });

  // AI analysis prompt
  const prompt = `You are a compliance auditor reviewing video transcripts before public publishing. Analyze this transcript and identify any content that may be confidential, proprietary, or sensitive.

Flag content that contains:
1. **Proprietary Information**: Trade secrets, proprietary processes, internal strategies, competitive advantages
2. **Financial Information**: Revenue numbers, profit margins, budget details, salary information, stock/investment details
3. **Personal/Health Information (PII/PHI)**: Names of private individuals (not public figures), addresses, phone numbers, medical conditions, personal situations
4. **Company Secrets**: Internal company names (especially clients/partners), undisclosed business relationships, internal project codenames, confidential agreements

SEVERITY GUIDELINES (be precise):
- **high**: Specific names, numbers, or identifiable details are mentioned
- **medium**: Topic is discussed but details are vague
- **low**: General discussion that could apply to any company

For each flagged segment, provide:
- startTime: Start time in HH:MM:SS format
- endTime: End time in HH:MM:SS format
- category: One of "proprietary", "financial", "personal_health", "company_secret", "other"
- severity: "low", "medium", or "high"
- reason: Brief explanation
- confidence: 0.0-1.0 confidence score

If the transcript appears safe for public publishing, return an empty segments array.

TRANSCRIPT:
${transcript.substring(0, 20000)}

Respond with JSON only:
{
  "status": "clear" or "flagged",
  "summary": "Brief overall assessment",
  "segments": [
    {
      "startTime": "HH:MM:SS",
      "endTime": "HH:MM:SS",
      "category": "category_name",
      "severity": "low|medium|high",
      "reason": "explanation",
      "confidence": 0.0-1.0
    }
  ]
}`;

  try {
    const response = await openrouter.chat.completions.create({
      model: confidentialityModel,
      messages: [{ role: "user", content: prompt }],
      max_tokens: 3000,
    });

    const rawContent = response.choices[0]?.message?.content || "{}";
    const jsonMatch = rawContent.match(/\{[\s\S]*\}/);
    const content = jsonMatch ? jsonMatch[0] : "{}";
    const parsed = JSON.parse(content);

    // Count severities and add IDs to segments
    const rawSegments = parsed.segments || [];
    const segments = rawSegments.map((s: any, idx: number) => ({
      ...s,
      id: `seg_${check.id}_${idx}`,
      resolutionStatus: "pending"
    }));

    const highCount = segments.filter((s: any) => s.severity === 'high').length;
    const mediumCount = segments.filter((s: any) => s.severity === 'medium').length;
    const lowCount = segments.filter((s: any) => s.severity === 'low').length;

    // Update the check record
    await storage.updateConfidentialityCheck(check.id, {
      status: "completed",
      overallStatus: segments.length > 0 ? "flagged" : "clear",
      segments,
      summary: parsed.summary || null,
      highCount,
      mediumCount,
      lowCount,
    });

    // Update video status
    await storage.updateVideo(videoId, {
      confidentialityStatus: segments.length > 0 ? "flagged" : "clear"
    });

    console.log(`[AutoConfidentialityCheck] Video ${videoId}: completed, ${segments.length} segments flagged (${highCount} high, ${mediumCount} medium, ${lowCount} low)`);

  } catch (err: any) {
    console.error(`[AutoConfidentialityCheck] Video ${videoId}: failed:`, err.message);
    await storage.updateConfidentialityCheck(check.id, {
      status: "error",
      errorMessage: err.message || "Auto confidentiality check failed"
    });
    await storage.updateVideo(videoId, { confidentialityStatus: "error" });
  }
}

// Strip milliseconds from SRT timecodes (00:01:23,456 --> 00:01:23)
function stripMillisecondsFromSrt(srt: string): string {
  // Match SRT timecode format: 00:01:23,456 or 00:01:23.456
  // Replace with just 00:01:23
  return srt.replace(/(\d{2}:\d{2}:\d{2})[,.](\d{3})/g, '$1');
}

// Parse time string (HH:MM:SS or MM:SS) to milliseconds
function parseTimeToMs(timeStr: string): number | null {
  if (!timeStr) return null;
  // Handle malformed timestamps like "00::23"
  const cleaned = timeStr.replace(/::/g, ':00:');
  const parts = cleaned.split(':').map(p => parseFloat(p) || 0);
  if (parts.length === 3) {
    return Math.round((parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000);
  } else if (parts.length === 2) {
    return Math.round((parts[0] * 60 + parts[1]) * 1000);
  }
  return null;
}

// Process video: trim start/end AND cut out middle segments
async function processVideoWithCuts(
  inputPath: string,
  outputPath: string,
  trimStartMs: number,
  trimEndMs: number | null | undefined,
  cutSegments: Array<{ startTime: string; endTime: string }> // Segments to remove
): Promise<void> {
  // If no cuts, just do simple trim
  if (!cutSegments || cutSegments.length === 0) {
    return trimVideo(inputPath, outputPath, trimStartMs, trimEndMs ?? undefined);
  }

  console.log(`[ffmpeg] Processing video with ${cutSegments.length} cuts to remove`);

  // Parse and sort cut segments by start time
  const parsedCuts = cutSegments
    .map(seg => ({
      startMs: parseTimeToMs(seg.startTime),
      endMs: parseTimeToMs(seg.endTime)
    }))
    .filter(seg => seg.startMs !== null && seg.endMs !== null)
    .sort((a, b) => a.startMs! - b.startMs!) as Array<{ startMs: number; endMs: number }>;

  if (parsedCuts.length === 0) {
    return trimVideo(inputPath, outputPath, trimStartMs, trimEndMs ?? undefined);
  }

  // Build ffmpeg select filter to KEEP everything EXCEPT the cut segments
  // Format: select='not(between(t,start1,end1)+between(t,start2,end2)+...)'
  const betweenFilters = parsedCuts.map(cut => {
    const startSec = cut.startMs / 1000;
    const endSec = cut.endMs / 1000;
    return `between(t,${startSec},${endSec})`;
  }).join('+');

  const selectFilter = `not(${betweenFilters})`;

  // Start time for input seeking
  const startTime = msToFfmpegTime(trimStartMs);

  let cmd = `ffmpeg -y -ss ${startTime} -i "${inputPath}"`;

  // Add duration limit if end time specified
  if (trimEndMs !== null && trimEndMs !== undefined) {
    const durationMs = trimEndMs - trimStartMs;
    const duration = msToFfmpegTime(durationMs);
    cmd += ` -t ${duration}`;
  }

  // Use complex filter to select/deselect segments
  // select for video, aselect for audio, setpts/asetpts to fix timestamps
  cmd += ` -vf "select='${selectFilter}',setpts=N/FRAME_RATE/TB"`;
  cmd += ` -af "aselect='${selectFilter}',asetpts=N/SR/TB"`;

  // Re-encode since we're using filters
  cmd += ` -c:v libx264 -preset fast -crf 23 -c:a aac -b:a 192k`;
  cmd += ` "${outputPath}"`;

  console.log(`[ffmpeg] Command: ${cmd}`);
  await execAsync(cmd, { maxBuffer: 50 * 1024 * 1024 });
}

// Helper to enhance video quality using ffmpeg
async function enhanceVideo(
  inputPath: string,
  outputPath: string,
  preset: keyof typeof VIDEO_ENHANCEMENT_PRESETS = 'standard'
): Promise<void> {
  const config = VIDEO_ENHANCEMENT_PRESETS[preset];

  // Build ffmpeg command with video filters
  let cmd = `ffmpeg -y -i "${inputPath}" -vf "${config.filters}"`;

  // Add audio filters if specified
  if (config.audioFilters) {
    cmd += ` -af "${config.audioFilters}"`;
  }

  // Use libx264 for re-encoding with good quality
  cmd += ` -c:v libx264 -preset medium -crf 18 -c:a aac -b:a 192k "${outputPath}"`;

  console.log(`[ffmpeg] Enhancing video with ${preset} preset: ${cmd}`);
  await execAsync(cmd, { maxBuffer: 50 * 1024 * 1024 }); // 50MB buffer for large outputs
}

// Get video quality metrics using ffprobe
async function getVideoQualityMetrics(filePath: string): Promise<{
  width: number;
  height: number;
  bitrate: number;
  fps: number;
  codec: string;
}> {
  try {
    const cmd = `ffprobe -v quiet -print_format json -show_streams -show_format "${filePath}"`;
    const { stdout } = await execAsync(cmd);
    const data = JSON.parse(stdout);
    const videoStream = data.streams?.find((s: any) => s.codec_type === 'video');
    const format = data.format;

    return {
      width: videoStream?.width || 0,
      height: videoStream?.height || 0,
      bitrate: parseInt(format?.bit_rate || '0') / 1000, // kbps
      fps: eval(videoStream?.r_frame_rate || '0'), // Convert "30/1" to 30
      codec: videoStream?.codec_name || 'unknown'
    };
  } catch (error) {
    console.error('Error getting video metrics:', error);
    return { width: 0, height: 0, bitrate: 0, fps: 0, codec: 'unknown' };
  }
}

async function publishToYouTube(videoId: number, video: any, channelId?: string) {
    try {
        console.log(`[YouTube Publish] Starting for video ${videoId}${channelId ? ` on channel ${channelId}` : ''}`);
        console.log(`[YouTube Publish] Video data:`, {
          storagePath: video.storagePath,
          title: video.title?.substring(0, 50),
          thumbnailUrl: video.thumbnailUrl,
          hasTranscript: !!video.transcript,
          trimStartMs: video.trimStartMs,
          trimEndMs: video.trimEndMs
        });

        // Determine the video file to upload (original or processed)
        let videoFileToUpload = video.storagePath;
        let processedFilePath: string | null = null;

        // Get confidentiality segments marked for cutting
        let cutSegments: Array<{ startTime: string; endTime: string }> = [];
        try {
          const confCheck = await storage.getLatestConfidentialityCheck(videoId);
          if (confCheck?.segments && Array.isArray(confCheck.segments)) {
            cutSegments = (confCheck.segments as any[])
              .filter(seg => seg.resolutionStatus === "resolved")
              .map(seg => ({ startTime: seg.startTime, endTime: seg.endTime }));
            console.log(`[YouTube Publish] Found ${cutSegments.length} confidentiality segments to cut`);
          }
        } catch (confErr) {
          console.warn("[YouTube Publish] Could not fetch confidentiality segments:", confErr);
        }

        // Process video if trim times are set OR if there are cuts to make
        const needsTrimming = video.trimStartMs !== null && video.trimStartMs !== undefined && video.trimStartMs > 0;
        const needsCuts = cutSegments.length > 0;

        if (needsTrimming || needsCuts) {
          // Get extension from storage path, or from original filename, or default to .mp4
          let ext = path.extname(video.storagePath);
          if (!ext && video.originalFilename) {
            ext = path.extname(video.originalFilename);
          }
          if (!ext) {
            ext = '.mp4'; // Default to mp4
          }
          processedFilePath = path.join('uploads', `processed_${videoId}_${Date.now()}${ext}`);

          try {
            await processVideoWithCuts(
              video.storagePath,
              processedFilePath,
              video.trimStartMs || 0,
              video.trimEndMs,
              cutSegments
            );
            videoFileToUpload = processedFilePath;
            console.log(`[YouTube Publish] Using processed video: ${processedFilePath}`);
          } catch (processErr) {
            console.error("[YouTube Publish] Video processing failed, using original:", processErr);
            // Fall back to original if processing fails
          }
        }

        // Build the public URL for the video file
        const baseUrl = process.env.PUBLIC_BASE_URL || 'https://test.askstephen.ai';
        const videoFileName = path.basename(videoFileToUpload);
        const videoUrl = `${baseUrl}/uploads/${videoFileName}`;
        console.log(`[YouTube Publish] Video URL: ${videoUrl}`);

        // Build thumbnail URL if available
        let thumbnailUrl: string | null = null;
        if (video.thumbnailUrl) {
            if (video.thumbnailUrl.startsWith('http')) {
                thumbnailUrl = video.thumbnailUrl;
            } else if (video.thumbnailUrl.includes('/uploads/')) {
                const thumbFileName = path.basename(video.thumbnailUrl);
                thumbnailUrl = `${baseUrl}/uploads/${thumbFileName}`;
            }
            console.log(`[YouTube Publish] Thumbnail URL: ${thumbnailUrl}`);
        }

        // Build captions array for n8n
        const captions: Array<{ language: string; content: string }> = [];
        if (video.transcript) {
            let captionContent = video.transcript;

            // Adjust caption timestamps if trimmed
            if (video.trimStartMs !== null && video.trimStartMs !== undefined && video.trimStartMs > 0) {
              captionContent = adjustCaptions(captionContent, video.trimStartMs);
              console.log(`[YouTube Publish] Adjusted captions by ${video.trimStartMs}ms offset`);
            }

            captions.push({
                language: 'en',
                content: captionContent
            });
        }

        // Prepare payload for n8n webhook
        const payload = {
            video_url: videoUrl,
            title: video.title,
            description: video.description || '',
            tags: video.tags ? video.tags.split(',').map((t: string) => t.trim()) : [],
            privacy_status: video.privacyStatus || 'public',
            thumbnail_url: thumbnailUrl,
            captions: captions,
            channel_id: channelId || 'UCa586yWZnTTfLXtZNTa5vBw' // Default channel
        };

        console.log(`[YouTube Publish] Calling n8n webhook with payload:`, {
            ...payload,
            captions: `${captions.length} caption tracks`
        });

        // Call n8n webhook
        const n8nWebhookUrl = process.env.N8N_PUBLISH_URL || 'https://automation.aiautomationauthority.com/webhook/youtube-publish';
        const response = await axios.post(n8nWebhookUrl, payload, {
            headers: {
                'Content-Type': 'application/json'
            },
            timeout: 600000 // 10 minutes
        });

        const result = response.data;
        console.log(`[YouTube Publish] n8n response:`, result);

        if (result.youtube_id || result.status === 'published') {
            await storage.updateVideo(videoId, {
                status: "published",
                youtubeId: result.youtube_id,
                youtubeUrl: result.youtube_url || `https://youtube.com/watch?v=${result.youtube_id}`
            });
            console.log(`[YouTube Publish] Success: ${result.youtube_url}`);

            // Clean up processed file if it was created
            if (processedFilePath && fs.existsSync(processedFilePath)) {
              try {
                fs.unlinkSync(processedFilePath);
                console.log(`[YouTube Publish] Cleaned up processed file: ${processedFilePath}`);
              } catch (cleanupErr) {
                console.warn("[YouTube Publish] Failed to cleanup processed file:", cleanupErr);
              }
            }
        } else {
            throw new Error(result.message || result.error || "Upload failed");
        }
    } catch (error: any) {
        console.error("[YouTube Publish] Error:", error.response?.data || error.message);
        throw error;
    }
}
