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
import { videos, users, companies, userSocialAccounts, type UserRole } from "@shared/schema";
import { eq } from "drizzle-orm";
import { exec } from "child_process";
import { promisify } from "util";

const execAsync = promisify(exec);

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
  
  // Create client business
  app.post('/api/leads/clients', isAuthenticated, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });
    try {
      const client = await storage.createClientBusiness({ ...req.body, userId });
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
  
  // Generate SWOT analysis for a client using DeepSeek R1
  app.post('/api/leads/clients/:id/swot', isAuthenticated, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Unauthorized" });
    try {
      const clientId = parseInt(req.params.id);
      const client = await storage.getClientBusiness(clientId);
      if (!client || client.userId !== userId) {
        return res.status(404).json({ message: "Client business not found" });
      }

      // Get existing leads data for context
      const searches = await storage.getLeadSearchesByClient(clientId);
      const leadsData = searches.flatMap(s => (s.results as any[]) || []).slice(0, 20);

      // Create pending analysis
      const analysis = await storage.createLeadsSwotAnalysis({
        clientBusinessId: clientId,
        userId,
        status: "generating",
        leadsAnalyzed: leadsData.length,
      });

      // Generate with DeepSeek R1 via OpenRouter for verified analysis
      try {
        console.log(`[SWOT] Generating verified analysis for ${client.name} using DeepSeek R1`);

        const result = await generateVerifiedSwotAnalysis(
          client.name,
          client.businessType || "local business",
          client.address,
          client.city || undefined,
          client.state || undefined,
          client.keyword,
          leadsData
        );

        const updated = await storage.updateLeadsSwotAnalysis(analysis.id, {
          strengths: result.strengths,
          weaknesses: result.weaknesses,
          opportunities: result.opportunities,
          threats: result.threats,
          summary: result.summary,
          sources: result.sources,
          verificationNotes: result.verificationNotes,
          status: "completed",
          modelUsed: SWOT_MODEL,
        });

        res.json(updated);
      } catch (aiError: any) {
        console.error(`[SWOT] DeepSeek R1 failed, falling back to GPT-4o-mini:`, aiError.message);

        // Fallback to GPT-4o-mini if DeepSeek fails
        try {
          const completion = await openaiClient.chat.completions.create({
            model: "gpt-4o-mini",
            messages: [
              {
                role: "system",
                content: "You are a business analyst. Generate a SWOT analysis with sources and confidence levels."
              },
              {
                role: "user",
                content: `Generate a SWOT analysis for ${client.name}, a ${client.keyword} business in ${client.city || client.address}. Return JSON with: strengths, weaknesses, opportunities, threats (each item has text, source, sourceUrl, confidence), summary, sources array [{url, title, description}], and verificationNotes.`
              }
            ],
            response_format: { type: "json_object" },
          });

          const result = JSON.parse(completion.choices[0].message.content || "{}");
          const updated = await storage.updateLeadsSwotAnalysis(analysis.id, {
            strengths: result.strengths || [],
            weaknesses: result.weaknesses || [],
            opportunities: result.opportunities || [],
            threats: result.threats || [],
            summary: result.summary || "",
            sources: result.sources || [],
            verificationNotes: result.verificationNotes || "Generated with fallback model due to DeepSeek R1 unavailability.",
            status: "completed",
            modelUsed: "gpt-4o-mini (fallback)",
          });

          res.json(updated);
        } catch (fallbackError: any) {
          await storage.updateLeadsSwotAnalysis(analysis.id, {
            status: "error",
            errorMessage: fallbackError.message,
          });
          throw fallbackError;
        }
      }
    } catch (error: any) {
      console.error("Error generating SWOT analysis:", error);
      res.status(500).json({ message: error.message || "Failed to generate SWOT analysis" });
    }
  });

  // Export SWOT analysis as PDF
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

      const analyses = await storage.getLeadsSwotAnalysesByClient(clientId);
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

  // Get lead searches for a client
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
      
      const searches = await storage.getLeadSearches(clientId);
      res.json(searches);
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
        await storage.updateLeadSearch(searchIdNum, {
          status: "error",
          errorMessage: error,
        } as any);
        console.log(`[Leads Webhook] Search ${searchIdNum} marked as error: ${error}`);
      } else if (results && Array.isArray(results)) {
        const mappedResults = mapN8nResults(results);
        await storage.updateLeadSearch(searchIdNum, {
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
        const transcript = srt || text;
        
        if (!transcript) {
            throw new Error("No transcript returned from API");
        }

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
