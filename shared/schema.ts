import { pgTable, text, serial, integer, boolean, timestamp, varchar, jsonb, doublePrecision, uniqueIndex } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";
import { users } from "./models/auth";
import { relations } from "drizzle-orm";

export * from "./models/auth";
export * from "./models/chat";
export * from "./models/workbook";
export * from "./models/cloud-connections";
export * from "./models/video-ingest";
export * from "./models/intel";

export const videos = pgTable("videos", {
  id: serial("id").primaryKey(),
  userId: varchar("user_id").references(() => users.id).notNull(),
  originalFilename: text("original_filename").notNull(),
  storagePath: text("storage_path").notNull(),
  status: text("status", { enum: ["uploading", "transcribing", "generating_metadata", "ready_to_edit", "publishing", "published", "failed"] }).default("uploading").notNull(),
  
  // AssemblyAI fields
  assemblyId: text("assembly_id"),
  transcript: text("transcript"), // SRT or raw text
  captions: jsonb("captions"), // Structured captions if needed, or just keep transcript

  // Metadata (AI generated / User edited)
  title: text("title"),
  description: text("description"),
  tags: text("tags"),
  thumbnailPrompt: text("thumbnail_prompt"),
  thumbnailUrl: text("thumbnail_url"),

  // Multiple options for user selection
  titleOptions: jsonb("title_options"), // Array of 5 title options
  thumbnailOptions: jsonb("thumbnail_options"), // Array of 3 {prompt, text} options
  speakerImageUrl: text("speaker_image_url"),
  language: text("language").default("en"),

  // Video trim/clip fields
  durationMs: integer("duration_ms"), // Total video duration in milliseconds
  suggestedStartMs: integer("suggested_start_ms"), // AI-suggested content start time
  trimStartMs: integer("trim_start_ms"), // User-confirmed start time for trimming
  trimEndMs: integer("trim_end_ms"), // User-confirmed end time for trimming
  
  // Clip fields (for viral clips extracted from parent videos)
  parentVideoId: integer("parent_video_id"), // Self-reference to parent video
  clipSuggestions: jsonb("clip_suggestions"), // AI-suggested clips [{title, description, startMs, endMs, ...}]
  startSec: integer("start_sec"), // Clip start time in seconds
  endSec: integer("end_sec"), // Clip end time in seconds
  hashtags: text("hashtags"), // Comma-separated hashtags for the clip
  sentiment: text("sentiment"), // AI-detected sentiment (positive, negative, neutral, etc.)
  categories: text("categories"), // Comma-separated categories
  
  // YouTube fields
  privacyStatus: text("privacy_status", { enum: ["public", "private", "unlisted"] }).default("private"),
  youtubeId: text("youtube_id"),
  youtubeUrl: text("youtube_url"),
  
  // Error tracking
  errorMessage: text("error_message"),

  // Confidentiality check fields
  confidentialityStatus: text("confidentiality_status", { 
    enum: ["pending", "checking", "clear", "flagged", "error"] 
  }).default("pending"),
  lastConfidentialityCheckId: integer("last_confidentiality_check_id"),

  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertVideoSchema = createInsertSchema(videos).omit({ 
  id: true, 
  createdAt: true, 
  updatedAt: true 
});

export const videosRelations = relations(videos, ({ one }) => ({
  user: one(users, {
    fields: [videos.userId],
    references: [users.id],
  }),
}));

export type Video = typeof videos.$inferSelect;
export type InsertVideo = z.infer<typeof insertVideoSchema>;

// ============================================
// VIDEO CAPTIONS (multi-language support)
// ============================================

export const videoCaptions = pgTable("video_captions", {
  id: serial("id").primaryKey(),
  videoId: integer("video_id").references(() => videos.id, { onDelete: "cascade" }).notNull(),
  language: varchar("language", { length: 10 }).default("en").notNull(),
  languageName: varchar("language_name", { length: 100 }).default("English"),
  content: text("content").notNull(),
  format: varchar("format", { length: 20 }).default("srt"),
  youtubeCaptionId: varchar("youtube_caption_id", { length: 100 }),
  isOriginal: boolean("is_original").default(false),
  isAutoTranslated: boolean("is_auto_translated").default(false),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertVideoCaptionSchema = createInsertSchema(videoCaptions).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type VideoCaption = typeof videoCaptions.$inferSelect;
export type InsertVideoCaption = z.infer<typeof insertVideoCaptionSchema>;

// Supported languages for caption translation
export const SUPPORTED_LANGUAGES: Record<string, string> = {
  // English variants
  "en-US": "English (US)",
  "en-GB": "English (UK)",
  "en-AU": "English (Australia)",
  "en-CA": "English (Canada)",
  // Spanish variants
  "es-MX": "Spanish (Mexico)",
  "es-ES": "Spanish (Spain)",
  // French variants
  "fr-CA": "French (Canada)",
  "fr-FR": "French (France)",
  // South Asian
  "hi": "Hindi",
  "ur": "Urdu",
  "pa": "Punjabi",
  "bn": "Bengali",
  "tl": "Tagalog (Filipino)",
  // East Asian
  "zh": "Chinese (Mandarin)",
  "ja": "Japanese",
  "ko": "Korean",
  // Southeast Asian
  "ms": "Malay",
  "id": "Indonesian",
};

// Confidentiality segment type
export const confidentialitySegmentSchema = z.object({
  id: z.string(),
  startTime: z.string(), // HH:MM:SS format
  endTime: z.string(),
  category: z.enum(["proprietary", "financial", "personal_health", "company_secret", "other"]),
  severity: z.enum(["low", "medium", "high"]),
  reason: z.string(),
  confidence: z.number(),
  resolutionStatus: z.enum(["pending", "resolved", "ignored"]).optional(),
  resolutionNote: z.string().optional(),
  resolvedBy: z.string().optional(),
  resolvedAt: z.string().optional(),
});

export type ConfidentialitySegment = z.infer<typeof confidentialitySegmentSchema>;

// Confidentiality checks table
export const confidentialityChecks = pgTable("confidentiality_checks", {
  id: serial("id").primaryKey(),
  videoId: integer("video_id").references(() => videos.id).notNull(),
  status: text("status", { 
    enum: ["pending", "running", "completed", "error"] 
  }).default("pending").notNull(),
  
  // Results
  overallStatus: text("overall_status", { 
    enum: ["clear", "flagged"] 
  }),
  segments: jsonb("segments").$type<ConfidentialitySegment[]>(),
  summary: text("summary"),
  
  // Severity counts
  highCount: integer("high_count").default(0),
  mediumCount: integer("medium_count").default(0),
  lowCount: integer("low_count").default(0),
  
  // Metadata
  modelUsed: text("model_used"),
  triggeredBy: varchar("triggered_by").references(() => users.id),
  errorMessage: text("error_message"),
  
  createdAt: timestamp("created_at").defaultNow(),
  completedAt: timestamp("completed_at"),
});

export const insertConfidentialityCheckSchema = createInsertSchema(confidentialityChecks).omit({ 
  id: true, 
  createdAt: true,
  completedAt: true 
});

export type ConfidentialityCheck = typeof confidentialityChecks.$inferSelect;
export type InsertConfidentialityCheck = z.infer<typeof insertConfidentialityCheckSchema>;

// ============================================
// SEMANTIC SEARCH FEATURE
// ============================================

// Search result segment type
export const searchSegmentSchema = z.object({
  startTime: z.number(),
  endTime: z.number(),
  reason: z.string(),
});

export type SearchSegment = z.infer<typeof searchSegmentSchema>;

// Search result type
export const searchResultSchema = z.object({
  videoId: z.number(),
  videoTitle: z.string(),
  thumbnailUrl: z.string().nullable(),
  youtubeId: z.string().nullable(),
  relevanceScore: z.number(),
  matchSummary: z.string(),
  relevantSegments: z.array(searchSegmentSchema),
});

export type SearchResult = z.infer<typeof searchResultSchema>;

// Search queries table
export const searchQueries = pgTable("search_queries", {
  id: serial("id").primaryKey(),
  userId: varchar("user_id").references(() => users.id).notNull(),
  query: text("query").notNull(),
  results: jsonb("results").$type<SearchResult[]>(),
  totalFound: integer("total_found").default(0),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertSearchQuerySchema = createInsertSchema(searchQueries).omit({ 
  id: true, 
  createdAt: true 
});

export type SearchQuery = typeof searchQueries.$inferSelect;
export type InsertSearchQuery = z.infer<typeof insertSearchQuerySchema>;

// ============================================
// LOCAL LEADS & COMPETITORS FEATURE
// ============================================

// Client businesses table - stores the user's client businesses to search around
export const businessTypeEnum = ["ideal_customer", "competitor", "partnering_prospect"] as const;
export type BusinessType = typeof businessTypeEnum[number];

// AI model preferences schema for client businesses
export const aiModelPreferencesSchema = z.object({
  swotModel: z.string().optional(), // Model ID for SWOT analysis
  preferredTier: z.enum(["free", "budget", "midTier", "premium"]).optional(),
  customModels: z.array(z.object({
    id: z.string(),
    name: z.string(),
    useCase: z.string(),
  })).optional(),
});

export type AiModelPreferences = z.infer<typeof aiModelPreferencesSchema>;

export const clientBusinesses = pgTable("client_businesses", {
  id: serial("id").primaryKey(),
  userId: varchar("user_id").references(() => users.id).notNull(),
  name: text("name").notNull(),
  address: text("address").notNull(),
  googleBusinessUrl: text("google_business_url"),
  keyword: text("keyword").notNull(),
  businessType: text("business_type", { enum: businessTypeEnum }).default("ideal_customer").notNull(),
  zipCode: text("zip_code"),
  city: text("city"),
  state: text("state"),
  latitude: doublePrecision("latitude"),
  longitude: doublePrecision("longitude"),
  notes: text("notes"),
  aiPreferences: jsonb("ai_preferences").$type<AiModelPreferences>(),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => ({
  // Prevent duplicate client businesses for the same user (same name and address)
  userNameAddressUnique: uniqueIndex("client_businesses_user_name_address_key").on(table.userId, table.name, table.address),
}));

export const insertClientBusinessSchema = createInsertSchema(clientBusinesses).omit({ 
  id: true, 
  createdAt: true,
  updatedAt: true 
});

export type ClientBusiness = typeof clientBusinesses.$inferSelect;
export type InsertClientBusiness = z.infer<typeof insertClientBusinessSchema>;

// Lead business schema (for JSONB storage) - aligned with n8n businesses table
export const leadBusinessSchema = z.object({
  id: z.number().optional(),
  position: z.number().optional(),
  title: z.string(),
  placeId: z.string().optional(),
  address: z.string().optional(),
  city: z.string().optional(),
  state: z.string().optional(),
  zip: z.string().optional(),
  phone: z.string().optional(),
  website: z.string().optional(),
  email: z.string().optional(),
  emailStatus: z.enum(["unknown", "unverified", "valid", "invalid", "catch_all", "disposable"]).optional(),
  rating: z.number().optional(),
  reviews: z.number().optional(),
  businessType: z.enum(["ideal_customer", "competitor", "partner", "lead"]).optional(),
  industry: z.string().optional(),
  category: z.enum(["PRIMARY", "SECONDARY", "EVENT_BASED"]).optional(),
  thumbnail: z.string().optional(),
  ownerName: z.string().optional(),
  confidence: z.number().optional(),
  domain: z.string().optional(),
  gpsCoordinates: z.object({ lat: z.number(), lng: z.number() }).optional(),
  // Partnership fields
  partnershipScore: z.number().optional(),
  partnershipFactors: z.object({
    referralPotential: z.number().optional(),
    reputationMatch: z.number().optional(),
    establishedPresence: z.number().optional(),
  }).optional(),
  referralTrigger: z.string().optional(),
  partnershipModel: z.string().optional(),
  approachScript: z.string().optional(),
  potentialValue: z.enum(["Low", "Medium", "High", "Very High"]).optional(),
});

export type LeadBusiness = z.infer<typeof leadBusinessSchema>;

// Search types for lead search
export const searchTypesEnum = ["ideal_customer", "competitor", "partner"] as const;
export type SearchType = typeof searchTypesEnum[number];

// Client business search schedules table
export const clientBusinessSearch = pgTable("client_business_search", {
  id: serial("id").primaryKey(),
  clientBusinessId: integer("client_business_id").references(() => clientBusinesses.id).notNull(),
  userId: varchar("user_id").references(() => users.id).notNull(),
  scheduleType: text("schedule_type", { enum: ["interval", "weekly", "monthly"] }).default("weekly").notNull(),
  intervalDays: integer("interval_days"),
  dayOfWeek: integer("day_of_week"),
  dayOfMonth: integer("day_of_month"),
  runHour: integer("run_hour").default(9),
  timezone: text("timezone").default("America/New_York"),
  isActive: boolean("is_active").default(true),
  lastRunAt: timestamp("last_run_at"),
  nextRunAt: timestamp("next_run_at"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertClientBusinessSearchSchema = createInsertSchema(clientBusinessSearch).omit({
  id: true,
  createdAt: true,
  updatedAt: true
});

export type ClientBusinessSearch = typeof clientBusinessSearch.$inferSelect;
export type InsertClientBusinessSearch = z.infer<typeof insertClientBusinessSearchSchema>;

// Local business search history table
export const localBusinessSearchHistory = pgTable("local_business_search_history", {
  id: serial("id").primaryKey(),
  clientBusinessId: integer("client_business_id").references(() => clientBusinesses.id).notNull(),
  userId: varchar("user_id").notNull(),
  keyword: text("keyword").notNull(),
  geo: text("geo").notNull(),
  startOffset: integer("start_offset").default(0),
  searchTypes: jsonb("search_types").$type<SearchType[]>().default(["ideal_customer", "competitor", "partner"]),
  verifyEmailsRequested: boolean("verify_emails_requested").default(false),
  status: text("status", {
    enum: ["pending", "running", "completed", "error"]
  }).default("pending").notNull(),
  results: jsonb("results").$type<LeadBusiness[]>(),
  totalFound: integer("total_found").default(0),
  errorMessage: text("error_message"),
  triggerSource: text("trigger_source").default("manual"),
  createdAt: timestamp("created_at").defaultNow(),
  completedAt: timestamp("completed_at"),
});

export const insertLocalBusinessSearchHistorySchema = createInsertSchema(localBusinessSearchHistory).omit({
  id: true,
  createdAt: true,
  completedAt: true
});

export type LocalBusinessSearchHistory = typeof localBusinessSearchHistory.$inferSelect;
export type InsertLocalBusinessSearchHistory = z.infer<typeof insertLocalBusinessSearchHistorySchema>;

// Leads table (normalized storage) - aligned with n8n businesses table
export const leads = pgTable("leads", {
  id: serial("id").primaryKey(),
  clientBusinessId: integer("client_business_id").references(() => clientBusinesses.id).notNull(),
  leadSearchId: integer("lead_search_id").references(() => leadSearches.id),
  userId: varchar("user_id").references(() => users.id).notNull(),
  
  // Basic info
  position: integer("position"),
  title: text("title").notNull(),
  placeId: text("place_id").unique(),
  address: text("address"),
  city: text("city"),
  state: text("state"),
  zip: text("zip"),
  phone: text("phone"),
  website: text("website"),
  
  // Contact data
  email: text("email"),
  emailStatus: text("email_status", {
    enum: ["unknown", "unverified", "valid", "invalid", "catch_all", "disposable"]
  }).default("unknown"),
  emailVerifiedAt: timestamp("email_verified_at"),
  
  // Business classification
  rating: text("rating"),
  reviewCount: integer("review_count"),
  businessType: text("business_type", {
    enum: ["ideal_customer", "competitor", "partner", "lead"]
  }).default("lead"),
  industry: text("industry"),
  category: text("category", {
    enum: ["PRIMARY", "SECONDARY", "EVENT_BASED"]
  }),
  
  // Partnership scoring (for partners)
  partnershipScore: integer("partnership_score"),
  partnershipFactors: jsonb("partnership_factors"),
  referralTrigger: text("referral_trigger"),
  partnershipModel: text("partnership_model"),
  approachScript: text("approach_script"),
  potentialValue: text("potential_value", {
    enum: ["Low", "Medium", "High", "Very High"]
  }),
  
  // Lead status tracking
  status: text("status", { 
    enum: ["new", "contacted", "qualified", "converted", "lost"] 
  }).default("new").notNull(),
  notes: text("notes"),
  rawData: jsonb("raw_data"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertLeadSchema = createInsertSchema(leads).omit({ 
  id: true, 
  createdAt: true,
  updatedAt: true 
});

export type Lead = typeof leads.$inferSelect;
export type InsertLead = z.infer<typeof insertLeadSchema>;

// Local Businesses table (populated by n8n Business Discovery Pipeline)
export const localBusinesses = pgTable("local_businesses", {
  id: serial("id").primaryKey(),
  clientBusinessId: integer("client_business_id").references(() => clientBusinesses.id).notNull(),
  userId: varchar("user_id").references(() => users.id),
  searchId: integer("search_id"),
  position: integer("position"),
  name: text("name").notNull(),
  placeId: text("place_id"),
  address: text("address"),
  city: text("city"),
  state: text("state"),
  zipCode: text("zip_code"),
  phone: text("phone"),
  website: text("website"),
  email: text("email"),
  rating: doublePrecision("rating"),
  reviewCount: integer("review_count"),
  businessType: text("business_type", {
    enum: ["competitor", "partner", "lead"]
  }).notNull(),
  industryLabel: text("industry_label"),
  category: text("category"),
  latitude: doublePrecision("latitude"),
  longitude: doublePrecision("longitude"),
  distanceMiles: doublePrecision("distance_miles"),
  rawData: jsonb("raw_data"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => ({
  clientPlaceUnique: uniqueIndex("local_businesses_client_business_id_place_id_key").on(table.clientBusinessId, table.placeId),
}));

export type LocalBusiness = typeof localBusinesses.$inferSelect;
export type InsertLocalBusiness = typeof localBusinesses.$inferInsert;

// SWOT item schema (for leads SWOT)
export const swotItemSchema = z.object({
  text: z.string(),
  source: z.string().optional(),
  sourceUrl: z.string().optional(),
  confidence: z.enum(["low", "medium", "high"]).optional(),
  reasoning: z.string().optional(),
});

// Source reference schema for SWOT analysis
export const swotSourceSchema = z.object({
  url: z.string(),
  title: z.string(),
  description: z.string().optional(),
  accessedAt: z.string().optional(),
});

export type SwotItem = z.infer<typeof swotItemSchema>;

// Source type for SWOT analysis
export type SwotSource = z.infer<typeof swotSourceSchema>;

// SWOT analysis scope types
export const swotScopeEnum = ["local", "national"] as const;
export type SwotScope = typeof swotScopeEnum[number];

// Leads SWOT analyses table (for competitor analysis - different from workbook SWOT)
export const swotAnalysis = pgTable("swot_analysis", {
  id: serial("id").primaryKey(),
  clientBusinessId: integer("client_business_id").references(() => clientBusinesses.id).notNull(),
  userId: varchar("user_id").references(() => users.id).notNull(),
  scope: text("scope", { enum: swotScopeEnum }).default("local").notNull(),
  strengths: jsonb("strengths").$type<SwotItem[]>(),
  weaknesses: jsonb("weaknesses").$type<SwotItem[]>(),
  opportunities: jsonb("opportunities").$type<SwotItem[]>(),
  threats: jsonb("threats").$type<SwotItem[]>(),
  summary: text("summary"),
  sources: jsonb("sources").$type<SwotSource[]>(),
  verificationNotes: text("verification_notes"),
  modelUsed: text("model_used"),
  leadsAnalyzed: integer("leads_analyzed").default(0),
  competitorsAnalyzed: integer("competitors_analyzed").default(0),
  partnersAnalyzed: integer("partners_analyzed").default(0),
  status: text("status", {
    enum: ["pending", "generating", "completed", "error"]
  }).default("pending").notNull(),
  errorMessage: text("error_message"),
  createdAt: timestamp("created_at").defaultNow(),
  completedAt: timestamp("completed_at"),
});

export const insertSwotAnalysisSchema = createInsertSchema(swotAnalysis).omit({
  id: true,
  createdAt: true,
  completedAt: true
});

export type SwotAnalysis = typeof swotAnalysis.$inferSelect;
export type InsertSwotAnalysis = z.infer<typeof insertSwotAnalysisSchema>;

// ============================================
// VIDEO OPERATIONS HISTORY (for reversible cuts)
// ============================================

export const videoOperations = pgTable("video_operations", {
  id: serial("id").primaryKey(),
  videoId: integer("video_id").references(() => videos.id).notNull(),
  userId: varchar("user_id").references(() => users.id).notNull(),

  // Operation details
  operationType: text("operation_type", {
    enum: ["trim_start", "trim_end", "cut_segment", "undo"]
  }).notNull(),

  // Timestamps in milliseconds
  startMs: integer("start_ms"),
  endMs: integer("end_ms"),

  // File tracking for reversibility
  inputFile: text("input_file").notNull(),  // File before operation
  outputFile: text("output_file").notNull(), // File after operation

  // Version tracking
  version: integer("version").notNull(), // Incremental version number

  // Optional reference to confidentiality segment
  confidentialitySegmentId: text("confidentiality_segment_id"),

  // Metadata
  description: text("description"),
  isReverted: boolean("is_reverted").default(false),
  revertedAt: timestamp("reverted_at"),
  revertedBy: varchar("reverted_by").references(() => users.id),

  createdAt: timestamp("created_at").defaultNow(),
});

export const insertVideoOperationSchema = createInsertSchema(videoOperations).omit({
  id: true,
  createdAt: true
});

export type VideoOperation = typeof videoOperations.$inferSelect;
export type InsertVideoOperation = z.infer<typeof insertVideoOperationSchema>;
