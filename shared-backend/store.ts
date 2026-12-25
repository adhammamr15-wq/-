import crypto from 'crypto';
import fs from 'fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import path from 'path';
import type {
  DatabaseState,
  FinancialLedgerEntry,
  Order,
  OrderStatus,
  Restaurant,
  UserRecord,
} from './types.ts';
import { ORDER_STATUS_LABELS } from './types.ts';

export const DEFAULT_DATA_DIR = path.resolve(process.cwd(), 'data');
export const DATA_DIR =
  process.env.DATA_DIR && process.env.DATA_DIR.trim().length > 0
    ? path.resolve(process.env.DATA_DIR.trim())
    : DEFAULT_DATA_DIR;
export const DB_FILE = path.join(DATA_DIR, 'mat3am-masr-db.json');
export const DEMO_DB_FILE = path.join(DATA_DIR, 'mat3am-masr-demo-db.json');
export const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
export const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');
export const BACKUPS_DIR = path.join(DATA_DIR, 'backups');
export const BACKUP_LOG_FILE = path.join(BACKUPS_DIR, 'backup-log.json');
export const isCustomDataDir = DATA_DIR !== DEFAULT_DATA_DIR;

export type DbMode = 'live' | 'demo';
const dbModeStorage = new AsyncLocalStorage<DbMode>();

export function isDemoMode(): boolean {
  return dbModeStorage.getStore() === 'demo';
}

export function runWithDbMode<T>(mode: DbMode, fn: () => T): T {
  return dbModeStorage.run(mode, fn);
}

function nowIso(): string {
  return new Date().toISOString();
}

function hoursAgoIso(hours: number): string {
  return new Date(Date.now() - hours * 3600 * 1000).toISOString();
}

export function uid(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(5).toString('hex')}`;
}

const ACCESS_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function generateRestaurantAccessCode(): string {
  const bytes = crypto.randomBytes(8);
  let part1 = '';
  let part2 = '';
  for (let i = 0; i < 4; i++) {
    part1 += ACCESS_CODE_ALPHABET[bytes[i] % ACCESS_CODE_ALPHABET.length];
    part2 += ACCESS_CODE_ALPHABET[bytes[i + 4] % ACCESS_CODE_ALPHABET.length];
  }
  return `MM-${part1}-${part2}`;
}

export function ensureRestaurantAccessCodes(db: DatabaseState): boolean {
  let changed = false;
  const usedCodes = new Set(
    db.restaurants.map((r) => r.accessCode?.toUpperCase()).filter(Boolean) as string[]
  );
  for (const r of db.restaurants) {
    if (!r.accessCode || r.accessCode.trim().length < 4) {
      let code = generateRestaurantAccessCode();
      while (usedCodes.has(code)) {
        code = generateRestaurantAccessCode();
      }
      usedCodes.add(code);
      r.accessCode = code;
      r.accessCodeIssuedAt = r.accessCodeIssuedAt || nowIso();
      if (typeof r.accessCodeUsed !== 'boolean') {
        r.accessCodeUsed = Boolean(
          r.ownerUserId ||
            db.users.some((u) => u.role === 'restaurant_owner' && u.restaurantId === r.id)
        );
      }
      changed = true;
    } else if (typeof r.accessCodeUsed !== 'boolean') {
      r.accessCodeUsed = Boolean(
        r.ownerUserId ||
          db.users.some((u) => u.role === 'restaurant_owner' && u.restaurantId === r.id)
      );
      changed = true;
    }
  }
  return changed;
}

export function computeTier(points: number): UserRecord['membershipTier'] {
  if (points >= 1500) return 'بلاتيني';
  if (points >= 700) return 'ذهبي';
  if (points >= 250) return 'فضي';
  return 'برونزي';
}

const IMG_HERO = '/src/assets/images/hero_cairo_feast_1797979191580.jpg';
const IMG_KOSHARY = '/src/assets/images/dish_koshary_signature_1797979190978.jpg';
const IMG_GRILL = '/src/assets/images/dish_mixed_grill_1797979192110.jpg';
const IMG_SHAWARMA = '/src/assets/images/dish_shawarma_artisan_1797979192949.jpg';
const IMG_KUNAFA = '/src/assets/images/dish_kunafa_pistachio_1797979192879.jpg';
const IMG_SEAFOOD = '/src/assets/images/dish_seafood_alexandria_1797979193155.jpg';

function createInitialState(): DatabaseState {
  const restaurants: Restaurant[] = [
    {
      id: 'rest_nil_grill',
      name: 'حرافيش النيل للمشويات',
      slug: 'harafeesh-nile-grill',
      category: 'مشويات مصرية',
      cuisineTags: ['كفتة فحم', 'كباب', 'طواجن', 'مشويات'],
      description:
        'مشويات مصرية على الفحم الطبيعي بتتبيلة عائلية أصلية منذ عام ١٩٩٨، لحوم بلدي طازجة يوميًا وتوصيل مباشر عبر مناديب المطعم.',
      logoUrl: IMG_GRILL,
      coverUrl: IMG_HERO,
      galleryUrls: [IMG_HERO, IMG_GRILL, IMG_SHAWARMA],
      rating: 4.9,
      reviewCount: 1482,
      priceTier: 'متوسط',
      openingHours: '١٢:٠٠ ظهرًا — ٢:٠٠ صباحًا',
      prepMinutes: 35,
      minOrder: 120,
      deliveryFee: 35,
      status: 'active',
      isFeatured: true,
      isPopular: true,
      isNew: false,
      commissionRate: 12,
      documentsStatus: 'مكتملة',
      createdAt: hoursAgoIso(720),
      branches: [
        {
          id: 'br_ng_maadi',
          restaurantId: 'rest_nil_grill',
          name: 'فرع المعادي — شارع ٩',
          city: 'القاهرة',
          area: 'المعادي',
          address: 'شارع ٩، بجوار مترو المعادي، مبنى ٢٤',
          phone: '01001234561',
          openingHours: '١٢:٠٠ ظهرًا — ٢:٠٠ صباحًا',
          isOpen: true,
          deliveryFee: 35,
          minOrder: 120,
          prepMinutes: 35,
          deliveryAreas: ['المعادي', 'دجلة', 'زهراء المعادي', 'دار السلام'],
          supportsPickup: true,
          supportsDelivery: true,
        },
        {
          id: 'br_ng_tagamoa',
          restaurantId: 'rest_nil_grill',
          name: 'فرع التجمع الخامس',
          city: 'القاهرة الجديدة',
          area: 'التجمع الخامس',
          address: 'شارع التسعين الشمالي، مجمع النيل التجاري',
          phone: '01001234562',
          openingHours: '١:٠٠ ظهرًا — ٢:٣٠ صباحًا',
          isOpen: true,
          deliveryFee: 40,
          minOrder: 150,
          prepMinutes: 40,
          deliveryAreas: ['التجمع الخامس', 'التجمع الأول', 'مدينتي', 'الرحاب'],
          supportsPickup: true,
          supportsDelivery: true,
        },
      ],
    },
    {
      id: 'rest_koshary_zamalek',
      name: 'أصول الكشري — الزمالك',
      slug: 'osool-koshary-zamalek',
      category: 'كشري وأكلات شعبية',
      cuisineTags: ['كشري', 'طواجن مكرونة', 'صلصة حارة'],
      description:
        'كشري مصري فاخر بخلطة الأرز والعدس البلدي، بصل مقرمش ذهبي، ودقة الثوم والخل الطبيعية مع صلصة طماطم مطبوخة ببطء.',
      logoUrl: IMG_KOSHARY,
      coverUrl: IMG_KOSHARY,
      galleryUrls: [IMG_KOSHARY, IMG_HERO],
      rating: 4.8,
      reviewCount: 2340,
      priceTier: 'اقتصادي',
      openingHours: '١٠:٠٠ صباحًا — ١:٠٠ صباحًا',
      prepMinutes: 20,
      minOrder: 60,
      deliveryFee: 20,
      status: 'active',
      isFeatured: true,
      isPopular: true,
      isNew: false,
      commissionRate: 10,
      documentsStatus: 'مكتملة',
      createdAt: hoursAgoIso(1200),
      branches: [
        {
          id: 'br_kz_zamalek',
          restaurantId: 'rest_koshary_zamalek',
          name: 'فرع الزمالك الرئيسي',
          city: 'القاهرة',
          area: 'الزمالك',
          address: 'شارع ٢٦ يوليو، أمام نادي الزمالك',
          phone: '01009988111',
          openingHours: '١٠:٠٠ صباحًا — ١:٠٠ صباحًا',
          isOpen: true,
          deliveryFee: 20,
          minOrder: 60,
          prepMinutes: 20,
          deliveryAreas: ['الزمالك', 'المهندسين', 'الدقي', 'وسط البلد'],
          supportsPickup: true,
          supportsDelivery: true,
        },
      ],
    },
    {
      id: 'rest_shawarma_heliopolis',
      name: 'صاج مصر الجديدة',
      slug: 'saj-heliopolis',
      category: 'شاورما وسندوتشات',
      cuisineTags: ['شاورما فراخ', 'شاورما لحم', 'فتة', 'تومية'],
      description:
        'شاورما مشوية على السيخ بتوابل شرقية أصلية، خبز صاج محمص طازج مع تومية كريمية ومخلل لفت مقرمش.',
      logoUrl: IMG_SHAWARMA,
      coverUrl: IMG_SHAWARMA,
      galleryUrls: [IMG_SHAWARMA, IMG_GRILL],
      rating: 4.7,
      reviewCount: 964,
      priceTier: 'متوسط',
      openingHours: '١١:٠٠ صباحًا — ٣:٠٠ صباحًا',
      prepMinutes: 25,
      minOrder: 90,
      deliveryFee: 25,
      status: 'active',
      isFeatured: true,
      isPopular: true,
      isNew: true,
      commissionRate: 14,
      documentsStatus: 'مكتملة',
      createdAt: hoursAgoIso(240),
      branches: [
        {
          id: 'br_sh_korba',
          restaurantId: 'rest_shawarma_heliopolis',
          name: 'فرع الكوربة',
          city: 'القاهرة',
          area: 'مصر الجديدة',
          address: 'شارع بغداد، الكوربة',
          phone: '01007766554',
          openingHours: '١١:٠٠ صباحًا — ٣:٠٠ صباحًا',
          isOpen: true,
          deliveryFee: 25,
          minOrder: 90,
          prepMinutes: 25,
          deliveryAreas: ['مصر الجديدة', 'مدينة نصر', 'النزهة', 'شيراتون'],
          supportsPickup: true,
          supportsDelivery: true,
        },
      ],
    },
    {
      id: 'rest_bahary_alex',
      name: 'مرسى بحري للمأكولات البحرية',
      slug: 'marsa-bahary-seafood',
      category: 'مأكولات بحرية',
      cuisineTags: ['سمك مشوي', 'جمبري', 'أرز صيادية', 'طواجن'],
      description:
        'صيد يومي طازج من البحر المتوسط على الطريقة الإسكندرانية، سمك قاروص مشوي على الجريل وجمبري متبل بالثوم والأعشاب.',
      logoUrl: IMG_SEAFOOD,
      coverUrl: IMG_SEAFOOD,
      galleryUrls: [IMG_SEAFOOD, IMG_HERO],
      rating: 4.9,
      reviewCount: 615,
      priceTier: 'فاخر',
      openingHours: '١٢:٣٠ ظهرًا — ١٢:٠٠ منتصف الليل',
      prepMinutes: 45,
      minOrder: 200,
      deliveryFee: 45,
      status: 'active',
      isFeatured: true,
      isPopular: false,
      isNew: true,
      commissionRate: 13,
      documentsStatus: 'مكتملة',
      createdAt: hoursAgoIso(180),
      branches: [
        {
          id: 'br_ba_gleem',
          restaurantId: 'rest_bahary_alex',
          name: 'فرع جليم — الكورنيش',
          city: 'الإسكندرية',
          area: 'جليم',
          address: 'طريق الجيش، بجوار شاطئ جليم',
          phone: '01203344551',
          openingHours: '١٢:٣٠ ظهرًا — ١٢:٠٠ منتصف الليل',
          isOpen: true,
          deliveryFee: 45,
          minOrder: 200,
          prepMinutes: 45,
          deliveryAreas: ['جليم', 'سموحة', 'سيدي جابر', 'رشدي', 'ستانلي'],
          supportsPickup: true,
          supportsDelivery: true,
        },
      ],
    },
    {
      id: 'rest_kunafa_diwan',
      name: 'ديوان الكنافة الشرقية',
      slug: 'diwan-kunafa',
      category: 'حلويات شرقية',
      cuisineTags: ['كنافة نابلسية', 'بقلاوة', 'أم علي', 'فستق'],
      description:
        'كنافة طازجة ساخنة بالسمن البلدي والجبنة العكاوي الذائبة وفستق حلبي محمص مع شربات زهر البرتقال المتوازن.',
      logoUrl: IMG_KUNAFA,
      coverUrl: IMG_KUNAFA,
      galleryUrls: [IMG_KUNAFA],
      rating: 4.8,
      reviewCount: 830,
      priceTier: 'متوسط',
      openingHours: '١:٠٠ ظهرًا — ٢:٠٠ صباحًا',
      prepMinutes: 25,
      minOrder: 100,
      deliveryFee: 30,
      status: 'active',
      isFeatured: false,
      isPopular: true,
      isNew: false,
      commissionRate: 15,
      documentsStatus: 'مكتملة',
      createdAt: hoursAgoIso(520),
      branches: [
        {
          id: 'br_kd_dokki',
          restaurantId: 'rest_kunafa_diwan',
          name: 'فرع الدقي',
          city: 'الجيزة',
          area: 'الدقي',
          address: 'شارع مصدق، برج الديوان',
          phone: '01112233448',
          openingHours: '١:٠٠ ظهرًا — ٢:٠٠ صباحًا',
          isOpen: true,
          deliveryFee: 30,
          minOrder: 100,
          prepMinutes: 25,
          deliveryAreas: ['الدقي', 'المهندسين', 'العجوزة', 'الزمالك'],
          supportsPickup: true,
          supportsDelivery: true,
        },
      ],
    },
    {
      id: 'rest_pending_beirut',
      name: 'طواجن المحروسة',
      slug: 'twagen-elmahrousa',
      category: 'طواجن وأكلات بيتي',
      cuisineTags: ['طاجن عكاوي', 'ملوخية', 'حمام محشي'],
      description:
        'مطبخ مصري بيتي متخصص في طواجن الفخار المطهوة ببطء في الفرن البلدي. بانتظار اعتماد إدارة المنصة.',
      logoUrl: IMG_HERO,
      coverUrl: IMG_HERO,
      galleryUrls: [IMG_HERO],
      rating: 4.6,
      reviewCount: 42,
      priceTier: 'متوسط',
      openingHours: '١٢:٠٠ ظهرًا — ١١:٠٠ مساءً',
      prepMinutes: 40,
      minOrder: 130,
      deliveryFee: 30,
      status: 'pending',
      isFeatured: false,
      isPopular: false,
      isNew: true,
      commissionRate: 12,
      documentsStatus: 'قيد المراجعة',
      createdAt: hoursAgoIso(18),
      branches: [
        {
          id: 'br_tm_nasr',
          restaurantId: 'rest_pending_beirut',
          name: 'فرع مدينة نصر',
          city: 'القاهرة',
          area: 'مدينة نصر',
          address: 'شارع عباس العقاد، تقاطع الطيران',
          phone: '01095544332',
          openingHours: '١٢:٠٠ ظهرًا — ١١:٠٠ مساءً',
          isOpen: true,
          deliveryFee: 30,
          minOrder: 130,
          prepMinutes: 40,
          deliveryAreas: ['مدينة نصر', 'مصر الجديدة'],
          supportsPickup: true,
          supportsDelivery: true,
        },
      ],
    },
  ];

  const menuItems = [
    {
      id: 'item_mixed_grill',
      restaurantId: 'rest_nil_grill',
      category: 'أطباق المشويات',
      name: 'صينية مشويات مشكلة على الفحم',
      description:
        'ريش ضاني، كفتة بلدي، وشيش طاووق مشوي على الفحم مع طماطم وبصل مشوي، خبز طازج، طحينة، وبابا غنوج.',
      basePrice: 360,
      imageUrl: IMG_GRILL,
      galleryUrls: [IMG_GRILL, IMG_HERO],
      isAvailable: true,
      isFeatured: true,
      stockCount: 28,
      lowStockThreshold: 5,
      prepMinutes: 35,
      calories: 920,
      customizationGroups: [
        {
          id: 'grp_size_grill',
          name: 'اختر الحجم',
          type: 'single' as const,
          required: true,
          minSelect: 1,
          maxSelect: 1,
          options: [
            { id: 'opt_single', name: 'وجبة فردية (٣٥٠ جم)', priceDelta: 0, isAvailable: true },
            { id: 'opt_double', name: 'وجبة مزدوجة (٧٠٠ جم)', priceDelta: 260, isAvailable: true },
            { id: 'opt_family', name: 'صينية عائلية (١٫٢ كجم)', priceDelta: 520, isAvailable: true },
          ],
        },
        {
          id: 'grp_addons_grill',
          name: 'إضافات اختيارية',
          type: 'multiple' as const,
          required: false,
          minSelect: 0,
          maxSelect: 4,
          options: [
            { id: 'opt_rice', name: 'أرز بسمتي بالخلطة', priceDelta: 45, isAvailable: true },
            { id: 'opt_tahini', name: 'سلطة طحينة إضافية', priceDelta: 25, isAvailable: true },
            { id: 'opt_baba', name: 'بابا غنوج بالرمان', priceDelta: 35, isAvailable: true },
            { id: 'opt_bread', name: 'خبز بلدي ساخن (٣ أرغفة)', priceDelta: 15, isAvailable: true },
          ],
        },
      ],
    },
    {
      id: 'item_kofta_feast',
      restaurantId: 'rest_nil_grill',
      category: 'أطباق المشويات',
      name: 'كفتة حاتي بلدي مع شيش طاووق',
      description: 'أسياخ كفتة لحم بلدي متبلة ببصل مشوي وشيش طاووق طري تقدم مع مخللات وخبز ساخن.',
      basePrice: 245,
      imageUrl: IMG_HERO,
      galleryUrls: [IMG_HERO],
      isAvailable: true,
      isFeatured: true,
      stockCount: 19,
      lowStockThreshold: 5,
      prepMinutes: 25,
      calories: 740,
      customizationGroups: [
        {
          id: 'grp_spice',
          name: 'درجة التتبيلة',
          type: 'single' as const,
          required: true,
          minSelect: 1,
          maxSelect: 1,
          options: [
            { id: 'opt_mild', name: 'عادي', priceDelta: 0, isAvailable: true },
            { id: 'opt_spicy', name: 'حار', priceDelta: 0, isAvailable: true },
          ],
        },
      ],
    },
    {
      id: 'item_koshary_royal',
      restaurantId: 'rest_koshary_zamalek',
      category: 'أطباق الكشري',
      name: 'كشري أصول الملكي',
      description: 'طبقات متوازنة من الأرز والعدس البني والمكرونة والحمص مع صلصة طماطم غنية وبصل مقرمش ودقة ثوم.',
      basePrice: 65,
      imageUrl: IMG_KOSHARY,
      galleryUrls: [IMG_KOSHARY],
      isAvailable: true,
      isFeatured: true,
      stockCount: 95,
      lowStockThreshold: 15,
      prepMinutes: 12,
      calories: 580,
      customizationGroups: [
        {
          id: 'grp_kosh_size',
          name: 'حجم الطبق',
          type: 'single' as const,
          required: true,
          minSelect: 1,
          maxSelect: 1,
          options: [
            { id: 'opt_m', name: 'وسط', priceDelta: 0, isAvailable: true },
            { id: 'opt_l', name: 'كبير', priceDelta: 20, isAvailable: true },
            { id: 'opt_xl', name: 'سوبر عائلي', priceDelta: 55, isAvailable: true },
          ],
        },
        {
          id: 'grp_kosh_extras',
          name: 'إضافات مقرمشة',
          type: 'multiple' as const,
          required: false,
          minSelect: 0,
          maxSelect: 3,
          options: [
            { id: 'opt_onion', name: 'بصل مقرمش زيادة', priceDelta: 15, isAvailable: true },
            { id: 'opt_hummus', name: 'حمص إضافي', priceDelta: 12, isAvailable: true },
            { id: 'opt_shatta', name: 'شطة زيت حارة', priceDelta: 10, isAvailable: true },
          ],
        },
      ],
    },
    {
      id: 'item_shawarma_duo',
      restaurantId: 'rest_shawarma_heliopolis',
      category: 'السندوتشات واللفائف',
      name: 'ثنائي شاورما فراخ ولحم صاج',
      description: 'سندوتش شاورما لحم بلدي وسندوتش شاورما فراخ في خبز صاج محمص مع بطاطس ومخلل لفت وتومية.',
      basePrice: 165,
      imageUrl: IMG_SHAWARMA,
      galleryUrls: [IMG_SHAWARMA],
      isAvailable: true,
      isFeatured: true,
      stockCount: 42,
      lowStockThreshold: 8,
      prepMinutes: 18,
      calories: 690,
      customizationGroups: [
        {
          id: 'grp_shaw_type',
          name: 'اختر النوع',
          type: 'single' as const,
          required: true,
          minSelect: 1,
          maxSelect: 1,
          options: [
            { id: 'opt_mix', name: 'مشكل (لحم + فراخ)', priceDelta: 0, isAvailable: true },
            { id: 'opt_chk', name: 'فراخ فقط', priceDelta: -15, isAvailable: true },
            { id: 'opt_beef', name: 'لحم فقط', priceDelta: 20, isAvailable: true },
          ],
        },
        {
          id: 'grp_shaw_add',
          name: 'إضافات',
          type: 'multiple' as const,
          required: false,
          minSelect: 0,
          maxSelect: 3,
          options: [
            { id: 'opt_toum', name: 'تومية إضافية', priceDelta: 18, isAvailable: true },
            { id: 'opt_fries', name: 'بطاطس بالجبنة', priceDelta: 35, isAvailable: true },
          ],
        },
      ],
    },
    {
      id: 'item_seabass_platter',
      restaurantId: 'rest_bahary_alex',
      category: 'المشويات البحرية',
      name: 'طبق قاروص وجمبري بحري مشوي',
      description: 'سمك قاروص متوسطي مشوي على الجريل مع جمبري متبل، ليمون مشوي، أرز صيادية بالبصل المكرمل، وطحينة.',
      basePrice: 440,
      imageUrl: IMG_SEAFOOD,
      galleryUrls: [IMG_SEAFOOD],
      isAvailable: true,
      isFeatured: true,
      stockCount: 14,
      lowStockThreshold: 4,
      prepMinutes: 40,
      calories: 760,
      customizationGroups: [
        {
          id: 'grp_fish_style',
          name: 'طريقة التحضير',
          type: 'single' as const,
          required: true,
          minSelect: 1,
          maxSelect: 1,
          options: [
            { id: 'opt_oil_lemon', name: 'زيت وليمون إسكندراني', priceDelta: 0, isAvailable: true },
            { id: 'opt_radda', name: 'مشوي بالردة', priceDelta: 0, isAvailable: true },
            { id: 'opt_singary', name: 'سنجاري بالخضار', priceDelta: 30, isAvailable: true },
          ],
        },
      ],
    },
    {
      id: 'item_kunafa_skillet',
      restaurantId: 'rest_kunafa_diwan',
      category: 'الكنافة الساخنة',
      name: 'كنافة فستق بالجبنة الذائبة',
      description: 'صينية كنافة ذهبية مقرمشة محشوة بالجبنة العكاوي الطازجة ومزينة بالفستق الحلبي وشربات زهر البرتقال.',
      basePrice: 145,
      imageUrl: IMG_KUNAFA,
      galleryUrls: [IMG_KUNAFA],
      isAvailable: true,
      isFeatured: true,
      stockCount: 3,
      lowStockThreshold: 5,
      prepMinutes: 20,
      calories: 640,
      customizationGroups: [
        {
          id: 'grp_kun_size',
          name: 'المقاس',
          type: 'single' as const,
          required: true,
          minSelect: 1,
          maxSelect: 1,
          options: [
            { id: 'opt_k_s', name: 'فردي', priceDelta: 0, isAvailable: true },
            { id: 'opt_k_l', name: 'صينية وسط (٤ أفراد)', priceDelta: 175, isAvailable: true },
          ],
        },
        {
          id: 'grp_syrup',
          name: 'مقدار الشربات',
          type: 'single' as const,
          required: false,
          minSelect: 0,
          maxSelect: 1,
          options: [
            { id: 'opt_s_med', name: 'متوازن', priceDelta: 0, isAvailable: true },
            { id: 'opt_s_sep', name: 'الشربات جانبيًا', priceDelta: 0, isAvailable: true },
          ],
        },
      ],
    },
  ];

  const sampleOrders: Order[] = [
    {
      id: 'ord_seed_1001',
      orderNumber: 'MM-1001',
      customerId: 'cust_demo',
      customerName: 'كريم عبد الرحمن',
      customerPhone: '01023456789',
      restaurantId: 'rest_nil_grill',
      restaurantName: 'حرافيش النيل للمشويات',
      branchId: 'br_ng_maadi',
      branchName: 'فرع المعادي — شارع ٩',
      fulfillmentType: 'restaurant_delivery',
      address: {
        id: 'addr_seed_1',
        label: 'المنزل',
        city: 'القاهرة',
        area: 'المعادي',
        street: 'شارع ١٠٥',
        building: 'عمارة ١٨',
        apartment: 'شقة ٥',
        isDefault: true,
      },
      items: [
        {
          id: 'oi_1',
          menuItemId: 'item_mixed_grill',
          name: 'صينية مشويات مشكلة على الفحم',
          imageUrl: IMG_GRILL,
          basePrice: 360,
          quantity: 1,
          selectedOptions: [
            {
              groupId: 'grp_addons_grill',
              groupName: 'إضافات اختيارية',
              optionId: 'opt_rice',
              optionName: 'أرز بسمتي بالخلطة',
              priceDelta: 45,
            },
          ],
          unitPrice: 405,
          lineTotal: 405,
        },
      ],
      paymentMethod: 'cash_on_delivery',
      paymentStatus: 'pending_cod',
      subtotal: 405,
      discountAmount: 0,
      deliveryFee: 35,
      serviceFee: 10,
      total: 450,
      commissionRate: 12,
      commissionAmount: 48.6,
      restaurantNetAmount: 391.4,
      loyaltyPointsEarned: 45,
      status: 'preparing',
      estimatedPrepMinutes: 35,
      timeline: [
        {
          status: 'received',
          label: ORDER_STATUS_LABELS.received,
          at: hoursAgoIso(0.5),
          actorRole: 'customer',
          actorName: 'كريم عبد الرحمن',
        },
        {
          status: 'awaiting_confirmation',
          label: ORDER_STATUS_LABELS.awaiting_confirmation,
          at: hoursAgoIso(0.49),
          actorRole: 'system',
          actorName: 'المنظومة',
        },
        {
          status: 'accepted',
          label: ORDER_STATUS_LABELS.accepted,
          at: hoursAgoIso(0.42),
          actorRole: 'restaurant_owner',
          actorName: 'إدارة حرافيش النيل',
        },
        {
          status: 'preparing',
          label: ORDER_STATUS_LABELS.preparing,
          at: hoursAgoIso(0.35),
          actorRole: 'restaurant_owner',
          actorName: 'إدارة حرافيش النيل',
        },
      ],
      createdAt: hoursAgoIso(0.5),
      updatedAt: hoursAgoIso(0.35),
    },
    {
      id: 'ord_seed_1002',
      orderNumber: 'MM-1002',
      customerId: 'cust_demo_2',
      customerName: 'سلمى حسام',
      customerPhone: '01155443322',
      restaurantId: 'rest_nil_grill',
      restaurantName: 'حرافيش النيل للمشويات',
      branchId: 'br_ng_maadi',
      branchName: 'فرع المعادي — شارع ٩',
      fulfillmentType: 'pickup',
      items: [
        {
          id: 'oi_2',
          menuItemId: 'item_kofta_feast',
          name: 'كفتة حاتي بلدي مع شيش طاووق',
          imageUrl: IMG_HERO,
          basePrice: 245,
          quantity: 2,
          selectedOptions: [],
          unitPrice: 245,
          lineTotal: 490,
        },
      ],
      paymentMethod: 'pay_at_pickup',
      paymentStatus: 'paid',
      couponCode: 'MASR15',
      subtotal: 490,
      discountAmount: 73.5,
      deliveryFee: 0,
      serviceFee: 10,
      total: 426.5,
      commissionRate: 12,
      commissionAmount: 50,
      restaurantNetAmount: 366.5,
      loyaltyPointsEarned: 42,
      status: 'completed',
      estimatedPrepMinutes: 25,
      timeline: [
        {
          status: 'received',
          label: ORDER_STATUS_LABELS.received,
          at: hoursAgoIso(6),
          actorRole: 'customer',
          actorName: 'سلمى حسام',
        },
        {
          status: 'accepted',
          label: ORDER_STATUS_LABELS.accepted,
          at: hoursAgoIso(5.9),
          actorRole: 'restaurant_owner',
          actorName: 'إدارة حرافيش النيل',
        },
        {
          status: 'ready',
          label: ORDER_STATUS_LABELS.ready,
          at: hoursAgoIso(5.5),
          actorRole: 'restaurant_owner',
          actorName: 'إدارة حرافيش النيل',
        },
        {
          status: 'completed',
          label: ORDER_STATUS_LABELS.completed,
          at: hoursAgoIso(5.2),
          actorRole: 'restaurant_owner',
          actorName: 'إدارة حرافيش النيل',
        },
      ],
      createdAt: hoursAgoIso(6),
      updatedAt: hoursAgoIso(5.2),
    },
    {
      id: 'ord_seed_1003',
      orderNumber: 'MM-1003',
      customerId: 'cust_demo_3',
      customerName: 'أحمد طارق',
      customerPhone: '01288776655',
      restaurantId: 'rest_koshary_zamalek',
      restaurantName: 'أصول الكشري — الزمالك',
      branchId: 'br_kz_zamalek',
      branchName: 'فرع الزمالك الرئيسي',
      fulfillmentType: 'restaurant_delivery',
      address: {
        id: 'addr_seed_3',
        label: 'العمل',
        city: 'القاهرة',
        area: 'الزمالك',
        street: 'شارع البرازيل',
        building: '١١',
        isDefault: true,
      },
      items: [
        {
          id: 'oi_3',
          menuItemId: 'item_koshary_royal',
          name: 'كشري أصول الملكي',
          imageUrl: IMG_KOSHARY,
          basePrice: 65,
          quantity: 3,
          selectedOptions: [
            {
              groupId: 'grp_kosh_size',
              groupName: 'حجم الطبق',
              optionId: 'opt_l',
              optionName: 'كبير',
              priceDelta: 20,
            },
          ],
          unitPrice: 85,
          lineTotal: 255,
        },
      ],
      paymentMethod: 'cash_on_delivery',
      paymentStatus: 'paid',
      subtotal: 255,
      discountAmount: 0,
      deliveryFee: 20,
      serviceFee: 10,
      total: 285,
      commissionRate: 10,
      commissionAmount: 25.5,
      restaurantNetAmount: 249.5,
      loyaltyPointsEarned: 28,
      status: 'completed',
      estimatedPrepMinutes: 20,
      timeline: [
        {
          status: 'received',
          label: ORDER_STATUS_LABELS.received,
          at: hoursAgoIso(28),
          actorRole: 'customer',
          actorName: 'أحمد طارق',
        },
        {
          status: 'completed',
          label: ORDER_STATUS_LABELS.completed,
          at: hoursAgoIso(27),
          actorRole: 'restaurant_owner',
          actorName: 'أصول الكشري',
        },
      ],
      createdAt: hoursAgoIso(28),
      updatedAt: hoursAgoIso(27),
    },
    {
      id: 'ord_seed_1004',
      orderNumber: 'MM-1004',
      customerId: 'cust_demo_4',
      customerName: 'نورهان علاء',
      customerPhone: '01066778899',
      restaurantId: 'rest_nil_grill',
      restaurantName: 'حرافيش النيل للمشويات',
      branchId: 'br_ng_maadi',
      branchName: 'فرع المعادي — شارع ٩',
      fulfillmentType: 'restaurant_delivery',
      address: {
        id: 'addr_seed_4',
        label: 'المنزل',
        city: 'القاهرة',
        area: 'دجلة',
        street: 'شارع ٢٣٣',
        building: '٤٢',
        isDefault: true,
      },
      items: [
        {
          id: 'oi_4',
          menuItemId: 'item_mixed_grill',
          name: 'صينية مشويات مشكلة على الفحم',
          imageUrl: IMG_GRILL,
          basePrice: 360,
          quantity: 1,
          selectedOptions: [],
          unitPrice: 360,
          lineTotal: 360,
        },
      ],
      paymentMethod: 'cash_on_delivery',
      paymentStatus: 'pending_cod',
      subtotal: 360,
      discountAmount: 0,
      deliveryFee: 35,
      serviceFee: 10,
      total: 405,
      commissionRate: 12,
      commissionAmount: 43.2,
      restaurantNetAmount: 351.8,
      loyaltyPointsEarned: 40,
      status: 'awaiting_confirmation',
      estimatedPrepMinutes: 35,
      timeline: [
        {
          status: 'received',
          label: ORDER_STATUS_LABELS.received,
          at: hoursAgoIso(0.08),
          actorRole: 'customer',
          actorName: 'نورهان علاء',
        },
        {
          status: 'awaiting_confirmation',
          label: ORDER_STATUS_LABELS.awaiting_confirmation,
          at: hoursAgoIso(0.07),
          actorRole: 'system',
          actorName: 'المنظومة',
        },
      ],
      createdAt: hoursAgoIso(0.08),
      updatedAt: hoursAgoIso(0.07),
    },
  ];

  const ledger: FinancialLedgerEntry[] = [
    {
      id: 'led_1',
      type: 'order_commission',
      restaurantId: 'rest_nil_grill',
      restaurantName: 'حرافيش النيل للمشويات',
      orderId: 'ord_seed_1002',
      orderNumber: 'MM-1002',
      grossAmount: 426.5,
      commissionAmount: 50,
      netAmount: 366.5,
      direction: 'credit',
      note: 'عمولة المنصة عن الطلب المكتمل MM-1002',
      recordedBy: 'النظام المالي',
      createdAt: hoursAgoIso(5.2),
    },
    {
      id: 'led_2',
      type: 'order_commission',
      restaurantId: 'rest_koshary_zamalek',
      restaurantName: 'أصول الكشري — الزمالك',
      orderId: 'ord_seed_1003',
      orderNumber: 'MM-1003',
      grossAmount: 285,
      commissionAmount: 25.5,
      netAmount: 249.5,
      direction: 'credit',
      note: 'عمولة المنصة عن الطلب المكتمل MM-1003',
      recordedBy: 'النظام المالي',
      createdAt: hoursAgoIso(27),
    },
    {
      id: 'led_3',
      type: 'settlement_payout',
      restaurantId: 'rest_nil_grill',
      restaurantName: 'حرافيش النيل للمشويات',
      grossAmount: 1800,
      commissionAmount: 0,
      netAmount: 1800,
      direction: 'debit',
      note: 'تسوية أسبوعية محوّلة لحساب المطعم البنكي',
      recordedBy: 'الإدارة المالية',
      createdAt: hoursAgoIso(48),
    },
  ];

  return {
    users: [],
    restaurants,
    menuItems,
    orders: sampleOrders,
    coupons: [
      {
        id: 'cpn_masr15',
        code: 'MASR15',
        title: 'خصم ١٥٪ على طلبك القادم',
        description: 'يسري على الطلبات بقيمة ١٥٠ ج.م فأكثر بحد أقصى ٨٠ ج.م',
        discountType: 'percentage',
        discountValue: 15,
        minOrder: 150,
        maxDiscount: 80,
        usageLimit: 500,
        usedCount: 112,
        isActive: true,
        expiresAt: '2027-06-30',
      },
      {
        id: 'cpn_first50',
        code: 'FIRST50',
        title: 'خصم ٥٠ ج.م للطلبات الأولى',
        description: 'هدية ترحيبية على أول طلب بقيمة ٢٠٠ ج.م فأكثر',
        discountType: 'fixed',
        discountValue: 50,
        minOrder: 200,
        maxDiscount: 50,
        usageLimit: 1000,
        usedCount: 289,
        isActive: true,
        expiresAt: '2027-12-31',
      },
    ],
    banners: [
      {
        id: 'bnr_1',
        title: 'أشهى أكلات مصر توصلك لحد باب بيتك',
        subtitle: 'مشويات الفحم والكشري البلدي والمأكولات البحرية من أفضل مطاعم مصر مباشرة.',
        ctaText: 'اطلب الآن',
        imageUrl: IMG_HERO,
        targetRestaurantId: 'rest_nil_grill',
        isActive: true,
        order: 1,
      },
      {
        id: 'bnr_2',
        title: 'خصم ١٥٪ بكود MASR15',
        subtitle: 'توصيل مباشر من المطعم أو استلام من الفرع بدون وسطاء.',
        ctaText: 'استكشف العروض',
        imageUrl: IMG_SEAFOOD,
        targetRestaurantId: 'rest_bahary_alex',
        isActive: true,
        order: 2,
      },
    ],
    reviews: [
      {
        id: 'rev_1',
        restaurantId: 'rest_nil_grill',
        customerId: 'cust_demo',
        customerName: 'كريم عبد الرحمن',
        rating: 5,
        comment: 'الكفتة والريش وصلت ساخنة جدًا والتغليف احترافي للغاية.',
        createdAt: hoursAgoIso(18),
      },
      {
        id: 'rev_2',
        restaurantId: 'rest_koshary_zamalek',
        customerId: 'cust_demo_3',
        customerName: 'أحمد طارق',
        rating: 5,
        comment: 'أفضل كشري في الزمالك، الصلصة والدقة مظبوطة جدًا.',
        createdAt: hoursAgoIso(26),
      },
    ],
    complaints: [
      {
        id: 'cmp_1',
        orderId: 'ord_seed_1001',
        orderNumber: 'MM-1001',
        customerId: 'cust_demo',
        customerName: 'كريم عبد الرحمن',
        restaurantId: 'rest_nil_grill',
        subject: 'طلب إضافة صلصة طحينة جانبية',
        message: 'تواصلت لإضافة علبة طحينة إضافية للطلب رقم MM-1001.',
        status: 'قيد المعالجة',
        createdAt: hoursAgoIso(0.3),
        updatedAt: hoursAgoIso(0.2),
      },
    ],
    ledger,
    notifications: [
      {
        id: 'ntf_1',
        audience: 'restaurant',
        restaurantId: 'rest_nil_grill',
        title: 'طلب جديد في انتظار التأكيد',
        body: 'تم استلام الطلب MM-1004 من نورهان علاء بقيمة ٤٠٥ ج.م',
        type: 'order',
        orderId: 'ord_seed_1004',
        read: false,
        createdAt: hoursAgoIso(0.08),
      },
      {
        id: 'ntf_2',
        audience: 'admin',
        title: 'طلب انضمام مطعم جديد',
        body: 'مطعم طواجن المحروسة في انتظار مراجعة المستندات والاعتماد.',
        type: 'system',
        read: false,
        createdAt: hoursAgoIso(18),
      },
    ],
    paymentConfig: {
      mode: 'coming_soon',
      electronicEnabled: false,
      displayLabel: 'الدفع الإلكتروني — قريبًا',
      unavailableMessage: 'الدفع الإلكتروني سيكون متاحًا قريبًا.',
      providers: [
        {
          key: 'paymob',
          name: 'Paymob مصر',
          enabled: false,
          configured: false,
          connectionStatus: 'غير مُهيأ',
          environment: 'sandbox',
        },
        {
          key: 'fawry',
          name: 'فوري Fawry',
          enabled: false,
          configured: false,
          connectionStatus: 'غير مُهيأ',
          environment: 'sandbox',
        },
        {
          key: 'visa_mastercard',
          name: 'بطاقات فيزا وماستركارد',
          enabled: false,
          configured: false,
          connectionStatus: 'غير مُهيأ',
          environment: 'sandbox',
        },
        {
          key: 'egyptian_wallets',
          name: 'المحافظ الإلكترونية المصرية',
          enabled: false,
          configured: false,
          connectionStatus: 'غير مُهيأ',
          environment: 'sandbox',
        },
      ],
      failedTransactionsCount: 0,
      refundsCount: 0,
      lastUpdatedAt: nowIso(),
      updatedBy: 'تهيئة النظام',
    },
    auditLogs: [
      {
        id: 'aud_1',
        actorId: 'system',
        actorName: 'النظام الرئيسي',
        actorRole: 'admin',
        action: 'system_boot',
        entityType: 'platform',
        entityId: 'mat3am_masr',
        details: 'تمت تهيئة قاعدة البيانات المركزية مع وضع الدفع الإلكتروني قريبًا وبدون نظام سائقين.',
        createdAt: nowIso(),
      },
    ],
    settings: {
      platformName: 'مطاعم مصر',
      supportPhone: '19842',
      supportEmail: 'support@mat3ammasr.com',
      defaultCommissionRate: 12,
      serviceFeeAmount: 10,
      serviceAreas: [
        'أسوان',
        'كوم أمبو',
        'إدفو',
        'الأقصر',
        'إسنا',
        'قنا',
        'نجع حمادي',
        'القاهرة',
        'الإسكندرية',
      ],
      restaurantCategories: [
        'مشويات مصرية',
        'كشري وأكلات شعبية',
        'شاورما وسندوتشات',
        'مأكولات بحرية',
        'حلويات شرقية',
        'طواجن وأكلات بيتي',
      ],
      foodCategories: [
        'أطباق المشويات',
        'أطباق الكشري',
        'السندوتشات واللفائف',
        'المشويات البحرية',
        'الكنافة الساخنة',
        'المقبلات والسلطات',
        'المشروبات',
      ],
      loyaltyPointsPerTenEgp: 1,
    },
    uploads: [],
  };
}

let dbState: DatabaseState | null = null;
let demoDbState: DatabaseState | null = null;

function hashDemoPassword(password: string): { hash: string; salt: string } {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { hash, salt };
}

function createDemoInitialState(): DatabaseState {
  const state = createInitialState();
  const demoPwd = hashDemoPassword('demo1234');
  const now = nowIso();

  const demoCustomer: UserRecord = {
    id: 'cust_demo',
    name: 'كريم عبد الرحمن (تجريبي)',
    email: 'customer@demo.mat3ammasr.com',
    phone: '01023456789',
    role: 'customer',
    passwordHash: demoPwd.hash,
    passwordSalt: demoPwd.salt,
    loyaltyPoints: 340,
    membershipTier: computeTier(340),
    favoriteRestaurantIds: ['rest_nil_grill', 'rest_koshary_zamalek'],
    addresses: [
      {
        id: 'addr_demo_1',
        label: 'المنزل',
        city: 'أسوان',
        area: 'وسط البلد',
        street: 'كورنيش النيل',
        building: '١٤',
        apartment: 'شقة ٤',
        isDefault: true,
      },
      {
        id: 'addr_demo_2',
        label: 'العمل',
        city: 'القاهرة',
        area: 'المعادي',
        street: 'شارع ٩',
        building: '٢٤',
        isDefault: false,
      },
    ],
    isRestricted: false,
    createdAt: now,
  };

  const demoOwner: UserRecord = {
    id: 'owner_demo',
    name: 'إدارة حرافيش النيل (تجريبي)',
    email: 'restaurant@demo.mat3ammasr.com',
    phone: '01001234561',
    role: 'restaurant_owner',
    restaurantId: 'rest_nil_grill',
    passwordHash: demoPwd.hash,
    passwordSalt: demoPwd.salt,
    loyaltyPoints: 0,
    membershipTier: 'برونزي',
    favoriteRestaurantIds: [],
    addresses: [],
    isRestricted: false,
    createdAt: now,
  };

  const demoAdmin: UserRecord = {
    id: 'admin_demo',
    name: 'مدير المنصة (تجريبي)',
    email: 'admin@demo.mat3ammasr.com',
    phone: '19842',
    role: 'admin',
    passwordHash: demoPwd.hash,
    passwordSalt: demoPwd.salt,
    loyaltyPoints: 0,
    membershipTier: 'بلاتيني',
    favoriteRestaurantIds: [],
    addresses: [],
    isRestricted: false,
    createdAt: now,
  };

  state.users = [demoCustomer, demoOwner, demoAdmin];

  const nilGrill = state.restaurants.find((r) => r.id === 'rest_nil_grill');
  if (nilGrill) {
    nilGrill.ownerUserId = demoOwner.id;
    nilGrill.accessCodeUsed = true;
    nilGrill.accessCodeUsedAt = now;
    nilGrill.accessCodeUsedByEmail = demoOwner.email;
  }

  state.settings.platformName = 'مطاعم مصر (تجريبي)';
  state.auditLogs.unshift({
    id: uid('aud'),
    actorId: 'system',
    actorName: 'بيئة التجربة',
    actorRole: 'admin',
    action: 'demo_init',
    entityType: 'platform',
    entityId: 'demo_sandbox',
    details: 'تم إنشاء قاعدة بيانات تجريبية معزولة بالكامل عن النسخة الأساسية.',
    createdAt: now,
  });

  ensureRestaurantAccessCodes(state);
  return state;
}

export function ensureStorageDirs(): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  fs.mkdirSync(BACKUPS_DIR, { recursive: true });
}

function ensureDirs(): void {
  ensureStorageDirs();
}

export function writeFileAtomic(filePath: string, content: string, mode?: number): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpFile = `${filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const fd = fs.openSync(tmpFile, 'w', mode);
  try {
    fs.writeFileSync(fd, content, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpFile, filePath);
}

function writeJsonAtomic(filePath: string, data: DatabaseState): void {
  writeFileAtomic(filePath, JSON.stringify(data, null, 2));
}

export function reloadLiveDatabaseFromDisk(): DatabaseState {
  dbState = null;
  return loadDatabase();
}

export function loadDatabase(): DatabaseState {
  ensureDirs();
  if (dbState) return dbState;
  if (fs.existsSync(DB_FILE)) {
    const raw = fs.readFileSync(DB_FILE, 'utf8');
    let parsed: DatabaseState;
    try {
      parsed = JSON.parse(raw) as DatabaseState;
    } catch (err) {
      throw new Error(
        `تعذر قراءة ملف قاعدة البيانات (${DB_FILE}). تم إيقاف الكتابة لحماية البيانات الحالية من الاستبدال: ${err instanceof Error ? err.message : 'JSON غير صالح'}`
      );
    }
    if (!parsed || !Array.isArray(parsed.users) || !Array.isArray(parsed.restaurants) || !Array.isArray(parsed.orders)) {
      throw new Error(`بنية قاعدة البيانات (${DB_FILE}) غير مكتملة. تم إيقاف التحميل لحماية البيانات.`);
    }
    dbState = parsed;
    if (ensureRestaurantAccessCodes(dbState)) {
      writeJsonAtomic(DB_FILE, dbState);
    }
    return dbState;
  }

  // Guard against accidentally initializing an empty DB in a custom DATA_DIR beside an existing real DB
  const defaultDbFile = path.join(DEFAULT_DATA_DIR, 'mat3am-masr-db.json');
  if (isCustomDataDir && fs.existsSync(defaultDbFile)) {
    const allowFresh = process.env.ALLOW_FRESH_DATA_DIR === 'true';
    if (!allowFresh) {
      throw new Error(
        `تم تحديد DATA_DIR جديد (${DATA_DIR}) ولا يحتوي على mat3am-masr-db.json بينما توجد قاعدة بيانات في المسار الافتراضي. انسخ بياناتك أولًا أو اضبط ALLOW_FRESH_DATA_DIR=true للبدء بقاعدة جديدة.`
      );
    }
  }

  dbState = createInitialState();
  ensureRestaurantAccessCodes(dbState);
  writeJsonAtomic(DB_FILE, dbState);
  return dbState;
}

export function loadDemoDatabase(): DatabaseState {
  ensureDirs();
  if (demoDbState) return demoDbState;
  if (fs.existsSync(DEMO_DB_FILE)) {
    try {
      const raw = fs.readFileSync(DEMO_DB_FILE, 'utf8');
      demoDbState = JSON.parse(raw) as DatabaseState;
      if (ensureRestaurantAccessCodes(demoDbState)) {
        writeJsonAtomic(DEMO_DB_FILE, demoDbState);
      }
      return demoDbState;
    } catch {
      // Fallback to fresh demo state if corrupted
    }
  }
  demoDbState = createDemoInitialState();
  writeJsonAtomic(DEMO_DB_FILE, demoDbState);
  return demoDbState;
}

export function resetDemoDatabase(): DatabaseState {
  ensureDirs();
  demoDbState = createDemoInitialState();
  writeJsonAtomic(DEMO_DB_FILE, demoDbState);
  return demoDbState;
}

export function getActiveDatabase(): DatabaseState {
  return isDemoMode() ? loadDemoDatabase() : loadDatabase();
}

export function saveDatabase(): void {
  ensureDirs();
  if (isDemoMode()) {
    if (!demoDbState) return;
    writeJsonAtomic(DEMO_DB_FILE, demoDbState);
    return;
  }
  if (!dbState) return;
  writeJsonAtomic(DB_FILE, dbState);
}

export function nextOrderNumber(db: DatabaseState): string {
  const maxNum = db.orders.reduce((max, o) => {
    const parsed = parseInt(o.orderNumber.replace('MM-', ''), 10);
    return Number.isFinite(parsed) && parsed > max ? parsed : max;
  }, 1000);
  return `MM-${maxNum + 1}`;
}

export function calculateOrderFinancials(params: {
  subtotal: number;
  discountAmount: number;
  deliveryFee: number;
  serviceFee: number;
  commissionRate: number;
}): {
  total: number;
  commissionAmount: number;
  restaurantNetAmount: number;
} {
  const discountedSubtotal = Math.max(0, params.subtotal - params.discountAmount);
  const total = roundMoney(discountedSubtotal + params.deliveryFee + params.serviceFee);
  // Commission calculated strictly on food subtotal after discount (excluding delivery/service fee)
  const commissionAmount = roundMoney((discountedSubtotal * params.commissionRate) / 100);
  const restaurantNetAmount = roundMoney(
    discountedSubtotal + params.deliveryFee - commissionAmount
  );
  return { total, commissionAmount, restaurantNetAmount };
}

export function roundMoney(val: number): number {
  return Math.round(val * 100) / 100;
}

export function recordOrderCompletionLedger(
  db: DatabaseState,
  order: Order,
  actorName: string
): void {
  const alreadyExists = db.ledger.some(
    (entry) => entry.orderId === order.id && entry.type === 'order_commission'
  );
  if (alreadyExists) return;
  db.ledger.unshift({
    id: uid('led'),
    type: 'order_commission',
    restaurantId: order.restaurantId,
    restaurantName: order.restaurantName,
    orderId: order.id,
    orderNumber: order.orderNumber,
    grossAmount: order.total,
    commissionAmount: order.commissionAmount,
    netAmount: order.restaurantNetAmount,
    direction: 'credit',
    note: `عمولة المنصة (${order.commissionRate}٪) عن الطلب المكتمل ${order.orderNumber}`,
    recordedBy: actorName,
    createdAt: nowIso(),
  });
}

export function isTerminalStatus(status: OrderStatus): boolean {
  return status === 'completed' || status === 'cancelled' || status === 'rejected';
}
