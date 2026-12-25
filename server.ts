import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import fs from 'fs';
import helmet from 'helmet';
import http from 'http';
import multer from 'multer';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { WebSocket, WebSocketServer } from 'ws';
import { z } from 'zod';
import {
  consumeWsTicket,
  getConfiguredAdminEnv,
  getSessionAnyMode,
  hashPassword,
  issueSession,
  issueWsTicket,
  parseBearerToken,
  revokeAllDemoSessions,
  revokeSession,
  revokeSessionsForUsers,
  safeStringEqual,
  sanitizeUser,
  verifyAdminEnvCredentials,
  verifyPassword,
  type WsChannel,
} from './shared-backend/auth.ts';
import {
  assertPaymentMethodAllowed,
  ELECTRONIC_UNAVAILABLE_MESSAGE,
  getAvailableCheckoutPaymentMethods,
} from './shared-backend/payments.ts';
import {
  createBackup,
  getBackupStatus,
  restoreBackup,
  startDailyBackupScheduler,
  verifyBackup,
} from './shared-backend/backup.ts';
import {
  calculateOrderFinancials,
  computeTier,
  DATA_DIR,
  generateRestaurantAccessCode,
  getActiveDatabase,
  isDemoMode,
  isTerminalStatus,
  loadDatabase,
  loadDemoDatabase,
  nextOrderNumber,
  recordOrderCompletionLedger,
  reloadLiveDatabaseFromDisk,
  resetDemoDatabase,
  roundMoney,
  runWithDbMode,
  saveDatabase,
  uid,
  UPLOADS_DIR,
} from './shared-backend/store.ts';
import {
  ORDER_STATUS_LABELS,
  type FinancialLedgerEntry,
  type LedgerPaymentChannel,
  type NotificationItem,
  type Order,
  type OrderStatus,
  type PaymentMethod,
  type Restaurant,
  type RestaurantBalanceSummary,
  type UserRecord,
  type UserRole,
} from './shared-backend/types.ts';

function computeRestaurantBalance(
  rest: Restaurant,
  orders: Order[],
  ledger: FinancialLedgerEntry[]
): RestaurantBalanceSummary {
  const restCompleted = orders.filter((o) => o.restaurantId === rest.id && o.status === 'completed');
  const activeLedger = ledger.filter(
    (l) => l.restaurantId === rest.id && !l.reversedAt && l.type !== 'reversal'
  );
  const grossSales = roundMoney(restCompleted.reduce((s, o) => s + o.total, 0));
  const totalCommissions = roundMoney(restCompleted.reduce((s, o) => s + o.commissionAmount, 0));
  const netEarnings = roundMoney(restCompleted.reduce((s, o) => s + o.restaurantNetAmount, 0));
  const collectedCommissions = roundMoney(
    activeLedger
      .filter((l) => l.type === 'manual_collection')
      .reduce((s, l) => s + (l.commissionAmount > 0 ? l.commissionAmount : l.netAmount), 0)
  );
  const settlementsPaid = roundMoney(
    activeLedger
      .filter((l) => l.type === 'settlement_payout')
      .reduce((s, l) => s + l.netAmount, 0)
  );
  const refundsTotal = roundMoney(
    activeLedger
      .filter((l) => l.type === 'refund')
      .reduce((s, l) => s + l.netAmount, 0)
  );
  return {
    restaurantId: rest.id,
    restaurantName: rest.name,
    commissionRate: rest.commissionRate,
    completedOrdersCount: restCompleted.length,
    grossSales,
    totalCommissions,
    collectedCommissions,
    commissionDue: roundMoney(totalCommissions - collectedCommissions),
    netEarnings,
    settlementsPaid,
    refundsTotal,
    settlementRemaining: roundMoney(netEarnings - settlementsPaid - refundsTotal),
  };
}

function sanitizePublicRestaurant(r: Restaurant): Restaurant {
  const {
    accessCode: _code,
    accessCodeUsed: _used,
    accessCodeIssuedAt: _issuedAt,
    accessCodeUsedAt: _usedAt,
    accessCodeUsedByEmail: _usedBy,
    ...rest
  } = r;
  return {
    ...rest,
    acceptingOrders: r.acceptingOrders !== false,
  };
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const isProduction = process.env.NODE_ENV === 'production';
const PORT = Number(process.env.PORT || 3000);

const liveDb = loadDatabase();
loadDemoDatabase();

const db = new Proxy(liveDb, {
  get(_target, prop) {
    const active = getActiveDatabase();
    return Reflect.get(active, prop, active);
  },
  set(_target, prop, value) {
    const active = getActiveDatabase();
    return Reflect.set(active, prop, value, active);
  },
  has(_target, prop) {
    return Reflect.has(getActiveDatabase(), prop);
  },
  ownKeys() {
    return Reflect.ownKeys(getActiveDatabase());
  },
  getOwnPropertyDescriptor(_target, prop) {
    return Reflect.getOwnPropertyDescriptor(getActiveDatabase(), prop);
  },
});

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(
  helmet({
    // Keep preview iframe & Android WebView embedding working smoothly
    frameguard: false,
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    hsts: isProduction ? { maxAge: 15552000, includeSubDomains: true } : false,
  })
);
app.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(self), payment=()');
  next();
});
app.use(express.json({ limit: '2mb' }));

// Route /demo-api/* to the isolated demo sandbox database and auth realm
app.use((req: Request, res: Response, next: NextFunction) => {
  if (req.url === '/demo-api' || req.url.startsWith('/demo-api/')) {
    req.url = '/api' + req.url.slice('/demo-api'.length);
    res.locals.isDemo = true;
    runWithDbMode('demo', () => next());
    return;
  }
  runWithDbMode('live', () => next());
});

// Static uploaded assets with safe confinement
fs.mkdirSync(UPLOADS_DIR, { recursive: true });
app.get('/uploads/:filename', (req: Request, res: Response) => {
  const safeName = path.basename(String(req.params.filename || ''));
  if (!safeName || !/^[a-zA-Z0-9._-]+$/.test(safeName)) {
    res.status(400).json({ error: 'اسم الملف غير صالح.' });
    return;
  }
  const resolved = path.resolve(UPLOADS_DIR, safeName);
  if (!resolved.startsWith(path.resolve(UPLOADS_DIR) + path.sep) || !fs.existsSync(resolved)) {
    res.status(404).json({ error: 'الملف غير موجود.' });
    return;
  }
  res.sendFile(resolved);
});

const DOWNLOADS_DIR = path.resolve(process.cwd(), 'data', 'downloads');
const ALLOWED_DOWNLOAD_ARCHIVES = new Set([
  'mat3am-masr-customer.zip',
  'mat3am-masr-customer-web.zip',
  'mat3am-masr-customer-android.zip',
  'mat3am-masr-restaurant-android.zip',
  'mat3am-masr-admin-android.zip',
  'mat3am-masr-restaurant.zip',
  'mat3am-masr-admin.zip',
  'mat3am-masr-backend.zip',
  'mat3am-masr-all.zip',
  'mat3am-masr-admin-code.txt',
  'mat3am-masr-customer-code.txt',
  'mat3am-masr-restaurant-code.txt',
  'mat3am-masr-backend-code.txt',
]);

app.get('/downloads', (_req: Request, res: Response) => {
  const items: Array<{ file: string; label: string; group: string; desc: string }> = [
    { file: 'mat3am-masr-all.zip', label: 'المشروع الكامل (كل المشاريع معًا)', group: 'الكل', desc: 'العميل + المطاعم + الأدمن + تطبيق Android + السيرفر + ملفات Supabase' },
    { file: 'mat3am-masr-customer-android.zip', label: 'تطبيق العميل — Android', group: 'تطبيق العميل', desc: 'سورس Android Studio جاهز مع proguard-rules.pro' },
    { file: 'mat3am-masr-customer-web.zip', label: 'واجهة العميل — Web', group: 'تطبيق العميل', desc: 'كود موقع العميل المتوافق مع الهاتف والكمبيوتر' },
    { file: 'mat3am-masr-customer-code.txt', label: 'الكود النصي للعميل (TXT)', group: 'تطبيق العميل', desc: 'كل كود العميل والـ Android في ملف نصي واحد' },
    { file: 'mat3am-masr-restaurant.zip', label: 'منصة إدارة المطاعم — Web', group: 'منصة المطاعم', desc: 'موقع الويب الخاص بالمطاعم (دخول بالكود + زر مفتوح/مغلق)' },
    { file: 'mat3am-masr-restaurant-code.txt', label: 'الكود النصي للمطاعم (TXT)', group: 'منصة المطاعم', desc: 'كل كود منصة المطاعم في ملف نصي واحد' },
    { file: 'mat3am-masr-admin.zip', label: 'لوحة تحكم الأدمن — Web', group: 'لوحة الأدمن', desc: 'موقع الويب المستقل لإدارة المنصة والمطاعم والدفتر المالي' },
    { file: 'mat3am-masr-admin-code.txt', label: 'الكود النصي للأدمن (TXT)', group: 'لوحة الأدمن', desc: 'كل كود لوحة الأدمن في ملف نصي واحد' },
    { file: 'mat3am-masr-backend.zip', label: 'السيرفر المشترك + Supabase + التوثيق', group: 'الخادم وقاعدة البيانات', desc: 'server.ts + shared-backend + ملفات supabase/schema.sql و storage.sql' },
    { file: 'mat3am-masr-backend-code.txt', label: 'الكود النصي للسيرفر و Supabase (TXT)', group: 'الخادم وقاعدة البيانات', desc: 'كل كود الخادم وملفات SQL في ملف نصي واحد' },
  ];

  const fmtSize = (bytes: number) =>
    bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(2)} MB` : `${(bytes / 1024).toFixed(1)} KB`;

  const rows = items
    .map((it) => {
      const fullPath = path.resolve(DOWNLOADS_DIR, it.file);
      if (!fs.existsSync(fullPath)) return '';
      const stat = fs.statSync(fullPath);
      const href = it.file.endsWith('.txt') ? `/downloads/${it.file}?dl=1` : `/downloads/${it.file}`;
      const isAll = it.file === 'mat3am-masr-all.zip';
      return `<div style="background:${isAll ? '#FFFBF7' : '#fff'};border:1px solid ${isAll ? '#B85A14' : '#E4E2DC'};border-radius:16px;padding:16px 20px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;">
        <div style="min-width:220px;flex:1;">
          <div style="font-size:11px;font-weight:700;color:#B85A14;margin-bottom:4px;">${it.group}</div>
          <div style="font-size:15px;font-weight:800;color:#111315;">${it.label}</div>
          <div style="font-size:12px;color:#5B5E63;margin-top:3px;">${it.desc}</div>
          <div style="font-size:11px;color:#6B7280;margin-top:4px;font-family:monospace;direction:ltr;text-align:right;">${it.file} · ${fmtSize(stat.size)}</div>
        </div>
        <a href="${href}" download="${it.file}" style="display:inline-flex;align-items:center;justify-content:center;padding:10px 18px;border-radius:10px;background:${isAll ? '#B85A14' : '#111315'};color:#fff;text-decoration:none;font-weight:700;font-size:13px;white-space:nowrap;">تحميل الآن</a>
      </div>`;
    })
    .join('\n');

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(`<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>مركز تحميل ملفات MAT3AM MASR</title></head>
<body style="margin:0;background:#F6F6F3;font-family:system-ui,-apple-system,'Segoe UI',Tahoma,sans-serif;color:#111315;">
<main style="max-width:860px;margin:0 auto;padding:32px 16px;">
  <h1 style="margin:0 0 6px;font-size:24px;font-weight:900;">مركز تحميل مشاريع MAT3AM MASR | مطاعم مصر</h1>
  <p style="margin:0 0 20px;font-size:14px;color:#5B5E63;line-height:1.7;">اضغط «تحميل الآن» أمام أي مشروع لتنزيل النسخة النظيفة والأحدث مباشرة (خالية من المفاتيح السرية وقاعدة البيانات الخاصة). لو بتفتح من جهاز آخر، يُنصح بتصدير المشروع إلى GitHub من زر GitHub في المحادثة.</p>
  <div style="display:flex;flex-direction:column;gap:12px;">${rows}</div>
  <p style="margin-top:24px;font-size:12px;color:#6B7280;">الروابط الرئيسية: <a href="/" style="color:#B85A14;">تطبيق العميل</a> · <a href="/restaurant" style="color:#B85A14;">منصة المطاعم</a> · <a href="/admin" style="color:#B85A14;">لوحة الأدمن</a></p>
</main></body></html>`);
});

app.get('/downloads/:filename', (req: Request, res: Response) => {
  const safeName = path.basename(String(req.params.filename || ''));
  if (!ALLOWED_DOWNLOAD_ARCHIVES.has(safeName)) {
    res.status(404).json({ error: 'الملف المطلوب غير متاح للتحميل.' });
    return;
  }
  const resolved = path.resolve(DOWNLOADS_DIR, safeName);
  if (!resolved.startsWith(DOWNLOADS_DIR + path.sep) || !fs.existsSync(resolved)) {
    res.status(404).json({ error: 'الملف غير موجود على الخادم.' });
    return;
  }
  if (safeName.endsWith('.txt')) {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    if (req.query.dl === '1') {
      res.download(resolved, safeName);
    } else {
      res.sendFile(resolved);
    }
    return;
  }
  res.setHeader('Content-Type', 'application/zip');
  res.download(resolved, safeName);
});

// Serve src/assets/images and public PWA assets in both dev and prod safely
app.use('/src/assets/images', express.static(path.resolve(__dirname, 'src/assets/images')));
app.use(
  express.static(path.resolve(__dirname, 'public'), {
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('.webmanifest')) {
        res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
      } else if (filePath.endsWith('admin-sw.js')) {
        res.setHeader('Service-Worker-Allowed', '/admin');
        res.setHeader('Cache-Control', 'no-cache');
      } else if (filePath.endsWith('restaurant-sw.js')) {
        res.setHeader('Service-Worker-Allowed', '/restaurant');
        res.setHeader('Cache-Control', 'no-cache');
      }
    },
  })
);

// WebSocket hub — strictly authenticated via single-use short-lived tickets (never raw session tokens in URL)
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

interface SocketMeta {
  ws: WebSocket;
  sessionToken: string;
  userId: string;
  role: UserRole;
  channel: WsChannel;
  mode: 'live' | 'demo';
  restaurantId?: string;
}

const clients = new Set<SocketMeta>();

function closeSocketsForMode(mode: 'live' | 'demo'): void {
  for (const client of Array.from(clients)) {
    if (client.mode === mode) {
      try {
        client.ws.close(4001, 'Session reset');
      } catch {
        // ignore
      }
      clients.delete(client);
    }
  }
}

wss.on('connection', (ws, req) => {
  const url = new URL(req.url || '/ws', `http://localhost:${PORT}`);
  // Reject any attempt to pass raw session tokens via URL query string
  if (url.searchParams.has('token')) {
    ws.close(4001, 'Use single-use ticket');
    return;
  }
  const ticket = url.searchParams.get('ticket');
  const verified = consumeWsTicket(ticket);
  if (!verified) {
    ws.close(4001, 'Unauthorized');
    return;
  }

  const meta: SocketMeta = {
    ws,
    sessionToken: verified.sessionToken,
    userId: verified.userId,
    role: verified.role,
    channel: verified.channel,
    mode: verified.mode,
    restaurantId: verified.restaurantId,
  };
  clients.add(meta);

  ws.send(
    JSON.stringify({
      event: 'ws:connected',
      payload: { channel: meta.channel, mode: meta.mode, time: new Date().toISOString() },
    })
  );

  ws.on('close', () => {
    clients.delete(meta);
  });
  ws.on('error', () => {
    clients.delete(meta);
  });
});

function broadcastEvent(
  event: string,
  payload: unknown,
  scope?: { restaurantId?: string; userId?: string; channels?: WsChannel[]; mode?: SocketMeta['mode'] }
): void {
  const targetMode: SocketMeta['mode'] = scope?.mode || (isDemoMode() ? 'demo' : 'live');
  const isPrivateOrderOrNotification =
    event === 'order:created' || event === 'order:updated' || event === 'notification:created';
  const message = JSON.stringify({ event, payload, at: new Date().toISOString() });

  for (const client of Array.from(clients)) {
    if (client.ws.readyState !== WebSocket.OPEN) {
      clients.delete(client);
      continue;
    }
    if (client.mode !== targetMode) continue;

    // Immediately disconnect sockets whose session expired or was revoked
    if (!getSessionAnyMode(client.sessionToken)) {
      try {
        client.ws.close(4001, 'Session expired');
      } catch {
        // ignore
      }
      clients.delete(client);
      continue;
    }

    if (scope?.channels && !scope.channels.includes(client.channel)) continue;

    if (client.channel === 'admin') {
      client.ws.send(message);
      continue;
    }

    if (client.channel === 'restaurant') {
      if (isPrivateOrderOrNotification) {
        if (!scope?.restaurantId || !client.restaurantId || client.restaurantId !== scope.restaurantId) {
          continue;
        }
      }
      client.ws.send(message);
      continue;
    }

    if (client.channel === 'customer') {
      if (isPrivateOrderOrNotification) {
        if (!scope?.userId || !client.userId || client.userId !== scope.userId) {
          continue;
        }
      }
      client.ws.send(message);
    }
  }
}

function addNotification(entry: Omit<NotificationItem, 'id' | 'read' | 'createdAt'>): NotificationItem {
  const item: NotificationItem = {
    ...entry,
    id: uid('ntf'),
    read: false,
    createdAt: new Date().toISOString(),
  };
  db.notifications.unshift(item);
  if (db.notifications.length > 200) db.notifications = db.notifications.slice(0, 200);
  const channels: WsChannel[] | undefined =
    item.audience === 'all' ? undefined : [item.audience as WsChannel];
  broadcastEvent('notification:created', item, {
    restaurantId: item.restaurantId,
    userId: item.targetUserId,
    channels,
  });
  return item;
}

function addAudit(
  actor: UserRecord | { id: string; name: string; role: UserRole },
  action: string,
  entityType: string,
  entityId: string,
  details: string
): void {
  db.auditLogs.unshift({
    id: uid('aud'),
    actorId: actor.id,
    actorName: actor.name,
    actorRole: actor.role,
    action,
    entityType,
    entityId,
    details,
    createdAt: new Date().toISOString(),
  });
  if (db.auditLogs.length > 300) db.auditLogs = db.auditLogs.slice(0, 300);
}

// Auth middleware
interface AuthedRequest extends Request {
  authUser?: UserRecord;
  authToken?: string;
}

function attachUser(req: AuthedRequest, _res: Response, next: NextFunction): void {
  const token = parseBearerToken(req.headers.authorization);
  if (!token) {
    next();
    return;
  }
  const session = getSessionSafe(token);
  if (!session) {
    next();
    return;
  }
  const user = db.users.find((u) => u.id === session.userId);
  if (user && !user.isRestricted) {
    req.authUser = user;
    req.authToken = token;
  }
  next();
}

import { getSession as getSessionSafe } from './shared-backend/auth.ts';
app.use(attachUser);

function requireAuth(roles?: UserRole[]) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    if (!req.authUser) {
      res.status(401).json({ error: 'يرجى تسجيل الدخول أولاً للمتابعة.' });
      return;
    }
    if (roles && !roles.includes(req.authUser.role)) {
      res.status(403).json({ error: 'ليست لديك الصلاحية لتنفيذ هذا الإجراء.' });
      return;
    }
    next();
  };
}

// Validation & security helpers
const ALLOWED_MIME = new Map<string, string>([
  ['image/jpeg', '.jpg'],
  ['image/png', '.png'],
  ['image/webp', '.webp'],
]);

function detectImageMagicBytes(
  buffer: Buffer
): { mime: 'image/jpeg' | 'image/png' | 'image/webp'; ext: '.jpg' | '.png' | '.webp' } | null {
  if (!buffer || buffer.length < 12) return null;
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mime: 'image/jpeg', ext: '.jpg' };
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { mime: 'image/png', ext: '.png' };
  }
  // WebP: "RIFF"...."WEBP"
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { mime: 'image/webp', ext: '.webp' };
  }
  return null;
}

function isCouponExpired(expiresAt?: string, now = new Date()): boolean {
  if (!expiresAt || !expiresAt.trim()) return true;
  const trimmed = expiresAt.trim();
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
    ? Date.parse(`${trimmed}T23:59:59.999Z`)
    : Date.parse(trimmed);
  if (Number.isNaN(parsed)) return true;
  return now.getTime() > parsed;
}

function createLimiter(windowMs: number, max: number, message: string) {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: message },
  });
}

// Balanced rate limits to stop abuse without blocking normal users or shared NAT IPs
const loginLimiter = createLimiter(
  15 * 60 * 1000,
  25,
  'تم تجاوز الحد المسموح به لمحاولات تسجيل الدخول. يرجى المحاولة بعد قليل.'
);
const registerLimiter = createLimiter(
  60 * 60 * 1000,
  10,
  'تم تجاوز الحد المسموح به لإنشاء الحسابات الجديدة. يرجى المحاولة بعد ساعة.'
);
const claimLimiter = createLimiter(
  15 * 60 * 1000,
  10,
  'تم تجاوز الحد المسموح به لمحاولات التفعيل. يرجى المحاولة بعد ١٥ دقيقة.'
);
const uploadLimiter = createLimiter(
  15 * 60 * 1000,
  30,
  'تم تجاوز الحد المسموح به لرفع الصور مؤقتًا. يرجى المحاولة بعد قليل.'
);
const couponValidateLimiter = createLimiter(
  15 * 60 * 1000,
  40,
  'تم تجاوز الحد المسموح به للتحقق من الكوبونات. يرجى المحاولة بعد قليل.'
);

const uploadMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 6 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (!ALLOWED_MIME.has(file.mimetype)) {
      cb(new Error('صيغة الصورة غير مدعومة. الصيغ المسموحة: JPEG و PNG و WebP فقط.'));
      return;
    }
    cb(null, true);
  },
});

// ============================================================
// DEMO SANDBOX ENDPOINTS (strictly unavailable on live /api/*)
// ============================================================
app.get('/api/demo/info', (_req, res) => {
  if (!isDemoMode()) {
    res.status(404).json({ error: 'غير متاح خارج النسخة التجريبية.' });
    return;
  }
  res.json({
    ok: true,
    mode: 'demo',
    counts: {
      restaurants: db.restaurants.length,
      menuItems: db.menuItems.length,
      orders: db.orders.length,
      coupons: db.coupons.length,
    },
    coupons: db.coupons
      .filter((c) => c.isActive && !isCouponExpired(c.expiresAt))
      .map((c) => ({ code: c.code, title: c.title, minOrder: c.minOrder })),
    accounts: {
      customer: { email: 'customer@demo.mat3ammasr.com', name: 'كريم عبد الرحمن (تجريبي)' },
      restaurant: { email: 'restaurant@demo.mat3ammasr.com', name: 'حرافيش النيل للمشويات' },
      admin: { email: 'admin@demo.mat3ammasr.com', name: 'مدير المنصة (تجريبي)' },
    },
  });
});

app.post('/api/demo/auto-login', (req, res) => {
  if (!isDemoMode()) {
    res.status(404).json({ error: 'غير متاح خارج النسخة التجريبية.' });
    return;
  }
  const roleParam = String(req.body?.role || '');
  const targetUser =
    roleParam === 'admin'
      ? db.users.find((u) => u.role === 'admin')
      : roleParam === 'restaurant'
      ? db.users.find((u) => u.role === 'restaurant_owner')
      : roleParam === 'customer'
      ? db.users.find((u) => u.role === 'customer')
      : undefined;

  if (!targetUser) {
    res.status(400).json({ error: 'نوع الحساب التجريبي غير صالح.' });
    return;
  }
  const token = issueSession(targetUser);
  res.json({ token, user: sanitizeUser(targetUser), mode: 'demo' });
});

app.post('/api/demo/reset', (_req, res) => {
  if (!isDemoMode()) {
    res.status(404).json({ error: 'غير متاح خارج النسخة التجريبية.' });
    return;
  }
  revokeAllDemoSessions();
  const fresh = resetDemoDatabase();
  broadcastEvent('demo:reset', { at: new Date().toISOString() }, { mode: 'demo' });
  closeSocketsForMode('demo');
  res.json({
    ok: true,
    counts: {
      restaurants: fresh.restaurants.length,
      menuItems: fresh.menuItems.length,
      orders: fresh.orders.length,
      coupons: fresh.coupons.length,
    },
  });
});

// ============================================================
// HEALTH & SETUP STATUS
// ============================================================
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    mode: isDemoMode() ? 'demo' : 'live',
    service: isDemoMode() ? 'مطاعم مصر - النسخة التجريبية المعزولة' : 'مطاعم مصر - الخادم المركزي',
    driverSystemEnabled: false,
    electronicPaymentMode: db.paymentConfig.mode,
    electronicPaymentEnabled: db.paymentConfig.electronicEnabled,
  });
});

app.get('/api/auth/setup-status', (_req, res) => {
  const hasAdmin = db.users.some((u) => u.role === 'admin');
  const hasRestaurantOwner = db.users.some((u) => u.role === 'restaurant_owner');
  const adminSetupConfigured = Boolean(getConfiguredAdminEnv());
  res.json({
    hasAdmin,
    hasRestaurantOwner,
    adminEnvOverride: adminSetupConfigured,
    adminSetupConfigured,
  });
});

// ============================================================
// AUTHENTICATION ROUTES
// ============================================================
const registerSchema = z.object({
  name: z.string().min(2).max(80),
  email: z.string().email().max(120),
  phone: z.string().min(8).max(20),
  password: z.string().min(6).max(128),
});

app.post('/api/auth/register', registerLimiter, (req, res) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'يرجى التأكد من صحة الاسم والبريد الإلكتروني ورقم الهاتف وكلمة المرور (٦ أحرف على الأقل).' });
    return;
  }
  const emailLower = parsed.data.email.trim().toLowerCase();
  if (db.users.some((u) => u.email.toLowerCase() === emailLower)) {
    res.status(409).json({ error: 'هذا البريد الإلكتروني مسجل بالفعل.' });
    return;
  }
  const { hash, salt } = hashPassword(parsed.data.password);
  const newUser: UserRecord = {
    id: uid('usr'),
    name: parsed.data.name.trim(),
    email: emailLower,
    phone: parsed.data.phone.trim(),
    role: 'customer',
    passwordHash: hash,
    passwordSalt: salt,
    loyaltyPoints: 120,
    membershipTier: 'برونزي',
    favoriteRestaurantIds: ['rest_nil_grill'],
    addresses: [
      {
        id: uid('addr'),
        label: 'المنزل',
        city: 'القاهرة',
        area: 'المعادي',
        street: 'شارع ٩',
        building: '١٤',
        apartment: '٣',
        isDefault: true,
      },
    ],
    isRestricted: false,
    createdAt: new Date().toISOString(),
  };
  db.users.push(newUser);
  saveDatabase();
  const token = issueSession(newUser);
  res.status(201).json({ token, user: sanitizeUser(newUser) });
});

const claimSchema = z.object({
  name: z.string().min(2).max(80),
  email: z.string().email().max(120),
  phone: z.string().min(8).max(20).optional(),
  password: z.string().min(6).max(128),
  restaurantId: z.string().optional(),
  accessCode: z.string().max(40).optional(),
  adminPasscode: z.string().max(128).optional(),
});

app.post('/api/auth/claim-admin', claimLimiter, (req, res) => {
  if (db.users.some((u) => u.role === 'admin')) {
    res.status(403).json({ error: 'تم إعداد حساب المدير الرئيسي بالفعل. يرجى تسجيل الدخول.' });
    return;
  }
  const configuredAdmin = getConfiguredAdminEnv();
  if (!configuredAdmin) {
    res.status(403).json({
      error: 'تهيئة المدير الرئيسي مغلقة حاليًا. يرجى ضبط ADMIN_EMAIL وADMIN_PASSCODE على السيرفر أولًا.',
    });
    return;
  }
  const parsed = claimSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'يرجى إدخال بيانات المدير بشكل صحيح (كلمة المرور ٦ أحرف على الأقل).' });
    return;
  }
  const submittedPasscode = (parsed.data.adminPasscode || '').trim();
  if (!submittedPasscode) {
    res.status(400).json({ error: 'يرجى إدخال رمز التهيئة الإداري المطلوب.' });
    return;
  }
  const emailLower = parsed.data.email.trim().toLowerCase();
  if (!verifyAdminEnvCredentials(emailLower, submittedPasscode)) {
    res.status(403).json({ error: 'بيانات تهيئة المدير الرئيسي غير مصرح بها.' });
    return;
  }
  if (db.users.some((u) => u.email.toLowerCase() === emailLower)) {
    res.status(409).json({ error: 'هذا البريد الإلكتروني مرتبط بحساب موجود بالفعل.' });
    return;
  }
  const { hash, salt } = hashPassword(parsed.data.password);
  const admin: UserRecord = {
    id: uid('adm'),
    name: parsed.data.name.trim(),
    email: configuredAdmin.email,
    phone: parsed.data.phone?.trim() || '01000000000',
    role: 'admin',
    passwordHash: hash,
    passwordSalt: salt,
    loyaltyPoints: 0,
    membershipTier: 'بلاتيني',
    favoriteRestaurantIds: [],
    addresses: [],
    isRestricted: false,
    createdAt: new Date().toISOString(),
  };
  db.users.push(admin);
  addAudit(admin, 'admin_claimed', 'user', admin.id, 'تم تفعيل حساب المدير الرئيسي الأول بعد التحقق من تصريح السيرفر.');
  saveDatabase();
  const token = issueSession(admin);
  res.status(201).json({ token, user: sanitizeUser(admin) });
});

app.post('/api/auth/claim-restaurant', claimLimiter, (req, res) => {
  const parsed = claimSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'يرجى إدخال بيانات حساب المطعم بشكل صحيح.' });
    return;
  }
  const submittedCode = (parsed.data.accessCode || '').trim().toUpperCase();
  if (submittedCode.length < 4) {
    res.status(400).json({ error: 'يرجى إدخال كود التفعيل الصادر من الإدارة.' });
    return;
  }
  // Automatically identify the restaurant solely from its unique access code (no restaurant selector needed).
  // Compare against every restaurant in constant time to avoid timing leaks.
  let matchedRestaurant: Restaurant | undefined;
  for (const candidate of db.restaurants) {
    const expectedCode = (candidate.accessCode || '').trim().toUpperCase();
    if (expectedCode && safeStringEqual(submittedCode, expectedCode)) {
      matchedRestaurant = candidate;
    }
  }
  if (!matchedRestaurant) {
    res.status(403).json({
      error: 'كود التفعيل غير صحيح. يرجى استلام الكود الخاص بمطعمك من إدارة المنصة.',
    });
    return;
  }
  const restaurant = matchedRestaurant;
  if (restaurant.accessCodeUsed) {
    res.status(403).json({
      error: 'تم استخدام كود التفعيل هذا بالفعل. اطلب من الإدارة إصدار كود جديد أو سجّل الدخول.',
    });
    return;
  }
  const emailLower = parsed.data.email.trim().toLowerCase();
  if (db.users.some((u) => u.email.toLowerCase() === emailLower)) {
    res.status(409).json({ error: 'هذا البريد الإلكتروني مسجل بالفعل. يرجى تسجيل الدخول.' });
    return;
  }
  if (db.users.some((u) => u.role === 'restaurant_owner' && u.restaurantId === restaurant.id)) {
    res.status(403).json({ error: 'تم تفعيل حساب مالك هذا المطعم بالفعل. يرجى تسجيل الدخول.' });
    return;
  }
  const { hash, salt } = hashPassword(parsed.data.password);
  const now = new Date().toISOString();
  const owner: UserRecord = {
    id: uid('own'),
    name: parsed.data.name.trim(),
    email: emailLower,
    phone: parsed.data.phone?.trim() || restaurant.branches[0]?.phone || '01001234561',
    role: 'restaurant_owner',
    restaurantId: restaurant.id,
    permissions: ['orders', 'menu', 'images', 'branches', 'finance', 'employees'],
    passwordHash: hash,
    passwordSalt: salt,
    loyaltyPoints: 0,
    membershipTier: 'برونزي',
    favoriteRestaurantIds: [],
    addresses: [],
    isRestricted: false,
    createdAt: now,
  };
  restaurant.ownerUserId = owner.id;
  restaurant.accessCodeUsed = true;
  restaurant.accessCodeUsedAt = now;
  restaurant.accessCodeUsedByEmail = emailLower;
  db.users.push(owner);
  addAudit(
    owner,
    'restaurant_owner_claimed',
    'restaurant',
    restaurant.id,
    `تم تفعيل حساب مالك المطعم بكود الإدارة: ${restaurant.name}`
  );
  saveDatabase();
  const token = issueSession(owner);
  res.status(201).json({ token, user: sanitizeUser(owner) });
});

const loginSchema = z.object({
  email: z.string().email().max(120),
  password: z.string().min(1).max(128),
  portal: z.enum(['customer', 'restaurant', 'admin']).optional(),
});

app.post('/api/auth/login', loginLimiter, (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'يرجى إدخال البريد الإلكتروني وكلمة المرور.' });
    return;
  }
  const emailLower = parsed.data.email.trim().toLowerCase();
  const user = db.users.find((u) => u.email.toLowerCase() === emailLower);

  // Env ADMIN_PASSCODE override is strictly bound to ADMIN_EMAIL using timingSafeEqual
  if (parsed.data.portal === 'admin' && getConfiguredAdminEnv()) {
    const envVerified = verifyAdminEnvCredentials(emailLower, parsed.data.password);
    if (envVerified) {
      const existingAdmin = db.users.find((u) => u.role === 'admin');
      if (existingAdmin) {
        if (!safeStringEqual(existingAdmin.email.trim().toLowerCase(), emailLower)) {
          res.status(403).json({ error: 'بيانات الدخول غير مصرح بها لحساب المدير الحالي.' });
          return;
        }
        if (existingAdmin.isRestricted) {
          res.status(403).json({ error: 'تم تقييد هذا الحساب. يرجى التواصل مع دعم مطاعم مصر.' });
          return;
        }
        const token = issueSession(existingAdmin);
        res.json({ token, user: sanitizeUser(existingAdmin) });
        return;
      }
      if (user) {
        res.status(409).json({ error: 'هذا البريد الإلكتروني مرتبط بحساب موجود بالفعل.' });
        return;
      }
      const configuredAdmin = getConfiguredAdminEnv()!;
      const { hash, salt } = hashPassword(parsed.data.password);
      const admin: UserRecord = {
        id: uid('adm'),
        name: 'المدير الرئيسي',
        email: configuredAdmin.email,
        phone: '01000000000',
        role: 'admin',
        passwordHash: hash,
        passwordSalt: salt,
        loyaltyPoints: 0,
        membershipTier: 'بلاتيني',
        favoriteRestaurantIds: [],
        addresses: [],
        isRestricted: false,
        createdAt: new Date().toISOString(),
      };
      db.users.push(admin);
      addAudit(admin, 'admin_claimed', 'user', admin.id, 'تم تهيئة حساب المدير الرئيسي الأول عبر متغيرات السيرفر.');
      saveDatabase();
      const token = issueSession(admin);
      res.json({ token, user: sanitizeUser(admin) });
      return;
    }
  }

  if (!user || !verifyPassword(parsed.data.password, user.passwordHash, user.passwordSalt)) {
    res.status(401).json({ error: 'البريد الإلكتروني أو كلمة المرور غير صحيحة.' });
    return;
  }
  if (user.isRestricted) {
    res.status(403).json({ error: 'تم تقييد هذا الحساب. يرجى التواصل مع دعم مطاعم مصر.' });
    return;
  }
  if (parsed.data.portal === 'admin' && user.role !== 'admin') {
    res.status(403).json({ error: 'هذا الحساب غير مخول للدخول إلى لوحة الإدارة الرئيسية.' });
    return;
  }
  if (
    parsed.data.portal === 'restaurant' &&
    !['restaurant_owner', 'restaurant_manager', 'restaurant_staff'].includes(user.role)
  ) {
    res.status(403).json({ error: 'هذا الحساب غير مرتبط ببوابة المطاعم.' });
    return;
  }
  const token = issueSession(user);
  res.json({ token, user: sanitizeUser(user) });
});

app.post('/api/auth/logout', (req: AuthedRequest, res) => {
  revokeSession(req.authToken);
  res.json({ ok: true });
});

app.get('/api/auth/me', requireAuth(), (req: AuthedRequest, res) => {
  res.json({ user: sanitizeUser(req.authUser!) });
});

app.post('/api/ws-ticket', requireAuth(), (req: AuthedRequest, res) => {
  const token = parseBearerToken(req.headers.authorization);
  const issued = token ? issueWsTicket(token) : null;
  if (!issued) {
    res.status(401).json({ error: 'تعذر إصدار تذكرة الاتصال اللحظي. يرجى إعادة تسجيل الدخول.' });
    return;
  }
  res.json(issued);
});

// ============================================================
// PUBLIC CATALOG (CUSTOMER APP)
// ============================================================
app.get('/api/public/home', (req, res) => {
  const area = String(req.query.area || '').trim();
  const activeRestaurants = db.restaurants.filter((r) => {
    if (r.status !== 'active') return false;
    if (!area || area === 'الكل') return true;
    return r.branches.some((b) => b.area === area || b.deliveryAreas.includes(area));
  });

  const featuredItems = db.menuItems.filter(
    (m) => m.isFeatured && m.isAvailable && activeRestaurants.some((r) => r.id === m.restaurantId)
  );

  res.json({
    banners: db.banners.filter((b) => b.isActive).sort((a, b) => a.order - b.order),
    restaurants: activeRestaurants.map(sanitizePublicRestaurant),
    featuredItems,
    categories: db.settings.restaurantCategories,
    foodCategories: db.settings.foodCategories,
    serviceAreas: db.settings.serviceAreas,
    coupons: db.coupons.filter((c) => c.isActive && !isCouponExpired(c.expiresAt)),
    paymentMethods: getAvailableCheckoutPaymentMethods(db.paymentConfig),
    paymentConfigSummary: {
      mode: db.paymentConfig.mode,
      electronicEnabled: db.paymentConfig.electronicEnabled,
      displayLabel: db.paymentConfig.displayLabel,
      unavailableMessage: db.paymentConfig.unavailableMessage,
    },
    serviceFeeAmount: db.settings.serviceFeeAmount,
    reviews: db.reviews.slice(0, 20),
  });
});

app.get('/api/public/restaurants', (req, res) => {
  const search = String(req.query.search || '').trim().toLowerCase();
  const category = String(req.query.category || '').trim();
  const area = String(req.query.area || '').trim();
  const minRating = Number(req.query.minRating || 0);
  const priceTier = String(req.query.priceTier || '').trim();
  const sort = String(req.query.sort || 'rating');

  let list = db.restaurants.filter((r) => r.status === 'active');
  if (category && category !== 'الكل') {
    list = list.filter((r) => r.category === category);
  }
  if (area && area !== 'الكل') {
    list = list.filter((r) => r.branches.some((b) => b.area === area || b.deliveryAreas.includes(area)));
  }
  if (minRating > 0) {
    list = list.filter((r) => r.rating >= minRating);
  }
  if (priceTier && priceTier !== 'الكل') {
    list = list.filter((r) => r.priceTier === priceTier);
  }
  if (search) {
    list = list.filter((r) => {
      const restMatch =
        r.name.toLowerCase().includes(search) ||
        r.category.toLowerCase().includes(search) ||
        r.description.toLowerCase().includes(search) ||
        r.cuisineTags.some((t) => t.toLowerCase().includes(search));
      const itemMatch = db.menuItems.some(
        (m) => m.restaurantId === r.id && (m.name.toLowerCase().includes(search) || m.description.toLowerCase().includes(search))
      );
      return restMatch || itemMatch;
    });
  }

  if (sort === 'delivery') list.sort((a, b) => a.deliveryFee - b.deliveryFee);
  else if (sort === 'time') list.sort((a, b) => a.prepMinutes - b.prepMinutes);
  else if (sort === 'newest') list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  else list.sort((a, b) => b.rating - a.rating);

  res.json({ restaurants: list.map(sanitizePublicRestaurant) });
});

app.get('/api/public/restaurants/:id', (req, res) => {
  const restaurant = db.restaurants.find((r) => r.id === req.params.id && r.status === 'active');
  if (!restaurant) {
    res.status(404).json({ error: 'المطعم غير متاح حاليًا.' });
    return;
  }
  const menuItems = db.menuItems.filter((m) => m.restaurantId === restaurant.id);
  const reviews = db.reviews.filter((rv) => rv.restaurantId === restaurant.id);
  res.json({ restaurant: sanitizePublicRestaurant(restaurant), menuItems, reviews });
});

app.post('/api/public/coupons/validate', couponValidateLimiter, (req, res) => {
  const code = String(req.body?.code || '').trim().toUpperCase();
  const subtotal = Number(req.body?.subtotal || 0);
  const coupon = db.coupons.find((c) => c.code.toUpperCase() === code && c.isActive);
  if (!coupon) {
    res.status(404).json({ error: 'كود الخصم غير صالح أو منتهي الصلاحية.' });
    return;
  }
  if (isCouponExpired(coupon.expiresAt)) {
    res.status(400).json({ error: 'انتهت صلاحية هذا الكوبون.' });
    return;
  }
  if (coupon.usedCount >= coupon.usageLimit) {
    res.status(400).json({ error: 'تم استنفاد الحد الأقصى لاستخدام هذا الكوبون.' });
    return;
  }
  if (subtotal < coupon.minOrder) {
    res.status(400).json({ error: `الحد الأدنى للطلب لتطبيق هذا الكوبون هو ${coupon.minOrder} ج.م.` });
    return;
  }
  const rawDiscount =
    coupon.discountType === 'percentage'
      ? (subtotal * coupon.discountValue) / 100
      : coupon.discountValue;
  const discountAmount = roundMoney(Math.min(rawDiscount, coupon.maxDiscount, subtotal));
  res.json({
    coupon: {
      code: coupon.code,
      title: coupon.title,
      discountAmount,
    },
  });
});

// ============================================================
// CUSTOMER ACCOUNT & ORDERS
// ============================================================
app.post('/api/customer/favorites/:restaurantId', requireAuth(['customer']), (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const restId = String(req.params.restaurantId);
  const exists = user.favoriteRestaurantIds.includes(restId);
  if (exists) {
    user.favoriteRestaurantIds = user.favoriteRestaurantIds.filter((id) => id !== restId);
  } else {
    user.favoriteRestaurantIds.push(restId);
  }
  saveDatabase();
  res.json({ favoriteRestaurantIds: user.favoriteRestaurantIds });
});

const addressSchema = z.object({
  label: z.string().min(1).max(40),
  city: z.string().min(2).max(40),
  area: z.string().min(2).max(60),
  street: z.string().min(2).max(120),
  building: z.string().min(1).max(40),
  apartment: z.string().max(40).optional(),
  notes: z.string().max(200).optional(),
  isDefault: z.boolean().optional(),
});

app.post('/api/customer/addresses', requireAuth(['customer']), (req: AuthedRequest, res) => {
  const parsed = addressSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'يرجى استكمال بيانات العنوان بشكل صحيح.' });
    return;
  }
  const user = req.authUser!;
  if (parsed.data.isDefault) {
    user.addresses.forEach((a) => (a.isDefault = false));
  }
  const addr = {
    id: uid('addr'),
    label: parsed.data.label,
    city: parsed.data.city,
    area: parsed.data.area,
    street: parsed.data.street,
    building: parsed.data.building,
    apartment: parsed.data.apartment,
    notes: parsed.data.notes,
    isDefault: Boolean(parsed.data.isDefault || user.addresses.length === 0),
  };
  user.addresses.push(addr);
  saveDatabase();
  res.status(201).json({ addresses: user.addresses });
});

app.get('/api/customer/orders', requireAuth(['customer']), (req: AuthedRequest, res) => {
  const orders = db.orders
    .filter((o) => o.customerId === req.authUser!.id)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  res.json({ orders });
});

app.get('/api/customer/notifications', requireAuth(['customer']), (req: AuthedRequest, res) => {
  const list = db.notifications.filter(
    (n) => n.audience === 'all' || (n.audience === 'customer' && (!n.targetUserId || n.targetUserId === req.authUser!.id))
  );
  res.json({ notifications: list });
});

const createOrderSchema = z.object({
  restaurantId: z.string().min(1),
  branchId: z.string().min(1),
  fulfillmentType: z.enum(['restaurant_delivery', 'pickup']),
  customerName: z.string().trim().min(2).max(80),
  customerPhone: z.string().trim().min(8).max(20),
  addressId: z.string().optional(),
  customAddress: addressSchema.optional(),
  scheduledFor: z.string().optional(),
  orderNotes: z.string().max(400).optional(),
  paymentMethod: z.enum(['cash_on_delivery', 'pay_at_pickup', 'electronic_coming_soon']),
  couponCode: z.string().max(40).optional(),
  items: z
    .array(
      z.object({
        menuItemId: z.string().min(1),
        quantity: z.number().int().min(1).max(50),
        selectedOptionIds: z.array(z.string()).default([]),
        notes: z.string().max(250).optional(),
      })
    )
    .min(1),
});

app.post('/api/orders', requireAuth(['customer']), (req: AuthedRequest, res) => {
  const parsed = createOrderSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'بيانات الطلب غير مكتملة. يرجى مراجعة السلة.' });
    return;
  }

  const input = parsed.data;
  const paymentCheck = assertPaymentMethodAllowed(input.paymentMethod as PaymentMethod, db.paymentConfig);
  if (!paymentCheck.ok) {
    res.status(400).json({
      error: paymentCheck.message || ELECTRONIC_UNAVAILABLE_MESSAGE,
      code: 'ELECTRONIC_PAYMENT_UNAVAILABLE',
    });
    return;
  }

  const restaurant = db.restaurants.find((r) => r.id === input.restaurantId && r.status === 'active');
  if (!restaurant) {
    res.status(404).json({ error: 'المطعم غير متاح لاستقبال الطلبات حاليًا.' });
    return;
  }
  if (restaurant.acceptingOrders === false) {
    res.status(400).json({ error: 'المطعم مغلق مؤقتًا ولا يستقبل طلبات جديدة حاليًا.' });
    return;
  }

  const branch = restaurant.branches.find((b) => b.id === input.branchId);
  if (!branch || !branch.isOpen) {
    res.status(400).json({ error: 'الفرع المحدد مغلق حاليًا.' });
    return;
  }

  if (input.fulfillmentType === 'restaurant_delivery' && !branch.supportsDelivery) {
    res.status(400).json({ error: 'هذا الفرع لا يدعم التوصيل حاليًا.' });
    return;
  }
  if (input.fulfillmentType === 'pickup' && !branch.supportsPickup) {
    res.status(400).json({ error: 'هذا الفرع لا يدعم الاستلام من الفرع حاليًا.' });
    return;
  }

  // Revalidate menu items, prices, stock, and required customizations on server
  const orderItems: Order['items'] = [];
  let subtotal = 0;

  for (const line of input.items) {
    const menuItem = db.menuItems.find(
      (m) => m.id === line.menuItemId && m.restaurantId === restaurant.id
    );
    if (!menuItem || !menuItem.isAvailable) {
      res.status(400).json({ error: 'أحد الأصناف في السلة غير متاح حاليًا.' });
      return;
    }

    const selectedOptions: Order['items'][number]['selectedOptions'] = [];
    let deltaSum = 0;

    for (const group of menuItem.customizationGroups) {
      const pickedInGroup = group.options.filter(
        (opt) => line.selectedOptionIds.includes(opt.id) && opt.isAvailable
      );
      if (group.required && pickedInGroup.length < Math.max(1, group.minSelect)) {
        res.status(400).json({
          error: `يرجى تحديد الاختيار المطلوب "${group.name}" للصنف "${menuItem.name}".`,
        });
        return;
      }
      if (pickedInGroup.length > group.maxSelect) {
        res.status(400).json({
          error: `تجاوزت الحد الأقصى للاختيارات في "${group.name}".`,
        });
        return;
      }
      for (const opt of pickedInGroup) {
        selectedOptions.push({
          groupId: group.id,
          groupName: group.name,
          optionId: opt.id,
          optionName: opt.name,
          priceDelta: opt.priceDelta,
        });
        deltaSum += opt.priceDelta;
      }
    }

    const unitPrice = roundMoney(menuItem.basePrice + deltaSum);
    const lineTotal = roundMoney(unitPrice * line.quantity);
    subtotal = roundMoney(subtotal + lineTotal);

    orderItems.push({
      id: uid('oi'),
      menuItemId: menuItem.id,
      name: menuItem.name,
      imageUrl: menuItem.imageUrl,
      basePrice: menuItem.basePrice,
      quantity: line.quantity,
      selectedOptions,
      unitPrice,
      lineTotal,
      notes: line.notes,
    });
  }

  if (subtotal < branch.minOrder) {
    res.status(400).json({ error: `الحد الأدنى للطلب من هذا الفرع هو ${branch.minOrder} ج.م.` });
    return;
  }

  // Coupon revalidation (including expiry date check)
  let discountAmount = 0;
  let appliedCouponCode: string | undefined;
  if (input.couponCode && input.couponCode.trim()) {
    const code = input.couponCode.trim().toUpperCase();
    const coupon = db.coupons.find((c) => c.code.toUpperCase() === code && c.isActive);
    if (coupon && isCouponExpired(coupon.expiresAt)) {
      res.status(400).json({ error: 'انتهت صلاحية الكوبون المستخدم. يرجى إزالته أو استخدام كوبون سارٍ.' });
      return;
    }
    if (coupon && coupon.usedCount < coupon.usageLimit && subtotal >= coupon.minOrder) {
      const raw =
        coupon.discountType === 'percentage'
          ? (subtotal * coupon.discountValue) / 100
          : coupon.discountValue;
      discountAmount = roundMoney(Math.min(raw, coupon.maxDiscount, subtotal));
      coupon.usedCount += 1;
      appliedCouponCode = coupon.code;
    }
  }

  // Resolve address
  const customer = req.authUser!;
  let resolvedAddress = customer.addresses.find((a) => a.id === input.addressId);
  if (!resolvedAddress && input.customAddress) {
    resolvedAddress = {
      id: uid('addr'),
      ...input.customAddress,
      isDefault: false,
    };
  }
  if (input.fulfillmentType === 'restaurant_delivery' && !resolvedAddress) {
    res.status(400).json({ error: 'يرجى تحديد عنوان التوصيل.' });
    return;
  }

  const deliveryFee = input.fulfillmentType === 'restaurant_delivery' ? branch.deliveryFee : 0;
  const serviceFee = db.settings.serviceFeeAmount;
  const financials = calculateOrderFinancials({
    subtotal,
    discountAmount,
    deliveryFee,
    serviceFee,
    commissionRate: restaurant.commissionRate,
  });

  const now = new Date().toISOString();
  const loyaltyPointsEarned = Math.max(
    1,
    Math.floor((financials.total / 10) * db.settings.loyaltyPointsPerTenEgp)
  );

  const orderCustomerName = input.customerName.trim();
  const orderCustomerPhone = input.customerPhone.trim();

  const order: Order = {
    id: uid('ord'),
    orderNumber: nextOrderNumber(db),
    customerId: customer.id,
    customerName: orderCustomerName,
    customerPhone: orderCustomerPhone,
    restaurantId: restaurant.id,
    restaurantName: restaurant.name,
    branchId: branch.id,
    branchName: branch.name,
    fulfillmentType: input.fulfillmentType,
    address: input.fulfillmentType === 'restaurant_delivery' ? resolvedAddress : undefined,
    scheduledFor: input.scheduledFor,
    items: orderItems,
    orderNotes: input.orderNotes,
    paymentMethod: input.paymentMethod,
    paymentStatus: 'pending_cod',
    couponCode: appliedCouponCode,
    subtotal,
    discountAmount,
    deliveryFee,
    serviceFee,
    total: financials.total,
    commissionRate: restaurant.commissionRate,
    commissionAmount: financials.commissionAmount,
    restaurantNetAmount: financials.restaurantNetAmount,
    loyaltyPointsEarned,
    status: 'awaiting_confirmation',
    estimatedPrepMinutes: branch.prepMinutes,
    timeline: [
      {
        status: 'received',
        label: ORDER_STATUS_LABELS.received,
        at: now,
        actorRole: 'customer',
        actorName: customer.name,
      },
      {
        status: 'awaiting_confirmation',
        label: ORDER_STATUS_LABELS.awaiting_confirmation,
        at: now,
        actorRole: 'system',
        actorName: 'المنظومة',
      },
    ],
    createdAt: now,
    updatedAt: now,
  };

  // Decrement stock cleanly
  for (const line of order.items) {
    const mi = db.menuItems.find((m) => m.id === line.menuItemId);
    if (mi) mi.stockCount = Math.max(0, mi.stockCount - line.quantity);
  }

  db.orders.unshift(order);

  addNotification({
    audience: 'restaurant',
    restaurantId: restaurant.id,
    title: `طلب جديد رقم ${order.orderNumber}`,
    body: `طلب من ${orderCustomerName} (${orderCustomerPhone}) بقيمة ${order.total} ج.م — ${order.fulfillmentType === 'pickup' ? 'استلام من الفرع' : 'توصيل المطعم'}.`,
    type: 'order',
    orderId: order.id,
  });

  addNotification({
    audience: 'customer',
    targetUserId: customer.id,
    title: `تم استلام طلبك ${order.orderNumber}`,
    body: `طلبك في انتظار تأكيد مطعم ${restaurant.name}.`,
    type: 'order',
    orderId: order.id,
  });

  addAudit(customer, 'order_created', 'order', order.id, `إنشاء الطلب ${order.orderNumber} بقيمة ${order.total} ج.م.`);
  saveDatabase();

  broadcastEvent('order:created', order, { restaurantId: restaurant.id, userId: customer.id });
  res.status(201).json({ order });
});

app.post('/api/orders/:id/cancel', requireAuth(['customer']), (req: AuthedRequest, res) => {
  const order = db.orders.find((o) => o.id === req.params.id && o.customerId === req.authUser!.id);
  if (!order) {
    res.status(404).json({ error: 'الطلب غير موجود.' });
    return;
  }
  if (!['received', 'awaiting_confirmation'].includes(order.status)) {
    res.status(400).json({ error: 'لا يمكن إلغاء الطلب بعد بدء التحضير.' });
    return;
  }
  order.status = 'cancelled';
  order.cancellationReason = String(req.body?.reason || 'إلغاء بناءً على رغبة العميل');
  order.updatedAt = new Date().toISOString();
  order.timeline.push({
    status: 'cancelled',
    label: ORDER_STATUS_LABELS.cancelled,
    at: order.updatedAt,
    actorRole: 'customer',
    actorName: req.authUser!.name,
    note: order.cancellationReason,
  });
  addNotification({
    audience: 'restaurant',
    restaurantId: order.restaurantId,
    title: `إلغاء الطلب ${order.orderNumber}`,
    body: `ألغى العميل الطلب: ${order.cancellationReason}`,
    type: 'order',
    orderId: order.id,
  });
  saveDatabase();
  broadcastEvent('order:updated', order, { restaurantId: order.restaurantId, userId: order.customerId });
  res.json({ order });
});

app.post('/api/customer/reviews', requireAuth(['customer']), (req: AuthedRequest, res) => {
  const schema = z.object({
    restaurantId: z.string().min(1),
    orderId: z.string().optional(),
    rating: z.number().int().min(1).max(5),
    comment: z.string().min(3).max(500),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'يرجى اختيار التقييم وكتابة تعليق واضح.' });
    return;
  }
  const rest = db.restaurants.find((r) => r.id === parsed.data.restaurantId);
  if (!rest) {
    res.status(404).json({ error: 'المطعم غير موجود.' });
    return;
  }
  const review = {
    id: uid('rev'),
    restaurantId: rest.id,
    orderId: parsed.data.orderId,
    customerId: req.authUser!.id,
    customerName: req.authUser!.name,
    rating: parsed.data.rating,
    comment: parsed.data.comment.trim(),
    createdAt: new Date().toISOString(),
  };
  db.reviews.unshift(review);
  const restReviews = db.reviews.filter((r) => r.restaurantId === rest.id);
  const avg = restReviews.reduce((s, r) => s + r.rating, 0) / restReviews.length;
  rest.rating = Math.round(avg * 10) / 10;
  rest.reviewCount += 1;
  saveDatabase();
  res.status(201).json({ review });
});

app.post('/api/customer/complaints', requireAuth(['customer']), (req: AuthedRequest, res) => {
  const schema = z.object({
    orderId: z.string().optional(),
    subject: z.string().min(3).max(120),
    message: z.string().min(5).max(800),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'يرجى كتابة عنوان الشكوى وتفاصيلها.' });
    return;
  }
  const order = parsed.data.orderId ? db.orders.find((o) => o.id === parsed.data.orderId) : undefined;
  const complaint = {
    id: uid('cmp'),
    orderId: order?.id,
    orderNumber: order?.orderNumber,
    customerId: req.authUser!.id,
    customerName: req.authUser!.name,
    restaurantId: order?.restaurantId,
    subject: parsed.data.subject.trim(),
    message: parsed.data.message.trim(),
    status: 'مفتوحة' as const,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  db.complaints.unshift(complaint);
  addNotification({
    audience: 'admin',
    title: 'شكوى عميل جديدة',
    body: `${req.authUser!.name}: ${complaint.subject}`,
    type: 'system',
    orderId: order?.id,
  });
  saveDatabase();
  res.status(201).json({ complaint });
});

// ============================================================
// SHARED IMAGE UPLOAD PIPELINE (JPEG / PNG / WebP)
// ============================================================
app.post(
  '/api/uploads',
  uploadLimiter,
  requireAuth(['restaurant_owner', 'restaurant_manager', 'restaurant_staff', 'admin']),
  (req: AuthedRequest, res: Response) => {
    uploadMiddleware.single('image')(req, res, (err: unknown) => {
      if (err) {
        if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
          res.status(413).json({ error: 'حجم الصورة يتجاوز الحد الأقصى المسموح به (6 ميجابايت).' });
          return;
        }
        const msg = err instanceof Error ? err.message : 'فشل رفع الصورة.';
        res.status(400).json({ error: msg });
        return;
      }
      if (!req.file || !req.file.buffer) {
        res.status(400).json({ error: 'لم يتم اختيار ملف صورة.' });
        return;
      }
      // Verify real binary signature (Magic Bytes) and match declared MIME type
      const detected = detectImageMagicBytes(req.file.buffer);
      if (!detected || detected.mime !== req.file.mimetype) {
        res.status(400).json({
          error: 'محتوى الملف لا يطابق صورة حقيقية صالحة. الصيغ المسموحة: JPEG و PNG و WebP فقط.',
        });
        return;
      }
      const filename = `${uid('img')}${detected.ext}`;
      const resolvedUploadsDir = path.resolve(UPLOADS_DIR);
      const targetPath = path.resolve(resolvedUploadsDir, filename);
      if (!targetPath.startsWith(resolvedUploadsDir + path.sep)) {
        res.status(400).json({ error: 'مسار حفظ الصورة غير صالح.' });
        return;
      }
      fs.writeFileSync(targetPath, req.file.buffer);
      const safeOriginalName = path.basename(String(req.file.originalname || filename)).slice(0, 120);
      const asset = {
        id: uid('asset'),
        url: `/uploads/${filename}`,
        originalName: safeOriginalName,
        mimeType: detected.mime,
        sizeBytes: req.file.buffer.length,
        restaurantId: req.authUser?.restaurantId,
        uploadedBy: req.authUser!.id,
        createdAt: new Date().toISOString(),
      };
      db.uploads.unshift(asset);
      saveDatabase();
      res.status(201).json({ asset });
    });
  }
);

// ============================================================
// RESTAURANT MANAGEMENT PORTAL API (ISOLATED PER RESTAURANT)
// ============================================================
const restaurantRoles: UserRole[] = ['restaurant_owner', 'restaurant_manager', 'restaurant_staff'];

app.get('/api/restaurant/dashboard', requireAuth(restaurantRoles), (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const restId = user.restaurantId;
  const restaurant = db.restaurants.find((r) => r.id === restId);
  if (!restaurant) {
    res.status(404).json({ error: 'لم يتم العثور على المطعم المرتبط بهذا الحساب.' });
    return;
  }

  const orders = db.orders
    .filter((o) => o.restaurantId === restId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const menuItems = db.menuItems.filter((m) => m.restaurantId === restId);
  const employees = db.users
    .filter((u) => u.restaurantId === restId && u.role !== 'customer')
    .map(sanitizeUser);
  const ledger = db.ledger.filter((l) => l.restaurantId === restId);
  const notifications = db.notifications.filter(
    (n) => n.audience === 'restaurant' && n.restaurantId === restId
  );

  const completed = orders.filter((o) => o.status === 'completed');
  const cancelled = orders.filter((o) => o.status === 'cancelled' || o.status === 'rejected');
  const pending = orders.filter((o) => ['received', 'awaiting_confirmation'].includes(o.status));
  const active = orders.filter((o) => ['accepted', 'preparing', 'ready', 'out_for_delivery'].includes(o.status));
  const balance = computeRestaurantBalance(restaurant, orders, ledger);
  const averageOrderValue = completed.length > 0 ? roundMoney(balance.grossSales / completed.length) : 0;

  const canViewFinance = user.role === 'restaurant_owner' || user.permissions?.includes('finance');

  res.json({
    restaurant: sanitizePublicRestaurant(restaurant),
    metrics: {
      totalOrders: orders.length,
      pendingOrders: pending.length,
      activeOrders: active.length,
      completedOrders: completed.length,
      cancelledOrders: cancelled.length,
      grossSales: canViewFinance ? balance.grossSales : 0,
      totalCommissions: canViewFinance ? balance.totalCommissions : 0,
      collectedCommissions: canViewFinance ? balance.collectedCommissions : 0,
      commissionDue: canViewFinance ? balance.commissionDue : 0,
      settlementsPaid: canViewFinance ? balance.settlementsPaid : 0,
      refundsTotal: canViewFinance ? balance.refundsTotal : 0,
      netEarnings: canViewFinance ? balance.netEarnings : 0,
      outstandingBalance: canViewFinance ? balance.settlementRemaining : 0,
      averageOrderValue: canViewFinance ? averageOrderValue : 0,
      lowStockItems: menuItems.filter((m) => m.stockCount <= m.lowStockThreshold).length,
    },
    orders,
    menuItems,
    employees,
    ledger: canViewFinance ? ledger : [],
    notifications,
    foodCategories: db.settings.foodCategories,
    canViewFinance,
  });
});

app.patch('/api/restaurant/profile', requireAuth(['restaurant_owner', 'restaurant_manager']), (req: AuthedRequest, res) => {
  const restaurant = db.restaurants.find((r) => r.id === req.authUser!.restaurantId);
  if (!restaurant) {
    res.status(404).json({ error: 'المطعم غير موجود.' });
    return;
  }
  const { name, description, openingHours, logoUrl, coverUrl, galleryUrls, deliveryFee, minOrder, prepMinutes, acceptingOrders } = req.body || {};
  if (typeof name === 'string' && name.trim().length >= 2) restaurant.name = name.trim();
  if (typeof description === 'string') restaurant.description = description.trim();
  if (typeof openingHours === 'string') restaurant.openingHours = openingHours.trim();
  if (typeof logoUrl === 'string') restaurant.logoUrl = logoUrl;
  if (typeof coverUrl === 'string') restaurant.coverUrl = coverUrl;
  if (Array.isArray(galleryUrls)) restaurant.galleryUrls = galleryUrls.filter((u) => typeof u === 'string').slice(0, 12);
  if (typeof deliveryFee === 'number' && deliveryFee >= 0) restaurant.deliveryFee = deliveryFee;
  if (typeof minOrder === 'number' && minOrder >= 0) restaurant.minOrder = minOrder;
  if (typeof prepMinutes === 'number' && prepMinutes >= 5) restaurant.prepMinutes = prepMinutes;
  if (typeof acceptingOrders === 'boolean') {
    restaurant.acceptingOrders = acceptingOrders;
    addAudit(
      req.authUser!,
      acceptingOrders ? 'restaurant_opened_orders' : 'restaurant_closed_orders',
      'restaurant',
      restaurant.id,
      acceptingOrders
        ? `فتح المطعم استقبال الطلبات: ${restaurant.name}`
        : `أغلق المطعم استقبال الطلبات مؤقتًا: ${restaurant.name}`
    );
  }
  saveDatabase();
  broadcastEvent('catalog:updated', {
    restaurantId: restaurant.id,
    acceptingOrders: restaurant.acceptingOrders !== false,
  });
  res.json({ restaurant: sanitizePublicRestaurant(restaurant) });
});

app.post('/api/restaurant/orders/:id/status', requireAuth(restaurantRoles), (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const order = db.orders.find((o) => o.id === req.params.id && o.restaurantId === user.restaurantId);
  if (!order) {
    res.status(404).json({ error: 'الطلب غير موجود ضمن طلبات مطعمك.' });
    return;
  }
  if (isTerminalStatus(order.status)) {
    res.status(400).json({ error: 'لا يمكن تعديل حالة طلب مكتمل أو ملغي.' });
    return;
  }

  const nextStatus = req.body?.status as OrderStatus;
  const prepMinutes = Number(req.body?.prepMinutes || 0);
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : undefined;

  const allowed: OrderStatus[] = [
    'accepted',
    'preparing',
    'ready',
    'out_for_delivery',
    'completed',
    'rejected',
  ];
  if (!allowed.includes(nextStatus)) {
    res.status(400).json({ error: 'حالة الطلب غير صالحة.' });
    return;
  }
  if (nextStatus === 'rejected' && !reason) {
    res.status(400).json({ error: 'يرجى تحديد سبب رفض الطلب.' });
    return;
  }

  order.status = nextStatus;
  order.updatedAt = new Date().toISOString();
  if (prepMinutes >= 5) order.estimatedPrepMinutes = prepMinutes;
  if (nextStatus === 'rejected') order.rejectionReason = reason;

  if (nextStatus === 'completed') {
    order.paymentStatus = 'paid';
    recordOrderCompletionLedger(db, order, user.name);
    const customer = db.users.find((u) => u.id === order.customerId);
    if (customer) {
      customer.loyaltyPoints += order.loyaltyPointsEarned;
      customer.membershipTier = computeTier(customer.loyaltyPoints);
    }
  }

  order.timeline.push({
    status: nextStatus,
    label: ORDER_STATUS_LABELS[nextStatus],
    at: order.updatedAt,
    actorRole: user.role,
    actorName: user.name,
    note: reason || (prepMinutes >= 5 ? `وقت التجهيز المقدر: ${prepMinutes} دقيقة` : undefined),
  });

  addNotification({
    audience: 'customer',
    targetUserId: order.customerId,
    title: `تحديث الطلب ${order.orderNumber}`,
    body: `${ORDER_STATUS_LABELS[nextStatus]}${reason ? ` — ${reason}` : ''}`,
    type: 'order',
    orderId: order.id,
  });

  addAudit(user, 'order_status_updated', 'order', order.id, `${order.orderNumber} ← ${ORDER_STATUS_LABELS[nextStatus]}`);
  saveDatabase();
  broadcastEvent('order:updated', order, { restaurantId: order.restaurantId, userId: order.customerId });
  res.json({ order });
});

// Menu Management
app.post('/api/restaurant/menu', requireAuth(['restaurant_owner', 'restaurant_manager']), (req: AuthedRequest, res) => {
  const b = req.body || {};
  if (!b.name || typeof b.basePrice !== 'number' || b.basePrice <= 0) {
    res.status(400).json({ error: 'يرجى إدخال اسم الصنف وسعر صحيح.' });
    return;
  }
  const item = {
    id: uid('item'),
    restaurantId: req.authUser!.restaurantId!,
    category: String(b.category || 'أطباق رئيسية'),
    name: String(b.name).trim(),
    description: String(b.description || '').trim(),
    basePrice: roundMoney(b.basePrice),
    imageUrl: String(b.imageUrl || '/src/assets/images/dish_mixed_grill_1797979192110.jpg'),
    galleryUrls: Array.isArray(b.galleryUrls) && b.galleryUrls.length > 0 ? b.galleryUrls : [String(b.imageUrl || '/src/assets/images/dish_mixed_grill_1797979192110.jpg')],
    isAvailable: b.isAvailable !== false,
    isFeatured: Boolean(b.isFeatured),
    stockCount: Number.isFinite(Number(b.stockCount)) ? Number(b.stockCount) : 25,
    lowStockThreshold: Number.isFinite(Number(b.lowStockThreshold)) ? Number(b.lowStockThreshold) : 5,
    prepMinutes: Number.isFinite(Number(b.prepMinutes)) ? Number(b.prepMinutes) : 20,
    calories: Number.isFinite(Number(b.calories)) ? Number(b.calories) : undefined,
    customizationGroups: Array.isArray(b.customizationGroups) ? b.customizationGroups : [],
  };
  db.menuItems.unshift(item);
  saveDatabase();
  broadcastEvent('catalog:updated', { restaurantId: item.restaurantId });
  res.status(201).json({ item });
});

app.put('/api/restaurant/menu/:id', requireAuth(['restaurant_owner', 'restaurant_manager']), (req: AuthedRequest, res) => {
  const item = db.menuItems.find(
    (m) => m.id === req.params.id && m.restaurantId === req.authUser!.restaurantId
  );
  if (!item) {
    res.status(404).json({ error: 'الصنف غير موجود.' });
    return;
  }
  const b = req.body || {};
  if (typeof b.name === 'string' && b.name.trim()) item.name = b.name.trim();
  if (typeof b.description === 'string') item.description = b.description.trim();
  if (typeof b.category === 'string') item.category = b.category.trim();
  if (typeof b.basePrice === 'number' && b.basePrice > 0) item.basePrice = roundMoney(b.basePrice);
  if (typeof b.imageUrl === 'string' && b.imageUrl) item.imageUrl = b.imageUrl;
  if (Array.isArray(b.galleryUrls)) item.galleryUrls = b.galleryUrls;
  if (typeof b.isAvailable === 'boolean') item.isAvailable = b.isAvailable;
  if (typeof b.isFeatured === 'boolean') item.isFeatured = b.isFeatured;
  if (typeof b.stockCount === 'number' && b.stockCount >= 0) item.stockCount = b.stockCount;
  if (typeof b.prepMinutes === 'number' && b.prepMinutes >= 1) item.prepMinutes = b.prepMinutes;
  if (Array.isArray(b.customizationGroups)) item.customizationGroups = b.customizationGroups;
  saveDatabase();
  broadcastEvent('catalog:updated', { restaurantId: item.restaurantId });
  res.json({ item });
});

app.delete('/api/restaurant/menu/:id', requireAuth(['restaurant_owner', 'restaurant_manager']), (req: AuthedRequest, res) => {
  const idx = db.menuItems.findIndex(
    (m) => m.id === req.params.id && m.restaurantId === req.authUser!.restaurantId
  );
  if (idx === -1) {
    res.status(404).json({ error: 'الصنف غير موجود.' });
    return;
  }
  const [removed] = db.menuItems.splice(idx, 1);
  saveDatabase();
  broadcastEvent('catalog:updated', { restaurantId: removed.restaurantId });
  res.json({ ok: true });
});

// Branch Management
app.post('/api/restaurant/branches', requireAuth(['restaurant_owner', 'restaurant_manager']), (req: AuthedRequest, res) => {
  const restaurant = db.restaurants.find((r) => r.id === req.authUser!.restaurantId);
  if (!restaurant) {
    res.status(404).json({ error: 'المطعم غير موجود.' });
    return;
  }
  const b = req.body || {};
  if (!b.name || !b.area || !b.city) {
    res.status(400).json({ error: 'يرجى إدخال اسم الفرع والمدينة والمنطقة.' });
    return;
  }
  const branch = {
    id: uid('br'),
    restaurantId: restaurant.id,
    name: String(b.name).trim(),
    city: String(b.city).trim(),
    area: String(b.area).trim(),
    address: String(b.address || '').trim(),
    phone: String(b.phone || '').trim(),
    openingHours: String(b.openingHours || restaurant.openingHours),
    isOpen: b.isOpen !== false,
    deliveryFee: Number(b.deliveryFee ?? restaurant.deliveryFee),
    minOrder: Number(b.minOrder ?? restaurant.minOrder),
    prepMinutes: Number(b.prepMinutes ?? restaurant.prepMinutes),
    deliveryAreas: Array.isArray(b.deliveryAreas) ? b.deliveryAreas : [String(b.area)],
    supportsPickup: b.supportsPickup !== false,
    supportsDelivery: b.supportsDelivery !== false,
  };
  restaurant.branches.push(branch);
  saveDatabase();
  broadcastEvent('catalog:updated', { restaurantId: restaurant.id });
  res.status(201).json({ branch });
});

app.patch('/api/restaurant/branches/:branchId', requireAuth(['restaurant_owner', 'restaurant_manager']), (req: AuthedRequest, res) => {
  const restaurant = db.restaurants.find((r) => r.id === req.authUser!.restaurantId);
  const branch = restaurant?.branches.find((br) => br.id === req.params.branchId);
  if (!branch) {
    res.status(404).json({ error: 'الفرع غير موجود.' });
    return;
  }
  const b = req.body || {};
  if (typeof b.isOpen === 'boolean') branch.isOpen = b.isOpen;
  if (typeof b.deliveryFee === 'number' && b.deliveryFee >= 0) branch.deliveryFee = b.deliveryFee;
  if (typeof b.minOrder === 'number' && b.minOrder >= 0) branch.minOrder = b.minOrder;
  if (typeof b.prepMinutes === 'number' && b.prepMinutes >= 5) branch.prepMinutes = b.prepMinutes;
  if (Array.isArray(b.deliveryAreas)) branch.deliveryAreas = b.deliveryAreas;
  saveDatabase();
  broadcastEvent('catalog:updated', { restaurantId: restaurant!.id });
  res.json({ branch });
});

// Employee Management
app.post('/api/restaurant/employees', requireAuth(['restaurant_owner']), (req: AuthedRequest, res) => {
  const schema = z.object({
    name: z.string().min(2).max(80),
    email: z.string().email().max(120),
    phone: z.string().min(8).max(20),
    password: z.string().min(6).max(128),
    role: z.enum(['restaurant_manager', 'restaurant_staff']),
    permissions: z.array(z.string()).default(['orders']),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'بيانات الموظف غير مكتملة.' });
    return;
  }
  const emailLower = parsed.data.email.trim().toLowerCase();
  if (db.users.some((u) => u.email.toLowerCase() === emailLower)) {
    res.status(409).json({ error: 'البريد الإلكتروني مسجل بالفعل.' });
    return;
  }
  const { hash, salt } = hashPassword(parsed.data.password);
  const employee: UserRecord = {
    id: uid('emp'),
    name: parsed.data.name.trim(),
    email: emailLower,
    phone: parsed.data.phone.trim(),
    role: parsed.data.role,
    restaurantId: req.authUser!.restaurantId,
    permissions: parsed.data.permissions,
    passwordHash: hash,
    passwordSalt: salt,
    loyaltyPoints: 0,
    membershipTier: 'برونزي',
    favoriteRestaurantIds: [],
    addresses: [],
    isRestricted: false,
    createdAt: new Date().toISOString(),
  };
  db.users.push(employee);
  addAudit(req.authUser!, 'employee_created', 'user', employee.id, `إضافة موظف: ${employee.name} (${employee.role})`);
  saveDatabase();
  res.status(201).json({ employee: sanitizeUser(employee) });
});

// ============================================================
// ADMIN MAIN CONTROL PANEL API
// ============================================================
app.get('/api/admin/dashboard', requireAuth(['admin']), (_req, res) => {
  const totalOrders = db.orders.length;
  const activeOrders = db.orders.filter((o) => !isTerminalStatus(o.status)).length;
  const completedOrders = db.orders.filter((o) => o.status === 'completed');
  const cancelledOrders = db.orders.filter((o) => ['cancelled', 'rejected'].includes(o.status)).length;
  const restaurantBalances = db.restaurants.map((r) => computeRestaurantBalance(r, db.orders, db.ledger));
  const gmv = roundMoney(restaurantBalances.reduce((s, b) => s + b.grossSales, 0));
  const totalCommissions = roundMoney(restaurantBalances.reduce((s, b) => s + b.totalCommissions, 0));
  const collectedCommissions = roundMoney(restaurantBalances.reduce((s, b) => s + b.collectedCommissions, 0));
  const commissionsDue = roundMoney(restaurantBalances.reduce((s, b) => s + b.commissionDue, 0));
  const totalSettlements = roundMoney(restaurantBalances.reduce((s, b) => s + b.settlementsPaid, 0));
  const totalRefunds = roundMoney(restaurantBalances.reduce((s, b) => s + b.refundsTotal, 0));
  const liabilities = roundMoney(restaurantBalances.reduce((s, b) => s + b.settlementRemaining, 0));
  const totalBranches = db.restaurants.reduce((s, r) => s + r.branches.length, 0);

  res.json({
    metrics: {
      totalCustomers: db.users.filter((u) => u.role === 'customer').length,
      totalRestaurants: db.restaurants.length,
      activeRestaurants: db.restaurants.filter((r) => r.status === 'active').length,
      pendingRestaurants: db.restaurants.filter((r) => r.status === 'pending').length,
      totalBranches,
      totalOrders,
      activeOrders,
      completedOrdersCount: completedOrders.length,
      cancelledOrders,
      grossTransactionValue: gmv,
      platformRevenue: totalCommissions,
      totalCommissions,
      collectedCommissions,
      commissionsDue,
      totalSettlements,
      totalRefunds,
      restaurantLiabilities: liabilities,
    },
    restaurantBalances,
    restaurants: db.restaurants,
    customers: db.users.filter((u) => u.role === 'customer').map(sanitizeUser),
    orders: [...db.orders].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    ledger: db.ledger,
    coupons: db.coupons,
    banners: db.banners,
    complaints: db.complaints,
    paymentConfig: db.paymentConfig,
    auditLogs: db.auditLogs.slice(0, 60),
    settings: db.settings,
    notifications: db.notifications.filter((n) => n.audience === 'admin').slice(0, 30),
  });
});

app.patch('/api/admin/restaurants/:id', requireAuth(['admin']), (req: AuthedRequest, res) => {
  const rest = db.restaurants.find((r) => r.id === req.params.id);
  if (!rest) {
    res.status(404).json({ error: 'المطعم غير موجود.' });
    return;
  }
  const b = req.body || {};
  if (['pending', 'active', 'suspended', 'rejected'].includes(b.status)) {
    rest.status = b.status;
  }
  if (typeof b.commissionRate === 'number' && b.commissionRate >= 0 && b.commissionRate <= 40) {
    rest.commissionRate = b.commissionRate;
  }
  if (typeof b.isFeatured === 'boolean') rest.isFeatured = b.isFeatured;
  if (typeof b.isPopular === 'boolean') rest.isPopular = b.isPopular;
  if (typeof b.documentsStatus === 'string') {
    rest.documentsStatus = b.documentsStatus as Restaurant['documentsStatus'];
  }
  addAudit(req.authUser!, 'restaurant_updated', 'restaurant', rest.id, `تحديث ${rest.name} — الحالة: ${rest.status}، العمولة: ${rest.commissionRate}٪`);
  saveDatabase();
  broadcastEvent('catalog:updated', { restaurantId: rest.id });
  res.json({ restaurant: rest });
});

const createRestaurantSchema = z.object({
  name: z.string().trim().min(2, 'اسم المطعم يجب أن يكون حرفين على الأقل.').max(80),
  category: z.string().trim().min(2, 'اختر تصنيف المطعم.').max(50).optional(),
  city: z.string().trim().min(2).max(50).optional(),
  area: z.string().trim().max(60).optional(),
  phone: z.string().trim().max(25).optional(),
  commissionRate: z.number().min(0).max(50).optional(),
});

app.post('/api/admin/restaurants', requireAuth(['admin']), (req: AuthedRequest, res) => {
  const parsed = createRestaurantSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'بيانات المطعم غير مكتملة.' });
    return;
  }
  const { name, category, city, area, phone, commissionRate } = parsed.data;
  const now = new Date().toISOString();
  const id = `rest_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const slugBase = name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  const slug = `${slugBase || 'restaurant'}-${Date.now().toString(36).slice(-4)}`;
  const existingCodes = new Set(
    db.restaurants.map((r) => r.accessCode?.toUpperCase()).filter(Boolean)
  );
  let accessCode = generateRestaurantAccessCode();
  while (existingCodes.has(accessCode)) {
    accessCode = generateRestaurantAccessCode();
  }
  const branchCity = city || 'القاهرة';
  const branchArea = area || branchCity;
  const defaultLogo = 'https://images.unsplash.com/photo-1555396273-367ea4eb4db5?auto=format&fit=crop&w=400&q=80';
  const defaultCover = 'https://images.unsplash.com/photo-1517248135467-4c7edcad34c4?auto=format&fit=crop&w=1200&q=80';
  const newRest: Restaurant = {
    id,
    name,
    slug,
    category: category || 'مأكولات مصرية',
    cuisineTags: [category || 'مأكولات مصرية'],
    description: `مطعم ${name} على منصة مطاعم مصر.`,
    logoUrl: defaultLogo,
    coverUrl: defaultCover,
    galleryUrls: [],
    rating: 5,
    reviewCount: 0,
    priceTier: 'متوسط',
    openingHours: '10:00 ص - 12:00 ص',
    prepMinutes: 30,
    minOrder: 50,
    deliveryFee: 20,
    status: 'pending',
    isFeatured: false,
    isPopular: false,
    isNew: true,
    commissionRate:
      typeof commissionRate === 'number' && !Number.isNaN(commissionRate)
        ? commissionRate
        : db.settings.defaultCommissionRate,
    accessCode,
    accessCodeUsed: false,
    accessCodeIssuedAt: now,
    documentsStatus: 'قيد المراجعة',
    branches: [
      {
        id: `br_${Date.now().toString(36)}`,
        restaurantId: id,
        name: `الفرع الرئيسي - ${branchCity}`,
        city: branchCity,
        area: branchArea,
        address: branchArea,
        phone: phone || '',
        openingHours: '10:00 ص - 12:00 ص',
        isOpen: true,
        deliveryFee: 20,
        minOrder: 50,
        prepMinutes: 30,
        deliveryAreas: [branchArea],
        supportsPickup: true,
        supportsDelivery: true,
      },
    ],
    createdAt: now,
  };
  db.restaurants.unshift(newRest);
  addAudit(
    req.authUser!,
    'restaurant_created',
    'restaurant',
    newRest.id,
    `إضافة مطعم جديد: ${newRest.name} وإصدار كود التفعيل`
  );
  saveDatabase();
  broadcastEvent('catalog:updated', { restaurantId: newRest.id });
  res.status(201).json({ restaurant: newRest });
});

app.post('/api/admin/restaurants/:id/issue-code', requireAuth(['admin']), (req: AuthedRequest, res) => {
  const rest = db.restaurants.find((r) => r.id === req.params.id);
  if (!rest) {
    res.status(404).json({ error: 'المطعم غير موجود.' });
    return;
  }
  const existingCodes = new Set(
    db.restaurants.filter((r) => r.id !== rest.id).map((r) => r.accessCode?.toUpperCase()).filter(Boolean)
  );
  let newCode = generateRestaurantAccessCode();
  while (existingCodes.has(newCode)) {
    newCode = generateRestaurantAccessCode();
  }
  rest.accessCode = newCode;
  rest.accessCodeUsed = false;
  rest.accessCodeIssuedAt = new Date().toISOString();
  rest.accessCodeUsedAt = undefined;
  rest.accessCodeUsedByEmail = undefined;
  addAudit(
    req.authUser!,
    'restaurant_access_code_issued',
    'restaurant',
    rest.id,
    `إصدار كود تفعيل جديد للمطعم ${rest.name}`
  );
  saveDatabase();
  res.json({ restaurant: rest });
});

app.delete('/api/admin/restaurants/:id', requireAuth(['admin']), (req: AuthedRequest, res) => {
  const idx = db.restaurants.findIndex((r) => r.id === req.params.id);
  if (idx === -1) {
    res.status(404).json({ error: 'المطعم غير موجود.' });
    return;
  }
  const [removed] = db.restaurants.splice(idx, 1);

  const prevMenuCount = db.menuItems.length;
  db.menuItems = db.menuItems.filter((item) => item.restaurantId !== removed.id);
  const removedMenuItems = prevMenuCount - db.menuItems.length;

  db.notifications = db.notifications.filter((n) => n.restaurantId !== removed.id);

  const removedUserIds: string[] = [];
  db.users = db.users.filter((u) => {
    if (u.restaurantId === removed.id && u.role !== 'admin') {
      removedUserIds.push(u.id);
      return false;
    }
    if (u.favoriteRestaurantIds?.includes(removed.id)) {
      u.favoriteRestaurantIds = u.favoriteRestaurantIds.filter((fid) => fid !== removed.id);
    }
    return true;
  });
  revokeSessionsForUsers(removedUserIds);

  addAudit(
    req.authUser!,
    'restaurant_deleted',
    'restaurant',
    removed.id,
    `حذف المطعم نهائيًا: ${removed.name} (أصناف محذوفة: ${removedMenuItems}، حسابات مطعم محذوفة: ${removedUserIds.length}) مع الاحتفاظ بسجل الطلبات والقيود المالية`
  );
  saveDatabase();
  broadcastEvent('catalog:updated', { restaurantId: removed.id, deleted: true });
  res.json({
    ok: true,
    deletedId: removed.id,
    deletedName: removed.name,
    removedMenuItems,
    removedUsers: removedUserIds.length,
  });
});

app.patch('/api/admin/customers/:id', requireAuth(['admin']), (req: AuthedRequest, res) => {
  const customer = db.users.find((u) => u.id === req.params.id && u.role === 'customer');
  if (!customer) {
    res.status(404).json({ error: 'العميل غير موجود.' });
    return;
  }
  if (typeof req.body?.isRestricted === 'boolean') {
    customer.isRestricted = req.body.isRestricted;
    addAudit(
      req.authUser!,
      'customer_restriction_changed',
      'user',
      customer.id,
      `${customer.name} — مقيد: ${customer.isRestricted ? 'نعم' : 'لا'}`
    );
    saveDatabase();
  }
  res.json({ customer: sanitizeUser(customer) });
});

app.patch('/api/admin/complaints/:id', requireAuth(['admin']), (req: AuthedRequest, res) => {
  const complaint = db.complaints.find((c) => c.id === req.params.id);
  if (!complaint) {
    res.status(404).json({ error: 'الشكوى غير موجودة.' });
    return;
  }
  if (['مفتوحة', 'قيد المعالجة', 'تم الحل'].includes(req.body?.status)) {
    complaint.status = req.body.status;
  }
  if (typeof req.body?.adminReply === 'string') {
    complaint.adminReply = req.body.adminReply.trim();
  }
  complaint.updatedAt = new Date().toISOString();
  addAudit(req.authUser!, 'complaint_updated', 'complaint', complaint.id, `تحديث الشكوى: ${complaint.status}`);
  saveDatabase();
  res.json({ complaint });
});

app.post('/api/admin/ledger', requireAuth(['admin']), (req: AuthedRequest, res) => {
  const schema = z.object({
    restaurantId: z.string().min(1),
    type: z.enum(['settlement_payout', 'manual_collection', 'refund']),
    amount: z.number().finite().positive().max(10_000_000),
    paymentChannel: z
      .enum(['cash', 'vodafone_cash', 'instapay', 'bank_transfer', 'other'])
      .default('cash'),
    referenceNumber: z.string().max(80).optional(),
    note: z.string().min(3).max(300),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'يرجى إدخال بيانات القيد المالي بشكل صحيح (المبلغ أكبر من صفر والبيان 3 أحرف على الأقل).' });
    return;
  }
  const rest = db.restaurants.find((r) => r.id === parsed.data.restaurantId);
  if (!rest) {
    res.status(404).json({ error: 'المطعم غير موجود.' });
    return;
  }
  const amt = roundMoney(parsed.data.amount);
  const isCollection = parsed.data.type === 'manual_collection';
  const entry: FinancialLedgerEntry = {
    id: uid('led'),
    type: parsed.data.type,
    restaurantId: rest.id,
    restaurantName: rest.name,
    grossAmount: 0,
    commissionAmount: isCollection ? amt : 0,
    netAmount: isCollection ? 0 : amt,
    direction: isCollection ? 'credit' : 'debit',
    paymentChannel: parsed.data.paymentChannel as LedgerPaymentChannel,
    referenceNumber: parsed.data.referenceNumber?.trim() || undefined,
    note: parsed.data.note.trim(),
    recordedBy: req.authUser!.name,
    createdAt: new Date().toISOString(),
  };
  db.ledger.unshift(entry);
  if (entry.type === 'refund') db.paymentConfig.refundsCount += 1;
  addAudit(
    req.authUser!,
    'ledger_recorded',
    'ledger',
    entry.id,
    `${rest.name}: ${entry.type} — ${amt} ج.م (${entry.paymentChannel}) — ${entry.note}`
  );
  saveDatabase();
  broadcastEvent('ledger:updated', { entryId: entry.id, restaurantId: rest.id }, { restaurantId: rest.id });
  res.status(201).json({ entry });
});

app.post('/api/admin/ledger/:id/reverse', requireAuth(['admin']), (req: AuthedRequest, res) => {
  const schema = z.object({
    reason: z.string().min(3).max(240),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'يرجى كتابة سبب الإلغاء (3 أحرف على الأقل).' });
    return;
  }
  const original = db.ledger.find((l) => l.id === req.params.id);
  if (!original) {
    res.status(404).json({ error: 'القيد المالي غير موجود.' });
    return;
  }
  if (original.type === 'order_commission') {
    res.status(400).json({ error: 'لا يمكن إلغاء قيد عمولة طلب مكتمل تلقائيًا. سجّل استردادًا ماليًا مرتبطًا بالطلب بدلًا من ذلك.' });
    return;
  }
  if (original.type === 'reversal') {
    res.status(400).json({ error: 'لا يمكن إلغاء قيد عكسي.' });
    return;
  }
  if (original.reversedAt) {
    res.status(400).json({ error: 'تم إلغاء هذا القيد مسبقًا بقيد عكسي.' });
    return;
  }
  const now = new Date().toISOString();
  const reason = parsed.data.reason.trim();
  original.reversedAt = now;
  original.reversedBy = req.authUser!.name;
  original.reversalReason = reason;
  if (original.type === 'refund' && db.paymentConfig.refundsCount > 0) {
    db.paymentConfig.refundsCount -= 1;
  }
  const amt = original.type === 'manual_collection'
    ? (original.commissionAmount > 0 ? original.commissionAmount : original.netAmount)
    : original.netAmount;
  const reversalEntry: FinancialLedgerEntry = {
    id: uid('led'),
    type: 'reversal',
    restaurantId: original.restaurantId,
    restaurantName: original.restaurantName,
    grossAmount: 0,
    commissionAmount: original.type === 'manual_collection' ? -amt : 0,
    netAmount: original.type === 'manual_collection' ? 0 : -amt,
    direction: original.direction === 'credit' ? 'debit' : 'credit',
    paymentChannel: original.paymentChannel,
    referenceNumber: original.referenceNumber,
    reversedEntryId: original.id,
    note: `قيد عكسي لإلغاء (${original.note}) — السبب: ${reason}`,
    recordedBy: req.authUser!.name,
    createdAt: now,
  };
  db.ledger.unshift(reversalEntry);
  addAudit(
    req.authUser!,
    'ledger_reversed',
    'ledger',
    original.id,
    `${original.restaurantName}: إلغاء قيد بمبلغ ${amt} ج.م — ${reason}`
  );
  saveDatabase();
  broadcastEvent('ledger:updated', { entryId: reversalEntry.id, restaurantId: original.restaurantId }, { restaurantId: original.restaurantId });
  res.status(201).json({ original, reversalEntry });
});

app.post('/api/admin/coupons', requireAuth(['admin']), (req: AuthedRequest, res) => {
  const schema = z.object({
    code: z.string().min(3).max(20),
    title: z.string().min(3).max(100),
    description: z.string().max(240).optional(),
    discountType: z.enum(['percentage', 'fixed']),
    discountValue: z.number().positive(),
    minOrder: z.number().min(0),
    maxDiscount: z.number().positive(),
    usageLimit: z.number().int().positive(),
    expiresAt: z.string().min(4),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'يرجى استكمال بيانات الكوبون بشكل صحيح.' });
    return;
  }
  const expTrimmed = parsed.data.expiresAt.trim();
  const expMs = /^\d{4}-\d{2}-\d{2}$/.test(expTrimmed)
    ? Date.parse(`${expTrimmed}T23:59:59.999Z`)
    : Date.parse(expTrimmed);
  if (Number.isNaN(expMs)) {
    res.status(400).json({ error: 'تاريخ انتهاء صلاحية الكوبون غير صالح.' });
    return;
  }
  const normalizedCode = parsed.data.code.trim().toUpperCase();
  if (db.coupons.some((c) => c.code.toUpperCase() === normalizedCode)) {
    res.status(409).json({ error: 'كود الكوبون مستخدم بالفعل. اختر كودًا آخر.' });
    return;
  }
  const coupon = {
    id: uid('cpn'),
    code: normalizedCode,
    title: parsed.data.title.trim(),
    description: parsed.data.description?.trim() || '',
    discountType: parsed.data.discountType,
    discountValue: parsed.data.discountValue,
    minOrder: parsed.data.minOrder,
    maxDiscount: parsed.data.maxDiscount,
    usageLimit: parsed.data.usageLimit,
    usedCount: 0,
    isActive: true,
    expiresAt: parsed.data.expiresAt,
  };
  db.coupons.unshift(coupon);
  addAudit(req.authUser!, 'coupon_created', 'coupon', coupon.id, `إنشاء كوبون ${coupon.code}`);
  saveDatabase();
  broadcastEvent('catalog:updated', { type: 'coupon' });
  res.status(201).json({ coupon });
});

app.patch('/api/admin/coupons/:id', requireAuth(['admin']), (req: AuthedRequest, res) => {
  const cpn = db.coupons.find((c) => c.id === req.params.id);
  if (!cpn) {
    res.status(404).json({ error: 'الكوبون غير موجود.' });
    return;
  }
  if (typeof req.body?.isActive === 'boolean') cpn.isActive = req.body.isActive;
  addAudit(
    req.authUser!,
    'coupon_toggled',
    'coupon',
    cpn.id,
    `${cpn.code} — نشط: ${cpn.isActive ? 'نعم' : 'لا'}`
  );
  saveDatabase();
  broadcastEvent('catalog:updated', { type: 'coupon' });
  res.json({ coupon: cpn });
});

app.delete('/api/admin/coupons/:id', requireAuth(['admin']), (req: AuthedRequest, res) => {
  const idx = db.coupons.findIndex((c) => c.id === req.params.id);
  if (idx === -1) {
    res.status(404).json({ error: 'الكوبون غير موجود.' });
    return;
  }
  const [removed] = db.coupons.splice(idx, 1);
  addAudit(req.authUser!, 'coupon_deleted', 'coupon', removed.id, `حذف كوبون ${removed.code}`);
  saveDatabase();
  broadcastEvent('catalog:updated', { type: 'coupon' });
  res.json({ deletedId: removed.id });
});

app.patch('/api/admin/payment-config', requireAuth(['admin']), (req: AuthedRequest, res) => {
  const b = req.body || {};
  const allowedModes = ['disabled', 'coming_soon', 'active', 'failure', 'maintenance'];
  if (allowedModes.includes(b.mode)) {
    db.paymentConfig.mode = b.mode;
  }
  if (typeof b.electronicEnabled === 'boolean') {
    // Only allow enabling if at least one provider is marked configured & mode is active
    if (b.electronicEnabled && !db.paymentConfig.providers.some((p) => p.configured)) {
      res.status(400).json({
        error: 'لا يمكن تفعيل الدفع الإلكتروني قبل تهيئة مزوّد دفع واحد على الأقل والتحقق من اتصاله.',
      });
      return;
    }
    db.paymentConfig.electronicEnabled = b.electronicEnabled;
  }
  if (Array.isArray(b.providers)) {
    for (const incoming of b.providers) {
      const target = db.paymentConfig.providers.find((p) => p.key === incoming.key);
      if (target) {
        if (typeof incoming.enabled === 'boolean') target.enabled = incoming.enabled;
        if (typeof incoming.environment === 'string' && ['sandbox', 'production'].includes(incoming.environment)) {
          target.environment = incoming.environment;
        }
      }
    }
  }
  db.paymentConfig.displayLabel =
    db.paymentConfig.electronicEnabled && db.paymentConfig.mode === 'active'
      ? 'الدفع الإلكتروني'
      : 'الدفع الإلكتروني — قريبًا';
  db.paymentConfig.lastUpdatedAt = new Date().toISOString();
  db.paymentConfig.updatedBy = req.authUser!.name;

  addAudit(
    req.authUser!,
    'payment_config_updated',
    'payment_config',
    'global',
    `الوضع: ${db.paymentConfig.mode} — مفعل: ${db.paymentConfig.electronicEnabled ? 'نعم' : 'لا'}`
  );
  saveDatabase();
  broadcastEvent('payment:updated', db.paymentConfig);
  res.json({ paymentConfig: db.paymentConfig });
});

app.patch('/api/admin/settings', requireAuth(['admin']), (req: AuthedRequest, res) => {
  const b = req.body || {};
  if (typeof b.defaultCommissionRate === 'number' && b.defaultCommissionRate >= 0 && b.defaultCommissionRate <= 40) {
    db.settings.defaultCommissionRate = b.defaultCommissionRate;
  }
  if (typeof b.serviceFeeAmount === 'number' && b.serviceFeeAmount >= 0) {
    db.settings.serviceFeeAmount = b.serviceFeeAmount;
  }
  if (typeof b.supportPhone === 'string') db.settings.supportPhone = b.supportPhone.trim();
  if (typeof b.supportEmail === 'string') db.settings.supportEmail = b.supportEmail.trim();
  addAudit(req.authUser!, 'settings_updated', 'settings', 'global', 'تحديث إعدادات المنصة العامة.');
  saveDatabase();
  res.json({ settings: db.settings });
});

// ============================================================
// ADMIN BACKUPS & SAFE RESTORE (LIVE MODE ONLY)
// ============================================================
app.get('/api/admin/backups', requireAuth(['admin']), (_req: AuthedRequest, res) => {
  if (isDemoMode()) {
    res.status(403).json({ error: 'إدارة النسخ الاحتياطية غير متاحة داخل الوضع التجريبي.' });
    return;
  }
  res.json(getBackupStatus());
});

app.post('/api/admin/backups', requireAuth(['admin']), (req: AuthedRequest, res) => {
  if (isDemoMode()) {
    res.status(403).json({ error: 'إنشاء النسخ الاحتياطية غير متاح داخل الوضع التجريبي.' });
    return;
  }
  try {
    const manifest = createBackup('manual');
    addAudit(req.authUser!, 'backup_created', 'backup', manifest.id, `تم إنشاء نسخة احتياطية يدوية (${manifest.counts.orders} طلب).`);
    saveDatabase();
    res.status(201).json({ backup: manifest });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'فشل إنشاء النسخة الاحتياطية.' });
  }
});

app.post('/api/admin/backups/:id/verify', requireAuth(['admin']), (req: AuthedRequest, res) => {
  if (isDemoMode()) {
    res.status(403).json({ error: 'فحص النسخ الاحتياطية غير متاح داخل الوضع التجريبي.' });
    return;
  }
  try {
    const result = verifyBackup(String(req.params.id));
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر فحص النسخة الاحتياطية.' });
  }
});

app.post('/api/admin/backups/:id/restore', requireAuth(['admin']), (req: AuthedRequest, res) => {
  if (isDemoMode()) {
    res.status(403).json({ error: 'استعادة النسخ الاحتياطية غير متاحة داخل الوضع التجريبي.' });
    return;
  }
  const confirmed = req.body?.confirm === true && String(req.body?.confirmationText || '').trim().toUpperCase() === 'RESTORE';
  if (!confirmed) {
    res.status(400).json({
      error: 'لتأكيد الاستعادة وحماية البيانات الحالية، يجب إرسال confirm: true و confirmationText: "RESTORE".',
    });
    return;
  }
  try {
    const result = restoreBackup({ backupId: String(req.params.id), confirm: true });
    reloadLiveDatabaseFromDisk();
    addAudit(
      req.authUser!,
      'backup_restored',
      'backup',
      result.backupId,
      `تمت استعادة نسخة احتياطية بعد حفظ نسخة أمان (${result.preRestoreBackupId || 'بدون'}).`
    );
    saveDatabase();
    broadcastEvent('catalog:updated', { type: 'restore' }, { mode: 'live' });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'فشل استعادة النسخة الاحتياطية.' });
  }
});

// ============================================================
// FRONTEND ROUTING — 3 STRICTLY SEPARATED INDEPENDENT PROJECTS
// ============================================================
async function setupFrontend(): Promise<void> {
  if (!isProduction) {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'custom',
    });
    // HMR is disabled in this environment; prevent @vite/client from opening a dead WebSocket to port 24678
    // while keeping updateStyle/removeStyle/createHotContext intact for Tailwind CSS and ESM modules.
    app.get('/@vite/client', async (_req: Request, res: Response, next: NextFunction) => {
      try {
        const result = await vite.transformRequest('/@vite/client');
        if (!result) {
          next();
          return;
        }
        const patched = result.code
          .replace(
            'transport.connect(createHMRHandler(handleMessage));',
            '/* HMR WebSocket disabled */'
          )
          .replace(
            'else throw new SendBeforeConnectError("send was called before connect");',
            'else return;'
          );
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.send(patched);
      } catch (err) {
        next(err);
      }
    });
    app.use(vite.middlewares);

    const serveIsolatedHtml =
      (htmlFile: string, scriptRewrite?: [string, string]) =>
      async (req: Request, res: Response, next: NextFunction) => {
        try {
          const filePath = path.resolve(__dirname, htmlFile);
          let template = fs.readFileSync(filePath, 'utf-8');
          if (scriptRewrite) {
            template = template.replace(scriptRewrite[0], scriptRewrite[1]);
          }
          let html = await vite.transformIndexHtml(req.originalUrl, template);
          if (htmlFile !== 'index.html' && htmlFile !== 'customer.html') {
            html = html
              .replace(/<link\s+rel=["']manifest["']\s+href=["']\/manifest\.webmanifest["']\s*\/?>/gi, '')
              .replace(/<script\s+id=["']vite-plugin-pwa:register-dev-sw["'][\s\S]*?<\/script>/gi, '');
          }
          res.status(200).set({ 'Content-Type': 'text/html' }).end(html);
        } catch (e) {
          next(e);
        }
      };

    app.get(
      ['/demo/restaurant', '/demo/restaurant/*'],
      serveIsolatedHtml('restaurant-platform/index.html', ['src="/src/main.tsx"', 'src="/restaurant-platform/src/main.tsx"'])
    );
    app.get(
      ['/demo/admin', '/demo/admin/*'],
      serveIsolatedHtml('admin-platform/index.html', ['src="/src/main.tsx"', 'src="/admin-platform/src/main.tsx"'])
    );
    app.get(['/demo/customer', '/demo/customer/*'], serveIsolatedHtml('customer.html'));
    app.get(['/demo', '/demo/'], serveIsolatedHtml('demo.html'));

    app.get(
      ['/restaurant', '/restaurant/*'],
      serveIsolatedHtml('restaurant-platform/index.html', ['src="/src/main.tsx"', 'src="/restaurant-platform/src/main.tsx"'])
    );
    app.get(
      ['/admin', '/admin/*'],
      serveIsolatedHtml('admin-platform/index.html', ['src="/src/main.tsx"', 'src="/admin-platform/src/main.tsx"'])
    );
    app.get(['/customer', '/customer/*'], serveIsolatedHtml('customer.html'));
    app.get(['/', '/index.html'], serveIsolatedHtml('index.html'));
  } else {
    const customerDist = path.resolve(__dirname, 'dist');
    const restaurantDist = path.resolve(__dirname, 'restaurant-platform/dist');
    const adminDist = path.resolve(__dirname, 'admin-platform/dist');

    app.use('/restaurant', express.static(restaurantDist, { redirect: false, index: false }));
    app.get(['/restaurant', '/restaurant/*', '/demo/restaurant', '/demo/restaurant/*'], (_req, res) =>
      res.sendFile(path.join(restaurantDist, 'index.html'))
    );

    app.use('/admin', express.static(adminDist, { redirect: false, index: false }));
    app.get(['/admin', '/admin/*', '/demo/admin', '/demo/admin/*'], (_req, res) =>
      res.sendFile(path.join(adminDist, 'index.html'))
    );

    app.use(
      express.static(customerDist, {
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('.webmanifest')) {
            res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
          } else if (filePath.endsWith('sw.js')) {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      })
    );
    app.get(['/demo', '/demo/'], (_req, res) =>
      res.sendFile(path.join(customerDist, 'demo.html'))
    );
    app.get(['/customer', '/customer/*', '/demo/customer', '/demo/customer/*'], (_req, res) =>
      res.sendFile(path.join(customerDist, 'customer.html'))
    );
    app.get('*', (_req, res) => res.sendFile(path.join(customerDist, 'index.html')));
  }
}

setupFrontend().then(() => {
  loadDatabase();
  startDailyBackupScheduler();
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`MAT3AM MASR shared backend listening on http://localhost:${PORT}`);
    console.log(`- Data directory:        ${DATA_DIR}`);
    console.log(`- Customer (isolated):   http://localhost:${PORT}/`);
    console.log(`- Restaurant (isolated): http://localhost:${PORT}/restaurant`);
    console.log(`- Admin (isolated):      http://localhost:${PORT}/admin`);
    console.log(`- Demo sandbox hub:      http://localhost:${PORT}/demo`);
  });
});
