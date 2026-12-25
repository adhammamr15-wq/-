export type UserRole =
  | 'customer'
  | 'restaurant_owner'
  | 'restaurant_manager'
  | 'restaurant_staff'
  | 'admin';

export type OrderStatus =
  | 'received'
  | 'awaiting_confirmation'
  | 'accepted'
  | 'preparing'
  | 'ready'
  | 'out_for_delivery'
  | 'completed'
  | 'cancelled'
  | 'rejected';

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  received: 'تم استلام الطلب',
  awaiting_confirmation: 'في انتظار تأكيد المطعم',
  accepted: 'تم قبول الطلب',
  preparing: 'جارٍ تجهيز الطلب',
  ready: 'الطلب جاهز',
  out_for_delivery: 'خرج للتوصيل بواسطة المطعم',
  completed: 'تم إكمال الطلب',
  cancelled: 'تم إلغاء الطلب',
  rejected: 'تم رفض الطلب',
};

export const ORDER_FLOW: OrderStatus[] = [
  'received',
  'awaiting_confirmation',
  'accepted',
  'preparing',
  'ready',
  'out_for_delivery',
  'completed',
];

export type FulfillmentType = 'restaurant_delivery' | 'pickup';

export type PaymentMethod =
  | 'cash_on_delivery'
  | 'pay_at_pickup'
  | 'electronic_coming_soon';

export type PaymentSystemMode =
  | 'disabled'
  | 'coming_soon'
  | 'active'
  | 'failure'
  | 'maintenance';

export type PaymentProviderKey =
  | 'paymob'
  | 'fawry'
  | 'visa_mastercard'
  | 'egyptian_wallets';

export interface UserRecord {
  id: string;
  name: string;
  email: string;
  phone: string;
  role: UserRole;
  restaurantId?: string;
  permissions?: string[];
  passwordHash: string;
  passwordSalt: string;
  loyaltyPoints: number;
  membershipTier: 'برونزي' | 'فضي' | 'ذهبي' | 'بلاتيني';
  favoriteRestaurantIds: string[];
  addresses: CustomerAddress[];
  isRestricted: boolean;
  createdAt: string;
}

export interface SafeUser {
  id: string;
  name: string;
  email: string;
  phone: string;
  role: UserRole;
  restaurantId?: string;
  permissions?: string[];
  loyaltyPoints: number;
  membershipTier: 'برونزي' | 'فضي' | 'ذهبي' | 'بلاتيني';
  favoriteRestaurantIds: string[];
  addresses: CustomerAddress[];
  isRestricted: boolean;
  createdAt: string;
}

export interface CustomerAddress {
  id: string;
  label: string;
  city: string;
  area: string;
  street: string;
  building: string;
  apartment?: string;
  notes?: string;
  isDefault: boolean;
}

export interface CustomizationOption {
  id: string;
  name: string;
  priceDelta: number;
  isAvailable: boolean;
}

export interface CustomizationGroup {
  id: string;
  name: string;
  type: 'single' | 'multiple';
  required: boolean;
  minSelect: number;
  maxSelect: number;
  options: CustomizationOption[];
}

export interface MenuItem {
  id: string;
  restaurantId: string;
  category: string;
  name: string;
  description: string;
  basePrice: number;
  imageUrl: string;
  galleryUrls: string[];
  isAvailable: boolean;
  isFeatured: boolean;
  stockCount: number;
  lowStockThreshold: number;
  prepMinutes: number;
  calories?: number;
  customizationGroups: CustomizationGroup[];
}

export interface Branch {
  id: string;
  restaurantId: string;
  name: string;
  city: string;
  area: string;
  address: string;
  phone: string;
  openingHours: string;
  isOpen: boolean;
  deliveryFee: number;
  minOrder: number;
  prepMinutes: number;
  deliveryAreas: string[];
  supportsPickup: boolean;
  supportsDelivery: boolean;
}

export interface Restaurant {
  id: string;
  name: string;
  slug: string;
  category: string;
  cuisineTags: string[];
  description: string;
  logoUrl: string;
  coverUrl: string;
  galleryUrls: string[];
  rating: number;
  reviewCount: number;
  priceTier: 'اقتصادي' | 'متوسط' | 'فاخر';
  openingHours: string;
  prepMinutes: number;
  minOrder: number;
  deliveryFee: number;
  status: 'pending' | 'active' | 'suspended' | 'rejected';
  acceptingOrders?: boolean; // undefined or true = open for new orders; false = temporarily closed
  isFeatured: boolean;
  isPopular: boolean;
  isNew: boolean;
  commissionRate: number; // percentage, e.g. 12 = 12%
  ownerUserId?: string;
  accessCode?: string;
  accessCodeUsed?: boolean;
  accessCodeIssuedAt?: string;
  accessCodeUsedAt?: string;
  accessCodeUsedByEmail?: string;
  documentsStatus: 'مكتملة' | 'قيد المراجعة' | 'ناقصة';
  branches: Branch[];
  createdAt: string;
}

export interface OrderSelectedOption {
  groupId: string;
  groupName: string;
  optionId: string;
  optionName: string;
  priceDelta: number;
}

export interface OrderItem {
  id: string;
  menuItemId: string;
  name: string;
  imageUrl: string;
  basePrice: number;
  quantity: number;
  selectedOptions: OrderSelectedOption[];
  unitPrice: number;
  lineTotal: number;
  notes?: string;
}

export interface OrderTimelineEntry {
  status: OrderStatus;
  label: string;
  at: string;
  actorRole: UserRole | 'system';
  actorName: string;
  note?: string;
}

export interface Order {
  id: string;
  orderNumber: string;
  customerId: string;
  customerName: string;
  customerPhone: string;
  restaurantId: string;
  restaurantName: string;
  branchId: string;
  branchName: string;
  fulfillmentType: FulfillmentType;
  address?: CustomerAddress;
  scheduledFor?: string;
  items: OrderItem[];
  orderNotes?: string;
  paymentMethod: PaymentMethod;
  paymentStatus: 'unpaid' | 'pending_cod' | 'paid' | 'refunded';
  couponCode?: string;
  subtotal: number;
  discountAmount: number;
  deliveryFee: number;
  serviceFee: number;
  total: number;
  commissionRate: number;
  commissionAmount: number;
  restaurantNetAmount: number;
  loyaltyPointsEarned: number;
  status: OrderStatus;
  rejectionReason?: string;
  cancellationReason?: string;
  estimatedPrepMinutes: number;
  timeline: OrderTimelineEntry[];
  createdAt: string;
  updatedAt: string;
}

export interface Coupon {
  id: string;
  code: string;
  title: string;
  description: string;
  discountType: 'percentage' | 'fixed';
  discountValue: number;
  minOrder: number;
  maxDiscount: number;
  usageLimit: number;
  usedCount: number;
  isActive: boolean;
  expiresAt: string;
}

export interface Banner {
  id: string;
  title: string;
  subtitle: string;
  ctaText: string;
  imageUrl: string;
  targetRestaurantId?: string;
  isActive: boolean;
  order: number;
}

export interface Review {
  id: string;
  restaurantId: string;
  orderId?: string;
  customerId: string;
  customerName: string;
  rating: number;
  comment: string;
  createdAt: string;
}

export interface Complaint {
  id: string;
  orderId?: string;
  orderNumber?: string;
  customerId: string;
  customerName: string;
  restaurantId?: string;
  subject: string;
  message: string;
  status: 'مفتوحة' | 'قيد المعالجة' | 'تم الحل';
  adminReply?: string;
  createdAt: string;
  updatedAt: string;
}

export type LedgerPaymentChannel = 'cash' | 'vodafone_cash' | 'instapay' | 'bank_transfer' | 'other';

export interface FinancialLedgerEntry {
  id: string;
  type:
    | 'order_commission'
    | 'restaurant_earning'
    | 'settlement_payout'
    | 'manual_collection'
    | 'refund'
    | 'reversal';
  restaurantId: string;
  restaurantName: string;
  orderId?: string;
  orderNumber?: string;
  grossAmount: number;
  commissionAmount: number;
  netAmount: number;
  direction: 'credit' | 'debit';
  paymentChannel?: LedgerPaymentChannel;
  referenceNumber?: string;
  note: string;
  recordedBy: string;
  reversedAt?: string;
  reversedBy?: string;
  reversalReason?: string;
  reversedEntryId?: string;
  createdAt: string;
}

export interface RestaurantBalanceSummary {
  restaurantId: string;
  restaurantName: string;
  commissionRate: number;
  completedOrdersCount: number;
  grossSales: number;
  totalCommissions: number;
  collectedCommissions: number;
  commissionDue: number;
  netEarnings: number;
  settlementsPaid: number;
  refundsTotal: number;
  settlementRemaining: number;
}

export interface NotificationItem {
  id: string;
  audience: 'all' | 'customer' | 'restaurant' | 'admin';
  targetUserId?: string;
  restaurantId?: string;
  title: string;
  body: string;
  type: 'order' | 'promo' | 'system' | 'finance';
  orderId?: string;
  read: boolean;
  createdAt: string;
}

export interface PaymentProviderConfig {
  key: PaymentProviderKey;
  name: string;
  enabled: boolean;
  configured: boolean;
  connectionStatus: 'غير مُهيأ' | 'جاهز للربط' | 'متصل' | 'خطأ اتصال';
  environment: 'sandbox' | 'production';
}

export interface PaymentConfiguration {
  mode: PaymentSystemMode;
  electronicEnabled: boolean;
  displayLabel: string;
  unavailableMessage: string;
  providers: PaymentProviderConfig[];
  failedTransactionsCount: number;
  refundsCount: number;
  lastUpdatedAt: string;
  updatedBy: string;
}

export interface AuditLog {
  id: string;
  actorId: string;
  actorName: string;
  actorRole: UserRole;
  action: string;
  entityType: string;
  entityId: string;
  details: string;
  createdAt: string;
}

export interface PlatformSettings {
  platformName: string;
  supportPhone: string;
  supportEmail: string;
  defaultCommissionRate: number;
  serviceFeeAmount: number;
  serviceAreas: string[];
  restaurantCategories: string[];
  foodCategories: string[];
  loyaltyPointsPerTenEgp: number;
}

export interface UploadedAsset {
  id: string;
  url: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  restaurantId?: string;
  uploadedBy: string;
  createdAt: string;
}

export interface DatabaseState {
  users: UserRecord[];
  restaurants: Restaurant[];
  menuItems: MenuItem[];
  orders: Order[];
  coupons: Coupon[];
  banners: Banner[];
  reviews: Review[];
  complaints: Complaint[];
  ledger: FinancialLedgerEntry[];
  notifications: NotificationItem[];
  paymentConfig: PaymentConfiguration;
  auditLogs: AuditLog[];
  settings: PlatformSettings;
  uploads: UploadedAsset[];
}
