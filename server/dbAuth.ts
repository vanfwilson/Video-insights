import type { Express, RequestHandler, Request, Response, NextFunction } from "express";
import session from "express-session";
import connectPgSimple from "connect-pg-simple";
import { db } from "./db";
import { users } from "@shared/schema";
import { eq } from "drizzle-orm";
import crypto from "crypto";
import pg from "pg";

// Check if auth bypass is enabled (for development/testing)
const BYPASS_AUTH = process.env.BYPASS_AUTH === "true";
const DEV_USER_ID = process.env.DEV_USER_ID || "dev_test_user";

// Simple password hashing using crypto (no external deps)
function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(password, salt, 1000, 64, 'sha512').toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password: string, storedHash: string): boolean {
  const [salt, hash] = storedHash.split(':');
  const verifyHash = crypto.pbkdf2Sync(password, salt, 1000, 64, 'sha512').toString('hex');
  return hash === verifyHash;
}

// Extend session type
declare module 'express-session' {
  interface SessionData {
    userId: string;
    email: string;
    role: string;
  }
}

// Setup database auth routes
export function setupDbAuth(app: Express) {
  if (BYPASS_AUTH) {
    console.log("[Auth] BYPASS MODE ENABLED - using dev user:", DEV_USER_ID);
  } else {
    console.log("[Auth] Database authentication enabled");
  }

  // Trust proxy (required for secure cookies behind reverse proxy like Traefik)
  app.set('trust proxy', 1);

  // Setup session middleware with PostgreSQL store
  const PgSession = connectPgSimple(session);

  // Create a new pg Pool for sessions
  const pgPool = new pg.Pool({
    connectionString: process.env.DATABASE_URL,
  });

  app.use(session({
    store: new PgSession({
      pool: pgPool,
      tableName: 'sessions',
      createTableIfMissing: true,
    }),
    secret: process.env.SESSION_SECRET || 'fallback-secret-change-in-production',
    resave: false,
    saveUninitialized: false,
    cookie: {
      secure: process.env.NODE_ENV === 'production',
      httpOnly: true,
      maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days
      sameSite: 'lax',
    },
  }));

  // Login endpoint
  app.post("/api/auth/login", async (req: Request, res: Response) => {
    try {
      const { email, password } = req.body;

      if (!email || !password) {
        return res.status(400).json({ message: "Email and password required" });
      }

      const [user] = await db.select().from(users).where(eq(users.email, email.toLowerCase()));

      if (!user) {
        return res.status(401).json({ message: "Invalid email or password" });
      }

      // Check if user has a password set
      if (!user.passwordHash) {
        return res.status(401).json({ message: "Account not set up for password login. Please register." });
      }

      if (!verifyPassword(password, user.passwordHash)) {
        return res.status(401).json({ message: "Invalid email or password" });
      }

      // Set session
      req.session.userId = user.id;
      req.session.email = user.email || '';
      req.session.role = user.role || 'creative';

      res.json({
        user: {
          id: user.id,
          email: user.email,
          firstName: user.firstName,
          lastName: user.lastName,
          role: user.role,
          profileImageUrl: user.profileImageUrl,
        }
      });
    } catch (error) {
      console.error("Login error:", error);
      res.status(500).json({ message: "Login failed" });
    }
  });

  // Register endpoint
  app.post("/api/auth/register", async (req: Request, res: Response) => {
    try {
      const { email, password, firstName, lastName } = req.body;

      if (!email || !password) {
        return res.status(400).json({ message: "Email and password required" });
      }

      // Check if user exists
      const [existing] = await db.select().from(users).where(eq(users.email, email.toLowerCase()));

      if (existing) {
        // User exists - update password if they don't have one
        if (existing.passwordHash) {
          return res.status(409).json({ message: "User already exists. Please login." });
        }

        // Update existing user with password
        await db.update(users)
          .set({
            passwordHash: hashPassword(password),
            firstName: firstName || existing.firstName,
            lastName: lastName || existing.lastName,
            updatedAt: new Date(),
          })
          .where(eq(users.id, existing.id));

        // Set session
        req.session.userId = existing.id;
        req.session.email = existing.email || '';
        req.session.role = existing.role || 'creative';

        return res.json({
          user: {
            id: existing.id,
            email: existing.email,
            firstName: firstName || existing.firstName,
            lastName: lastName || existing.lastName,
            role: existing.role,
          }
        });
      }

      // Create new user
      const userId = crypto.randomUUID();
      await db.insert(users).values({
        id: userId,
        email: email.toLowerCase(),
        passwordHash: hashPassword(password),
        firstName: firstName || null,
        lastName: lastName || null,
        role: "creative", // Default role
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      // Set session
      req.session.userId = userId;
      req.session.email = email.toLowerCase();
      req.session.role = "creative";

      res.status(201).json({
        user: {
          id: userId,
          email: email.toLowerCase(),
          firstName,
          lastName,
          role: "creative",
        }
      });
    } catch (error) {
      console.error("Register error:", error);
      res.status(500).json({ message: "Registration failed" });
    }
  });

  // Logout endpoint
  app.post("/api/auth/logout", (req: Request, res: Response) => {
    req.session.destroy((err) => {
      if (err) {
        return res.status(500).json({ message: "Logout failed" });
      }
      res.clearCookie('connect.sid');
      res.json({ message: "Logged out" });
    });
  });

  // Get current user
  app.get("/api/auth/user", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const userId = req.session.userId;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      const [user] = await db.select().from(users).where(eq(users.id, userId));

      if (!user) {
        return res.status(404).json({ message: "User not found" });
      }

      res.json({
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        role: user.role,
        profileImageUrl: user.profileImageUrl,
        defaultChannelId: user.defaultChannelId,
      });
    } catch (error) {
      console.error("Get user error:", error);
      res.status(500).json({ message: "Failed to get user" });
    }
  });

  // Change password
  app.post("/api/auth/change-password", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const userId = req.session.userId;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      const { currentPassword, newPassword } = req.body;

      const [user] = await db.select().from(users).where(eq(users.id, userId));

      if (!user || !user.passwordHash) {
        return res.status(400).json({ message: "Cannot change password" });
      }

      if (!verifyPassword(currentPassword, user.passwordHash)) {
        return res.status(401).json({ message: "Current password is incorrect" });
      }

      await db.update(users)
        .set({ passwordHash: hashPassword(newPassword), updatedAt: new Date() })
        .where(eq(users.id, userId));

      res.json({ message: "Password changed successfully" });
    } catch (error) {
      console.error("Change password error:", error);
      res.status(500).json({ message: "Failed to change password" });
    }
  });

  // Password reset (no old password check - for forgot password flow)
  app.post("/api/auth/reset-password", async (req: Request, res: Response) => {
    try {
      const { email, newPassword } = req.body;

      if (!email || !newPassword) {
        return res.status(400).json({ message: "Email and new password required" });
      }

      const [user] = await db.select().from(users).where(eq(users.email, email.toLowerCase()));

      if (!user) {
        // Don't reveal if user exists or not for security
        return res.json({ message: "If an account exists with that email, the password has been reset" });
      }

      await db.update(users)
        .set({ passwordHash: hashPassword(newPassword), updatedAt: new Date() })
        .where(eq(users.id, user.id));

      res.json({ message: "Password reset successfully" });
    } catch (error) {
      console.error("Reset password error:", error);
      res.status(500).json({ message: "Failed to reset password" });
    }
  });
}

// Middleware to check if user is authenticated
export const isAuthenticated: RequestHandler = (req: Request, res: Response, next: NextFunction) => {
  if (BYPASS_AUTH) {
    // In bypass mode, always authenticated with dev user
    req.session.userId = DEV_USER_ID;
    req.session.role = "superadmin";
    return next();
  }
  if (!req.session.userId) {
    return res.status(401).json({ message: "Unauthorized" });
  }
  next();
};

// Role-based middleware
export const requireRole = (...allowedRoles: string[]): RequestHandler => {
  return (req: Request, res: Response, next: NextFunction) => {
    const userRole = req.session.role;

    if (!userRole) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    // Superadmin can access everything
    if (userRole === "superadmin") {
      return next();
    }

    if (!allowedRoles.includes(userRole)) {
      return res.status(403).json({ message: "Forbidden - insufficient permissions" });
    }

    next();
  };
};

// Specific role checks
export const requireAdmin: RequestHandler = requireRole("admin", "superadmin");
export const requireSuperadmin: RequestHandler = requireRole("superadmin");
export const requirePickoneRole: RequestHandler = requireRole("creative", "admin", "superadmin", "pickone");

// Helper to get userId from request
export function getUserId(req: Request): string | null {
  return req.session.userId || null;
}

// Helper to get user from database
export async function getUserFromDb(userId: string) {
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  return user || null;
}

// Upsert user (for compatibility with existing code)
export async function upsertUserToDb(userData: {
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
      role: "creative",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  }
}
