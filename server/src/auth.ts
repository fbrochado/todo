import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { jwtVerify, SignJWT } from "jose";

const derive = promisify(scrypt) as (password: string, salt: Buffer, length: number) => Promise<Buffer>;

export const sessionSeconds = 60 * 60;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString("base64url")}.${(await derive(password, salt, 32)).toString("base64url")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [salt = "", hash = ""] = stored.split(".");
  const expected = Buffer.from(hash, "base64url");
  return timingSafeEqual(await derive(password, Buffer.from(salt, "base64url"), 32), expected);
}

export interface Tokens {
  sign(userId: string): Promise<string>;
  /** The user id, or null when the token is not valid. */
  verify(token: string): Promise<string | null>;
}

/** Tokens use real time, not the test clock, so freezing it signs nobody out. */
export function createTokens(secret: string): Tokens {
  const key = new TextEncoder().encode(secret);
  return {
    sign: (userId) =>
      new SignJWT().setProtectedHeader({ alg: "HS256" }).setSubject(userId).setIssuedAt().setExpirationTime(`${sessionSeconds}s`).sign(key),
    verify: async (token) => {
      try {
        const { payload } = await jwtVerify(token, key, { algorithms: ["HS256"], requiredClaims: ["exp", "sub"] });
        return payload.sub ?? null;
      } catch {
        return null;
      }
    },
  };
}

/** The bearer token, else the web app's session cookie. */
export function readToken(headers: { authorization?: string; cookie?: string }): string | null {
  if (headers.authorization !== undefined) return /^Bearer +(\S+)$/i.exec(headers.authorization)?.[1] ?? null;
  return /(?:^|;)\s*session=([^;\s]+)/.exec(headers.cookie ?? "")?.[1] ?? null;
}

export function sessionCookie(token: string): string {
  return `session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${token ? sessionSeconds : 0}`;
}
