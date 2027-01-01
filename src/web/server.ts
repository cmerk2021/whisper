import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import type { Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import type { ConfessionService } from '../bot/service.js';
import type { AppContext } from '../context.js';
import { log } from '../util/logger.js';
import { authRouter, csrfMiddleware, locals, sessionMiddleware } from './auth.js';
import { html } from './html.js';
import { errorPage, layout, setSourceUrl } from './layout.js';
import { guildRouter, inviteUrl, serverListRouter } from './routes.js';

const PUBLIC_DIR = fileURLToPath(new URL('../../public', import.meta.url));

export function createWebApp(ctx: AppContext, service: ConfessionService): express.Express {
  setSourceUrl(ctx.config.sourceUrl);
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', ctx.config.trustProxy);

  // Health check first: no cookies, no rate limit, no session lookup.
  app.get('/healthz', (_req, res) => {
    res.type('text/plain').send(ctx.client.isReady() ? 'ok' : 'starting');
  });

  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'"],
          imgSrc: ["'self'", 'data:', 'https://cdn.discordapp.com'],
          fontSrc: ["'self'"],
          connectSrc: ["'self'"],
          objectSrc: ["'none'"],
          baseUri: ["'none'"],
          formAction: ["'self'"],
          frameAncestors: ["'none'"],
          ...(ctx.config.secureCookies ? { upgradeInsecureRequests: [] } : {}),
        },
      },
      strictTransportSecurity: ctx.config.secureCookies ? { maxAge: 15552000 } : false,
      frameguard: { action: 'deny' },
      referrerPolicy: { policy: 'same-origin' },
      crossOriginEmbedderPolicy: false,
    }),
  );

  app.use('/static', express.static(PUBLIC_DIR, { maxAge: '1h', index: false }));

  const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false });
  const pageLimiter = rateLimit({ windowMs: 60 * 1000, limit: 240, standardHeaders: 'draft-7', legacyHeaders: false });
  const writeLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 60,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip: (req) => req.method === 'GET' || req.method === 'HEAD',
  });
  app.use(['/login', '/auth'], authLimiter);
  app.use(pageLimiter, writeLimiter);

  app.use(cookieParser());
  app.use(express.urlencoded({ extended: false, limit: '64kb', parameterLimit: 200 }));
  app.use(sessionMiddleware(ctx));
  app.use(csrfMiddleware(ctx));
  app.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  app.get('/', (_req, res) => {
    const { session, flash } = locals(res);
    if (session) return res.redirect('/servers');
    res.send(
      layout({
        title: 'Whisper',
        session: null,
        flash,
        body: html`<div class="card hero">
          <div class="big">🤫</div>
          <h2>Whisper</h2>
          <p>Anonymous confessions for your Discord server. Self-hosted and open source.</p>
          <div class="hero-actions">
            <a class="btn btn-lg" href="/login">Log in with Discord</a>
            <a class="btn btn-lg btn-secondary" href="${inviteUrl(ctx.config.clientId)}" target="_blank" rel="noopener noreferrer">Invite the bot</a>
          </div>
        </div>`,
      }),
    );
  });

  app.use(authRouter(ctx));
  app.use(serverListRouter(ctx));
  app.use(guildRouter(ctx, service));

  app.use((_req, res) => {
    res.status(404).send(errorPage(locals(res).session ?? null, 404, 'Page not found', "That page doesn't exist."));
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    log.error('web error', err);
    const status = (err as { status?: number }).status ?? 500;
    if (res.headersSent) return;
    res
      .status(status)
      .send(errorPage(locals(res)?.session ?? null, status, status === 500 ? 'Something went wrong' : 'Request error', 'Please try again. If this keeps happening, check the server logs.'));
  });

  return app;
}

export function startWeb(ctx: AppContext, service: ConfessionService): Promise<Server> {
  const app = createWebApp(ctx, service);
  return new Promise((resolve) => {
    const server = app.listen(ctx.config.port, ctx.config.host, () => {
      log.info(`web UI listening on ${ctx.config.host}:${ctx.config.port}`, { publicUrl: ctx.config.publicUrl });
      resolve(server);
    });
  });
}
