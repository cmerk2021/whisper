import type { NextFunction, Request, Response, Router } from 'express';
import express from 'express';
import type { AppContext } from '../context.js';
import { decrypt, encrypt, randomToken, safeEqual, sha256Hmac } from '../crypto/index.js';
import { createSession, deleteSession, getSession, updateSessionGuilds, type Session, type SessionGuild } from '../db/sessions.js';
import { log } from '../util/logger.js';

const SESSION_COOKIE = 'whisper_sid';
const STATE_COOKIE = 'whisper_oauth_state';
const FLASH_COOKIE = 'whisper_flash';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const GUILD_REFRESH_MS = 5 * 60 * 1000;
const API = 'https://discord.com/api/v10';

const MANAGE_GUILD = 0x20n;
const ADMINISTRATOR = 0x8n;

export interface Locals {
  session: Session | null;
  flash: { type: 'ok' | 'error'; message: string } | null;
}

export function locals(res: Response): Locals {
  return res.locals as Locals;
}

function cookieOpts(ctx: AppContext, maxAgeMs: number) {
  return { httpOnly: true, sameSite: 'lax' as const, secure: ctx.config.secureCookies, path: '/', maxAge: maxAgeMs };
}

function sessionHash(ctx: AppContext, token: string): string {
  return sha256Hmac(ctx.keys.session, `sid:${token}`);
}

// ------------------------------------------------------------------ flash

export function setFlash(ctx: AppContext, res: Response, type: 'ok' | 'error', message: string): void {
  const body = Buffer.from(JSON.stringify({ type, message: message.slice(0, 500) })).toString('base64url');
  res.cookie(FLASH_COOKIE, `${body}.${sha256Hmac(ctx.keys.session, `flash:${body}`)}`, cookieOpts(ctx, 60_000));
}

function readFlash(ctx: AppContext, req: Request, res: Response): Locals['flash'] {
  const v = req.cookies?.[FLASH_COOKIE] as string | undefined;
  if (!v) return null;
  res.clearCookie(FLASH_COOKIE, { path: '/' });
  const [body, sig] = v.split('.');
  if (!body || !sig || !safeEqual(sig, sha256Hmac(ctx.keys.session, `flash:${body}`))) return null;
  try {
    const f = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as { type: 'ok' | 'error'; message: string };
    return f.type === 'ok' || f.type === 'error' ? { type: f.type, message: String(f.message) } : null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------ middleware

export function sessionMiddleware(ctx: AppContext) {
  return (req: Request, res: Response, next: NextFunction) => {
    const l = locals(res);
    const token = req.cookies?.[SESSION_COOKIE] as string | undefined;
    l.session = token ? getSession(ctx.db, sessionHash(ctx, token)) : null;
    l.flash = req.method === 'GET' ? readFlash(ctx, req, res) : null;
    next();
  };
}

export function requireLogin(req: Request, res: Response, next: NextFunction): void {
  if (!locals(res).session) {
    res.redirect('/');
    return;
  }
  next();
}

/** CSRF: every state-changing request must carry the session's token. */
export function csrfMiddleware(ctx: AppContext) {
  const origin = new URL(ctx.config.publicUrl).origin;
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
    const s = locals(res).session;
    if (!s && req.path === '/logout') return next(); // nothing to protect; just clear the cookie
    const sent = (req.body as Record<string, unknown> | undefined)?._csrf;
    const reqOrigin = req.get('origin');
    if (reqOrigin && reqOrigin !== origin) {
      res.status(403).send('Cross-origin request blocked.');
      return;
    }
    if (!s || typeof sent !== 'string' || !safeEqual(sent, s.csrfToken)) {
      res.status(403).send('Invalid or missing CSRF token. Go back, reload the page and try again.');
      return;
    }
    next();
  };
}

// ------------------------------------------------------------------ guilds

interface DiscordGuild {
  id: string;
  name: string;
  icon: string | null;
  owner: boolean;
  permissions: string;
}

async function discordGet<T>(path: string, accessToken: string): Promise<T> {
  const r = await fetch(`${API}${path}`, { headers: { authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(`discord ${path} -> ${r.status}`);
  return (await r.json()) as T;
}

export function canManage(g: SessionGuild): boolean {
  if (g.owner) return true;
  try {
    const p = BigInt(g.permissions);
    return (p & MANAGE_GUILD) !== 0n || (p & ADMINISTRATOR) !== 0n;
  } catch {
    return false;
  }
}

/** Refresh the user's guild list if it is stale. Used only for the server list; routes re-check via the bot. */
export async function refreshGuildsIfStale(ctx: AppContext, s: Session, force = false): Promise<SessionGuild[]> {
  if (!force && Date.now() - s.guildsFetchedAt < GUILD_REFRESH_MS) return s.guilds;
  if (!s.accessTokenEnc) return s.guilds;
  try {
    const token = decrypt(ctx.keys.enc, s.accessTokenEnc, `session-token:${s.idHash}`);
    const guilds = (await discordGet<DiscordGuild[]>('/users/@me/guilds', token)).map(slimGuild);
    updateSessionGuilds(ctx.db, s.idHash, guilds);
    return guilds;
  } catch (e) {
    log.warn('could not refresh guild list', { err: String(e) });
    return s.guilds;
  }
}

function slimGuild(g: DiscordGuild): SessionGuild {
  return { id: g.id, name: g.name, icon: g.icon, owner: g.owner, permissions: g.permissions };
}

// ------------------------------------------------------------------ routes

export function authRouter(ctx: AppContext): Router {
  const r = express.Router();
  const redirectUri = `${ctx.config.publicUrl}/auth/callback`;

  r.get('/login', (_req, res) => {
    const state = randomToken(24);
    res.cookie(STATE_COOKIE, state, cookieOpts(ctx, 10 * 60 * 1000));
    const u = new URL('https://discord.com/oauth2/authorize');
    u.searchParams.set('client_id', ctx.config.clientId);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('redirect_uri', redirectUri);
    u.searchParams.set('scope', 'identify guilds');
    u.searchParams.set('state', state);
    u.searchParams.set('prompt', 'none');
    res.redirect(u.toString());
  });

  r.get('/auth/callback', async (req, res) => {
    const { code, state, error } = req.query as Record<string, string | undefined>;
    const expected = req.cookies?.[STATE_COOKIE] as string | undefined;
    res.clearCookie(STATE_COOKIE, { path: '/' });
    if (error) {
      setFlash(ctx, res, 'error', 'Discord login was cancelled.');
      return res.redirect('/');
    }
    if (!code || !state || !expected || !safeEqual(state, expected)) {
      setFlash(ctx, res, 'error', 'Login failed: the request expired or was tampered with. Please try again.');
      return res.redirect('/');
    }
    try {
      const tokenRes = await fetch(`${API}/oauth2/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: ctx.config.clientId,
          client_secret: ctx.config.clientSecret,
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!tokenRes.ok) throw new Error(`token exchange failed: ${tokenRes.status}`);
      const tok = (await tokenRes.json()) as { access_token: string; expires_in: number };
      const [user, guilds] = await Promise.all([
        discordGet<{ id: string; username: string; global_name?: string | null; avatar: string | null }>('/users/@me', tok.access_token),
        discordGet<DiscordGuild[]>('/users/@me/guilds', tok.access_token),
      ]);
      const sid = randomToken(32);
      const idHash = sessionHash(ctx, sid);
      createSession(ctx.db, {
        idHash,
        userId: user.id,
        username: user.global_name || user.username,
        avatar: user.avatar,
        csrfToken: randomToken(32),
        accessTokenEnc: encrypt(ctx.keys.enc, tok.access_token, `session-token:${idHash}`),
        guilds: guilds.map(slimGuild),
        expiresAt: Date.now() + Math.min(SESSION_TTL_MS, tok.expires_in * 1000),
      });
      res.cookie(SESSION_COOKIE, sid, cookieOpts(ctx, SESSION_TTL_MS));
      res.redirect('/servers');
    } catch (e) {
      log.warn('oauth callback failed', { err: String(e) });
      setFlash(ctx, res, 'error', 'Login with Discord failed. Check that the redirect URI in the Discord developer portal matches PUBLIC_URL/auth/callback.');
      res.redirect('/');
    }
  });

  r.post('/logout', (_req, res) => {
    const s = locals(res).session;
    if (s) deleteSession(ctx.db, s.idHash);
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    res.redirect('/');
  });

  return r;
}
