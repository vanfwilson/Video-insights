import { clerkMiddleware, getAuth, requireAuth, createClerkClient } from "@clerk/express";
import type { Express, RequestHandler, Request } from "express";
import { db } from "./db";
import { users } from "@shared/schema";
import { eq } from "drizzle-orm";

// Check if auth bypass is enabled (for development/testing)
const BYPASS_AUTH = process.env.BYPASS_AUTH === "true";
const DEV_USER_ID = process.env.DEV_USER_ID || "dev_test_user";

// Single production Clerk client
const clerkClient = createClerkClient({
  secretKey: process.env.CLERK_SECRET_KEY
});

// Get Clerk client (single instance)
export function getClerkClientForRequest(req: Request) {
  return clerkClient;
}

export function setupClerkAuth(app: Express) {
  if (BYPASS_AUTH) {
    console.log("[Auth] BYPASS MODE ENABLED - using dev user:", DEV_USER_ID);
    // In bypass mode, inject a mock auth object
    app.use((req: any, res, next) => {
      req.auth = { userId: DEV_USER_ID };
      next();
    });
  } else {
    // Single Clerk instance - uses CLERK_SECRET_KEY from environment
    app.use(clerkMiddleware());
    console.log("[Clerk] Auth configured with production keys");
  }
}

// Middleware to check if user is authenticated
export const isAuthenticated: RequestHandler = async (req: any, res, next) => {
  if (BYPASS_AUTH) {
    // In bypass mode, always authenticated with dev user
    req.auth = { userId: DEV_USER_ID };
    return next();
  }

  const auth = getAuth(req);

  if (!auth.userId) {
    return res.status(401).json({ message: "Unauthorized" });
  }

  next();
};

// Upsert user to database (used by auth routes)
async function upsertUserToDb(userData: {
  id: string;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  profileImageUrl: string | null;
}) {
  const existing = await db.select().from(users).where(eq(users.id, userData.id));

  if (existing.length > 0) {
    await db.update(users)
      .set({
        email: userData.email,
        firstName: userData.firstName,
        lastName: userData.lastName,
        profileImageUrl: userData.profileImageUrl,
        updatedAt: new Date(),
      })
      .where(eq(users.id, userData.id));
  } else {
    await db.insert(users).values({
      id: userData.id,
      email: userData.email,
      firstName: userData.firstName,
      lastName: userData.lastName,
      profileImageUrl: userData.profileImageUrl,
      role: "superadmin", // Dev user gets superadmin for testing
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  }
}

// Middleware that also upserts the user to our database
export const isAuthenticatedWithSync: RequestHandler = async (req: any, res, next) => {
  if (BYPASS_AUTH) {
    // In bypass mode, ensure dev user exists in DB
    await upsertUserToDb({
      id: DEV_USER_ID,
      email: "dev@test.local",
      firstName: "Dev",
      lastName: "User",
      profileImageUrl: null,
    });
    req.auth = { userId: DEV_USER_ID };
    req.userId = DEV_USER_ID;
    return next();
  }

  const auth = getAuth(req);

  if (!auth.userId) {
    return res.status(401).json({ message: "Unauthorized" });
  }

  try {
    // Get user details from Clerk (use appropriate client for domain)
    const client = getClerkClientForRequest(req);
    const clerkUser = await client.users.getUser(auth.userId);

    // Upsert user to our database
    await upsertUserToDb({
      id: clerkUser.id,
      email: clerkUser.primaryEmailAddress?.emailAddress || null,
      firstName: clerkUser.firstName,
      lastName: clerkUser.lastName,
      profileImageUrl: clerkUser.imageUrl,
    });

    // Attach user info to request
    (req as any).clerkUser = clerkUser;
    (req as any).userId = auth.userId;
  } catch (error) {
    console.error("Error syncing user:", error);
    // Continue even if sync fails
  }

  next();
};

// Helper to get userId from request
export function getUserId(req: any): string | null {
  if (BYPASS_AUTH) {
    return DEV_USER_ID;
  }
  const auth = getAuth(req);
  return auth.userId;
}

// Helper to get full user from Clerk
export async function getClerkUser(req: any) {
  if (BYPASS_AUTH) {
    return {
      id: DEV_USER_ID,
      primaryEmailAddress: { emailAddress: "dev@test.local" },
      firstName: "Dev",
      lastName: "User",
      imageUrl: null,
    };
  }
  const auth = getAuth(req);
  if (!auth.userId) return null;
  const client = getClerkClientForRequest(req);
  return client.users.getUser(auth.userId);
}

// Get user from our database (includes role)
export async function getUserFromDb(userId: string) {
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  return user || null;
}

export { getAuth, requireAuth, upsertUserToDb };
