import { sql } from "drizzle-orm";
import { index, jsonb, pgTable, primaryKey, timestamp, varchar, serial, text, integer, boolean, doublePrecision } from "drizzle-orm/pg-core";

// Session storage table.
// (IMPORTANT) This table is mandatory for Replit Auth, don't drop it.
export const sessions = pgTable(
  "sessions",
  {
    sid: varchar("sid").primaryKey(),
    sess: jsonb("sess").notNull(),
    expire: timestamp("expire").notNull(),
  },
  (table) => [index("IDX_session_expire").on(table.expire)]
);

// User roles for the app
// superadmin: Full access including user management (only vanwilson)
// admin: Can create/publish videos with channel selector
// creative: Can create/publish videos to their assigned default channel only
// search: Only access to search page
// pickone: Access to Pick One Workbook features (no video publisher access)
export const userRoles = ["superadmin", "admin", "creative", "search", "pickone"] as const;
export type UserRole = typeof userRoles[number];

// User storage table.
// (IMPORTANT) This table is mandatory for Replit Auth, don't drop it.
export const users = pgTable("users", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  email: varchar("email").unique(),
  passwordHash: varchar("password_hash"),
  firstName: varchar("first_name"),
  lastName: varchar("last_name"),
  profileImageUrl: varchar("profile_image_url"),
  role: varchar("role", { enum: userRoles }).default("search"),
  defaultChannelId: varchar("default_channel_id").references(() => youtubeChannels.id),
  notes: varchar("notes"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export type UpsertUser = typeof users.$inferInsert;
export type User = typeof users.$inferSelect;

// YouTube channels that users can publish to
export const youtubeChannels = pgTable("youtube_channels", {
  id: varchar("id").primaryKey(), // YouTube channel ID (e.g., UCa586yWZnTTfLXtZNTa5vBw)
  name: varchar("name").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
});

export type YoutubeChannel = typeof youtubeChannels.$inferSelect;
export type InsertYoutubeChannel = typeof youtubeChannels.$inferInsert;

// Junction table: which users can publish to which channels
export const userChannels = pgTable("user_channels", {
  userId: varchar("user_id").references(() => users.id).notNull(),
  channelId: varchar("channel_id").references(() => youtubeChannels.id).notNull(),
}, (table) => [
  {
    pk: primaryKey({ columns: [table.userId, table.channelId] }),
  }
]);

export type UserChannel = typeof userChannels.$inferSelect;
export type InsertUserChannel = typeof userChannels.$inferInsert;

// ============================================
// COMPANIES
// ============================================

// Companies table - stores company/organization data
export const companies = pgTable("companies", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  industry: text("industry"),
  description: text("description"),
  address: text("address"),
  city: text("city"),
  state: text("state"),
  zipCode: text("zip_code"),
  country: text("country").default("USA"),
  phone: text("phone"),
  email: text("email"),
  website: text("website"),
  logoUrl: text("logo_url"),
  ownerId: varchar("owner_id").references(() => users.id).notNull(),
  metadata: jsonb("metadata"),
  latitude: doublePrecision("latitude"),
  longitude: doublePrecision("longitude"),
  geoPrecision: text("geo_precision"),
  searchRadius: integer("search_radius").default(25),
  locationType: text("location_type").default("miles"),
  apiKeys: jsonb("api_keys").default({}),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export type Company = typeof companies.$inferSelect;
export type InsertCompany = typeof companies.$inferInsert;

// Company membership roles
export const companyMembershipRoles = ["owner", "admin", "member", "viewer"] as const;
export type CompanyMembershipRole = typeof companyMembershipRoles[number];

// Company membership status
export const companyMembershipStatuses = ["pending", "active", "inactive", "rejected"] as const;
export type CompanyMembershipStatus = typeof companyMembershipStatuses[number];

// Company memberships - links users to companies (many-to-many)
export const companyMemberships = pgTable("company_memberships", {
  id: serial("id").primaryKey(),
  companyId: integer("company_id").references(() => companies.id).notNull(),
  userId: varchar("user_id").references(() => users.id).notNull(),
  role: text("role", { enum: companyMembershipRoles }).default("member").notNull(),
  invitedBy: varchar("invited_by").references(() => users.id),
  invitedAt: timestamp("invited_at").defaultNow(),
  acceptedAt: timestamp("accepted_at"),
  status: text("status", { enum: companyMembershipStatuses }).default("pending").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
});

export type CompanyMembership = typeof companyMemberships.$inferSelect;
export type InsertCompanyMembership = typeof companyMemberships.$inferInsert;

// ============================================
// SOCIAL ACCOUNTS
// ============================================

// Supported social platforms
export const socialPlatforms = ["youtube", "facebook", "linkedin", "x", "instagram", "vimeo", "tiktok"] as const;
export type SocialPlatform = typeof socialPlatforms[number];

// User social accounts - stores OAuth tokens for various platforms
export const userSocialAccounts = pgTable("user_social_accounts", {
  id: serial("id").primaryKey(),
  userId: varchar("user_id").references(() => users.id).notNull(),
  platform: text("platform", { enum: socialPlatforms }).notNull(),
  accountId: text("account_id"), // Platform-specific account ID
  accountName: text("account_name"), // Display name
  accountEmail: text("account_email"), // Email associated with account
  channelId: text("channel_id"), // YouTube channel ID, Facebook page ID, etc.
  profileImageUrl: text("profile_image_url"),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  tokenExpiresAt: timestamp("token_expires_at"),
  isActive: boolean("is_active").default(true),
  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export type UserSocialAccount = typeof userSocialAccounts.$inferSelect;
export type InsertUserSocialAccount = typeof userSocialAccounts.$inferInsert;
