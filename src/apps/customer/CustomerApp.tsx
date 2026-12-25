import {
  ArrowRight,
  Award,
  Bell,
  Clock,
  CreditCard,
  Heart,
  Home,
  LogOut,
  MapPin,
  Minus,
  Plus,
  ShoppingBag,
  Star,
  Store,
  Trash2,
  User,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  Banner,
  Coupon,
  CustomerAddress,
  FulfillmentType,
  MenuItem,
  NotificationItem,
  Order,
  PaymentMethod,
  Restaurant,
  Review,
  SafeUser,
} from '../../../shared-backend/types.ts';
import { BrandMark } from '../../components/BrandMark.tsx';
import { ImageWithFallback } from '../../components/ImageWithFallback.tsx';
import { OfflineIndicator } from '../../components/OfflineIndicator.tsx';
import { PWAInstallButton } from '../../components/PWAInstallButton.tsx';
import { apiRequest, connectRealtimeSocket, isDemoClient, setPortalToken } from '../../lib/api.ts';
import { formatDateTime, formatEgp } from '../../lib/format.ts';
import { DishModal, type CartDraft } from './DishModal.tsx';
import { OrderTracker } from './OrderTracker.tsx';

type CustomerView = 'home' | 'restaurant' | 'orders' | 'favorites' | 'account';

interface HomePayload {
  banners: Banner[];
  restaurants: Restaurant[];
  featuredItems: MenuItem[];
  categories: string[];
  serviceAreas: string[];
  coupons: Coupon[];
  paymentMethods: Array<{
    id: PaymentMethod;
    label: string;
    description: string;
    available: boolean;
    statusTag?: string;
    unavailableMessage?: string;
  }>;
  serviceFeeAmount: number;
}

export function CustomerApp() {
  const [view, setView] = useState<CustomerView>('home');
  const [homeData, setHomeData] = useState<HomePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [category, setCategory] = useState('الكل');
  const [sort, setSort] = useState('rating');
  const [priceTier, setPriceTier] = useState('الكل');

  const [activeRestaurant, setActiveRestaurant] = useState<Restaurant | null>(null);
  const [activeMenu, setActiveMenu] = useState<MenuItem[]>([]);
  const [activeReviews, setActiveReviews] = useState<Review[]>([]);
  const [selectedBranchId, setSelectedBranchId] = useState('');

  const [dishModalItem, setDishModalItem] = useState<MenuItem | null>(null);
  const [cart, setCart] = useState<CartDraft[]>([]);
  const [cartOpen, setCartOpen] = useState(false);

  const [user, setUser] = useState<SafeUser | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [notifOpen, setNotifOpen] = useState(false);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authMode, setAuthMode] = useState<'login' | 'register'>('register');
  const [authError, setAuthError] = useState('');
  const [authForm, setAuthForm] = useState({
    name: '',
    email: '',
    phone: '',
    password: '',
  });

  // Checkout state
  const [fulfillmentType, setFulfillmentType] = useState<FulfillmentType>('restaurant_delivery');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('cash_on_delivery');
  const [paymentNotice, setPaymentNotice] = useState('');
  const [selectedAddressId, setSelectedAddressId] = useState('');
  const [checkoutName, setCheckoutName] = useState('');
  const [checkoutPhone, setCheckoutPhone] = useState('');
  const [orderNotes, setOrderNotes] = useState('');
  const [scheduledFor, setScheduledFor] = useState('');
  const [couponInput, setCouponInput] = useState('');
  const [appliedCoupon, setAppliedCoupon] = useState<{
    code: string;
    title: string;
    discountAmount: number;
  } | null>(null);
  const [checkoutError, setCheckoutError] = useState('');
  const [placingOrder, setPlacingOrder] = useState(false);
  const [toast, setToast] = useState('');

  // Address form
  const [showCheckoutAddressForm, setShowCheckoutAddressForm] = useState(false);
  const [newAddress, setNewAddress] = useState({
    label: 'المنزل',
    city: 'أسوان',
    area: '',
    street: '',
    building: '',
    apartment: '',
    notes: '',
  });
  const [reviewForm, setReviewForm] = useState({ rating: 5, comment: '' });
  const [complaintForm, setComplaintForm] = useState({ subject: '', message: '' });

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(''), 3400);
  }, []);

  const fetchHome = useCallback(async () => {
    try {
      const data = await apiRequest<HomePayload>('customer', '/api/public/home');
      setHomeData(data);
    } catch {
      showToast('تعذر تحميل قائمة المطاعم. حاول مرة أخرى.');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  const fetchAccountData = useCallback(async () => {
    try {
      const [ordRes, ntfRes] = await Promise.all([
        apiRequest<{ orders: Order[] }>('customer', '/api/customer/orders'),
        apiRequest<{ notifications: NotificationItem[] }>('customer', '/api/customer/notifications'),
      ]);
      setOrders(ordRes.orders);
      setNotifications(ntfRes.notifications);
    } catch {
      // Ignore if unauthenticated
    }
  }, []);

  useEffect(() => {
    fetchHome();
  }, [fetchHome]);

  useEffect(() => {
    if (!isDemoClient() || user) return;
    let cancelled = false;
    apiRequest<{ token: string; user: SafeUser }>('customer', '/api/demo/auto-login', {
      method: 'POST',
      body: JSON.stringify({ role: 'customer' }),
    })
      .then((res) => {
        if (cancelled) return;
        setPortalToken('customer', res.token);
        setUser(res.user);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (user) {
      fetchAccountData();
      if (!selectedAddressId && user.addresses[0]) {
        setSelectedAddressId(user.addresses[0].id);
      }
      setCheckoutName((prev) => prev || user.name || '');
      setCheckoutPhone((prev) => prev || user.phone || '');
    } else {
      setCheckoutName('');
      setCheckoutPhone('');
    }
  }, [user, fetchAccountData, selectedAddressId]);

  // Real-time WebSocket sync
  useEffect(() => {
    return connectRealtimeSocket(
      { channel: 'customer', userId: user?.id },
      (event, payload) => {
        if (event === 'order:updated' || event === 'order:created') {
          const updated = payload as Order;
          if (!user || updated.customerId !== user.id) return;
          setOrders((prev) => {
            const exists = prev.some((o) => o.id === updated.id);
            if (exists) return prev.map((o) => (o.id === updated.id ? updated : o));
            return [updated, ...prev];
          });
          showToast(`تحديث للطلب ${updated.orderNumber}`);
        } else if (event === 'catalog:updated' || event === 'payment:updated') {
          fetchHome();
          if (activeRestaurant) {
            apiRequest<{ restaurant: Restaurant; menuItems: MenuItem[]; reviews: Review[] }>(
              'customer',
              `/api/public/restaurants/${activeRestaurant.id}`
            )
              .then((res) => {
                setActiveRestaurant(res.restaurant);
                setActiveMenu(res.menuItems);
                setActiveReviews(res.reviews);
              })
              .catch(() => {});
          }
        } else if (event === 'notification:created') {
          const ntf = payload as NotificationItem;
          if (ntf.audience === 'all' || (ntf.audience === 'customer' && (!ntf.targetUserId || ntf.targetUserId === user?.id))) {
            setNotifications((prev) => (prev.some((n) => n.id === ntf.id) ? prev : [ntf, ...prev]));
          }
        }
      }
    );
  }, [user, activeRestaurant, fetchHome, showToast]);

  const openRestaurant = async (restId: string) => {
    try {
      const res = await apiRequest<{ restaurant: Restaurant; menuItems: MenuItem[]; reviews: Review[] }>(
        'customer',
        `/api/public/restaurants/${restId}`
      );
      setActiveRestaurant(res.restaurant);
      setActiveMenu(res.menuItems);
      setActiveReviews(res.reviews);
      setSelectedBranchId(res.restaurant.branches[0]?.id || '');
      setView('restaurant');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch {
      showToast('المطعم غير متاح حاليًا.');
    }
  };

  const filteredRestaurants = useMemo(() => {
    if (!homeData) return [];
    let list = [...homeData.restaurants];
    if (category !== 'الكل') list = list.filter((r) => r.category === category);
    if (priceTier !== 'الكل') list = list.filter((r) => r.priceTier === priceTier);
    if (sort === 'delivery') list.sort((a, b) => a.deliveryFee - b.deliveryFee);
    else if (sort === 'time') list.sort((a, b) => a.prepMinutes - b.prepMinutes);
    else if (sort === 'newest') list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    else list.sort((a, b) => b.rating - a.rating);
    return list;
  }, [homeData, category, priceTier, sort]);

  const cartRestaurant = useMemo(() => {
    if (!cart.length || !homeData) return null;
    return homeData.restaurants.find((r) => r.id === cart[0].restaurantId) || activeRestaurant;
  }, [cart, homeData, activeRestaurant]);

  const cartBranch = useMemo(() => {
    if (!cartRestaurant) return null;
    return (
      cartRestaurant.branches.find((b) => b.id === selectedBranchId) || cartRestaurant.branches[0]
    );
  }, [cartRestaurant, selectedBranchId]);

  const cartSubtotal = useMemo(
    () => cart.reduce((sum, line) => sum + line.unitPrice * line.quantity, 0),
    [cart]
  );
  const serviceFee = cart.length > 0 ? homeData?.serviceFeeAmount ?? 10 : 0;
  const deliveryFee =
    cart.length > 0 && fulfillmentType === 'restaurant_delivery'
      ? cartBranch?.deliveryFee ?? cartRestaurant?.deliveryFee ?? 0
      : 0;
  const discountAmount = appliedCoupon?.discountAmount ?? 0;
  const cartTotal = Math.max(0, cartSubtotal - discountAmount + deliveryFee + serviceFee);

  const handleAddToCart = (draft: CartDraft) => {
    if (cart.length > 0 && cart[0].restaurantId !== draft.restaurantId) {
      setCart([draft]);
      setAppliedCoupon(null);
      showToast('تم تحديث السلة بأصناف المطعم الجديد.');
    } else {
      setCart((prev) => [...prev, draft]);
      showToast(`تمت إضافة "${draft.menuItem.name}" إلى السلة.`);
    }
    setDishModalItem(null);
  };

  const handleApplyCoupon = async () => {
    setCheckoutError('');
    if (!couponInput.trim()) return;
    try {
      const res = await apiRequest<{
        coupon: { code: string; title: string; discountAmount: number };
      }>('customer', '/api/public/coupons/validate', {
        method: 'POST',
        body: JSON.stringify({ code: couponInput.trim(), subtotal: cartSubtotal }),
      });
      setAppliedCoupon(res.coupon);
      showToast(`تم تطبيق كوبون الخصم ${res.coupon.code}.`);
    } catch (err) {
      setAppliedCoupon(null);
      setCheckoutError(err instanceof Error ? err.message : 'تعذر تطبيق الكوبون.');
    }
  };

  const handleSelectPayment = (method: PaymentMethod, available: boolean, msg?: string) => {
    setCheckoutError('');
    if (method === 'electronic_coming_soon' && !available) {
      setPaymentMethod('electronic_coming_soon');
      setPaymentNotice(msg || 'الدفع الإلكتروني سيكون متاحًا قريبًا.');
      return;
    }
    setPaymentNotice('');
    setPaymentMethod(method);
    if (method === 'pay_at_pickup') {
      setFulfillmentType('pickup');
    }
  };

  const handlePlaceOrder = async () => {
    setCheckoutError('');
    if (!user) {
      setAuthModalOpen(true);
      return;
    }
    if (paymentMethod === 'electronic_coming_soon') {
      const methodInfo = homeData?.paymentMethods.find((m) => m.id === 'electronic_coming_soon');
      if (!methodInfo?.available) {
        setCheckoutError(methodInfo?.unavailableMessage || 'الدفع الإلكتروني سيكون متاحًا قريبًا.');
        return;
      }
    }
    if (!cartRestaurant || !cartBranch || cart.length === 0) return;
    if (cartRestaurant.acceptingOrders === false) {
      setCheckoutError('المطعم مغلق مؤقتًا ولا يستقبل طلبات جديدة حاليًا.');
      return;
    }

    const trimmedName = checkoutName.trim();
    const trimmedPhone = checkoutPhone.trim();
    if (trimmedName.length < 2) {
      setCheckoutError('يرجى إدخال اسم المستلم الكامل لإتمام الطلب.');
      return;
    }
    if (trimmedPhone.length < 8) {
      setCheckoutError('يرجى إدخال رقم هاتف صحيح للتواصل بخصوص الطلب.');
      return;
    }
    if (fulfillmentType === 'restaurant_delivery' && !selectedAddressId) {
      setShowCheckoutAddressForm(true);
      setCheckoutError('يرجى إدخال وحفظ عنوان التوصيل الكامل قبل تأكيد الطلب.');
      return;
    }

    setPlacingOrder(true);
    try {
      const res = await apiRequest<{ order: Order }>('customer', '/api/orders', {
        method: 'POST',
        body: JSON.stringify({
          restaurantId: cartRestaurant.id,
          branchId: cartBranch.id,
          fulfillmentType,
          customerName: trimmedName,
          customerPhone: trimmedPhone,
          addressId: fulfillmentType === 'restaurant_delivery' ? selectedAddressId : undefined,
          scheduledFor: scheduledFor || undefined,
          orderNotes: orderNotes.trim() || undefined,
          paymentMethod,
          couponCode: appliedCoupon?.code,
          items: cart.map((line) => ({
            menuItemId: line.menuItem.id,
            quantity: line.quantity,
            selectedOptionIds: line.selectedOptionIds,
            notes: line.notes || undefined,
          })),
        }),
      });
      setOrders((prev) => {
        const exists = prev.some((o) => o.id === res.order.id);
        return exists
          ? prev.map((o) => (o.id === res.order.id ? res.order : o))
          : [res.order, ...prev];
      });
      setCart([]);
      setAppliedCoupon(null);
      setCouponInput('');
      setOrderNotes('');
      setCartOpen(false);
      setView('orders');
      showToast(`تم إرسال طلبك رقم ${res.order.orderNumber} بنجاح.`);
    } catch (err) {
      setCheckoutError(err instanceof Error ? err.message : 'تعذر إرسال الطلب.');
    } finally {
      setPlacingOrder(false);
    }
  };

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    try {
      const endpoint = authMode === 'register' ? '/api/auth/register' : '/api/auth/login';
      const body =
        authMode === 'register'
          ? authForm
          : { email: authForm.email, password: authForm.password, portal: 'customer' };
      const res = await apiRequest<{ token: string; user: SafeUser }>('customer', endpoint, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      setPortalToken('customer', res.token);
      setUser(res.user);
      setAuthModalOpen(false);
      setAuthForm({ name: '', email: '', phone: '', password: '' });
      showToast(`أهلاً بك ${res.user.name}`);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'تعذر تسجيل الدخول.');
    }
  };

  const handleLogout = async () => {
    await apiRequest('customer', '/api/auth/logout', { method: 'POST' }).catch(() => {});
    setPortalToken('customer', null);
    setUser(null);
    setOrders([]);
    setNotifications([]);
    setView('home');
  };

  const handleToggleFavorite = async (restId: string) => {
    if (!user) {
      setAuthModalOpen(true);
      return;
    }
    try {
      const res = await apiRequest<{ favoriteRestaurantIds: string[] }>(
        'customer',
        `/api/customer/favorites/${restId}`,
        { method: 'POST' }
      );
      setUser({ ...user, favoriteRestaurantIds: res.favoriteRestaurantIds });
    } catch {
      showToast('تعذر تحديث المفضلة.');
    }
  };

  const handleCancelOrder = async (orderId: string) => {
    try {
      const res = await apiRequest<{ order: Order }>('customer', `/api/orders/${orderId}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'إلغاء بناءً على طلب العميل' }),
      });
      setOrders((prev) => prev.map((o) => (o.id === orderId ? res.order : o)));
      showToast('تم إلغاء الطلب.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر إلغاء الطلب.');
    }
  };

  const handleReorder = (order: Order) => {
    openRestaurant(order.restaurantId);
    showToast(`تم فتح قائمة ${order.restaurantName} لإعادة الطلب.`);
  };

  const handleAddAddress = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    try {
      const res = await apiRequest<{ addresses: CustomerAddress[] }>(
        'customer',
        '/api/customer/addresses',
        { method: 'POST', body: JSON.stringify({ ...newAddress, isDefault: true }) }
      );
      setUser({ ...user, addresses: res.addresses });
      setSelectedAddressId(res.addresses[res.addresses.length - 1]?.id || '');
      setNewAddress({ label: 'المنزل', city: 'أسوان', area: '', street: '', building: '', apartment: '', notes: '' });
      setShowCheckoutAddressForm(false);
      showToast('تم حفظ العنوان الجديد.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر حفظ العنوان.');
    }
  };

  const handleSubmitReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      setAuthModalOpen(true);
      return;
    }
    if (!activeRestaurant) return;
    try {
      const res = await apiRequest<{ review: Review }>('customer', '/api/customer/reviews', {
        method: 'POST',
        body: JSON.stringify({ restaurantId: activeRestaurant.id, ...reviewForm }),
      });
      setActiveReviews((prev) => [res.review, ...prev]);
      setReviewForm({ rating: 5, comment: '' });
      showToast('شكرًا لك! تم نشر تقييمك.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر إرسال التقييم.');
    }
  };

  const handleSubmitComplaint = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    try {
      await apiRequest('customer', '/api/customer/complaints', {
        method: 'POST',
        body: JSON.stringify(complaintForm),
      });
      setComplaintForm({ subject: '', message: '' });
      showToast('تم إرسال طلب الدعم بنجاح وسنتابع معك قريبًا.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر إرسال الطلب.');
    }
  };

  const cartCount = cart.reduce((s, c) => s + c.quantity, 0);
  const unreadNotifs = notifications.filter((n) => !n.read).length;

  return (
    <div className="min-h-screen bg-[#FAFAF8] text-[#111315] pb-20 lg:pb-10">
      <OfflineIndicator />
      {/* Clean 3-Zone Top Bar */}
      <header className="sticky top-0 z-30 bg-[#FAFAF8]/95 backdrop-blur-md border-b border-[#E4E2DC] no-print">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4 sm:gap-8">
          <button
            type="button"
            onClick={() => setView('home')}
            className="whitespace-nowrap shrink-0 cursor-pointer"
          >
            <BrandMark compact />
          </button>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-[#5B5E63]">
            <button
              onClick={() => setView('home')}
              className={`hover:text-[#111315] transition-colors whitespace-nowrap shrink-0 cursor-pointer ${view === 'home' || view === 'restaurant' ? 'text-[#111315] font-bold' : ''}`}
            >
              اكتشف المطاعم
            </button>
            <button
              onClick={() => setView('orders')}
              className={`hover:text-[#111315] transition-colors whitespace-nowrap shrink-0 cursor-pointer ${view === 'orders' ? 'text-[#111315] font-bold' : ''}`}
            >
              طلباتي
            </button>
            <button
              onClick={() => setView('favorites')}
              className={`hover:text-[#111315] transition-colors whitespace-nowrap shrink-0 cursor-pointer ${view === 'favorites' ? 'text-[#111315] font-bold' : ''}`}
            >
              المفضلة
            </button>
            <button
              onClick={() => (user ? setView('account') : setAuthModalOpen(true))}
              className={`hover:text-[#111315] transition-colors whitespace-nowrap shrink-0 cursor-pointer ${view === 'account' ? 'text-[#111315] font-bold' : ''}`}
            >
              {user ? user.name : 'حسابي'}
            </button>
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <PWAInstallButton />
            {user && (
              <button
                type="button"
                onClick={() => setNotifOpen((o) => !o)}
                aria-label="الإشعارات"
                className="relative w-10 h-10 rounded-xl border border-[#E4E2DC] bg-white flex items-center justify-center hover:border-[#111315] transition-colors cursor-pointer"
              >
                <Bell className="w-4 h-4" />
                {unreadNotifs > 0 && (
                  <span className="absolute -top-1 -left-1 min-w-5 h-5 px-1 rounded-full bg-[#B85A14] text-white text-[10px] font-bold flex items-center justify-center tabular-nums">
                    {unreadNotifs}
                  </span>
                )}
              </button>
            )}
            <button
              type="button"
              onClick={() => setCartOpen(true)}
              className="h-10 px-4 rounded-xl bg-[#111315] hover:bg-[#B85A14] text-white text-sm font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <ShoppingBag className="w-4 h-4" />
              <span>السلة</span>
              <span className="tabular-nums opacity-90">({cartCount})</span>
            </button>
          </div>
        </div>
      </header>

      {/* Notifications Popover */}
      {notifOpen && (
        <div className="fixed top-[72px] left-4 sm:left-8 z-40 w-[340px] max-w-[92vw] bg-white rounded-2xl border border-[#E4E2DC] shadow-2xl p-4 animate-slide-up">
          <div className="flex items-center justify-between mb-3">
            <h4 className="font-display font-bold text-sm">الإشعارات</h4>
            <button onClick={() => setNotifOpen(false)} className="text-[#5B5E63] hover:text-[#111315] cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>
          {notifications.length === 0 ? (
            <p className="text-xs text-[#5B5E63] py-6 text-center">لا توجد إشعارات جديدة.</p>
          ) : (
            <div className="max-h-72 overflow-y-auto divide-y divide-[#F0EFEA]">
              {notifications.map((n) => (
                <div key={n.id} className="py-2.5">
                  <div className="text-sm font-semibold text-[#111315]">{n.title}</div>
                  <div className="text-xs text-[#5B5E63] mt-0.5">{n.body}</div>
                  <div className="text-[11px] text-[#8C8F94] mt-1">{formatDateTime(n.createdAt)}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Main Content */}
      <main className="max-w-7xl mx-auto px-4 sm:px-6 pt-6 sm:pt-8">
        {loading ? (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6 py-8">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-72 rounded-3xl bg-[#ECEAE4] animate-pulse" />
            ))}
          </div>
        ) : view === 'home' && homeData ? (
          <div className="space-y-12">
            {/* Hero Campaign + Search & Location Bar */}
            <section className="relative rounded-3xl overflow-hidden bg-[#111315] min-h-[340px] sm:min-h-[390px] flex items-end shadow-[0_24px_55px_-26px_rgba(17,19,21,0.3)]">
              <ImageWithFallback
                src={homeData.banners[0]?.imageUrl}
                alt={homeData.banners[0]?.title || 'مطاعم مصر'}
                className="absolute inset-0 w-full h-full object-cover"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/45 to-black/15" />

              <div className="relative z-10 w-full p-6 sm:p-10 space-y-6">
                <div className="max-w-2xl text-white">
                  <p className="text-xs sm:text-sm text-white/80 mb-2">
                    توصيل مباشر من المطعم أو استلام من الفرع · كود خصم MASR15
                  </p>
                  <h1 className="font-display font-extrabold text-[clamp(1.85rem,3.6vw,3rem)] leading-[1.2]">
                    {homeData.banners[0]?.title || 'أشهى أكلات مصر توصلك لحد باب بيتك'}
                  </h1>
                  <p className="text-sm sm:text-base text-white/85 mt-2 leading-relaxed">
                    {homeData.banners[0]?.subtitle}
                  </p>
                </div>
              </div>
            </section>

            {/* Interactive Category Filter + Sort Bar */}
            <section className="space-y-5">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1">
                  {['الكل', ...homeData.categories].map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setCategory(cat)}
                      className={`px-4 py-2 rounded-xl text-sm font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                        category === cat
                          ? 'bg-[#111315] text-white'
                          : 'bg-white border border-[#E4E2DC] text-[#5B5E63] hover:text-[#111315]'
                      }`}
                    >
                      {cat}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <select
                    aria-label="مستوى السعر"
                    value={priceTier}
                    onChange={(e) => setPriceTier(e.target.value)}
                    className="h-10 rounded-xl border border-[#E4E2DC] bg-white px-3 text-sm text-[#111315] cursor-pointer"
                  >
                    <option value="الكل">كل الأسعار</option>
                    <option value="اقتصادي">اقتصادي</option>
                    <option value="متوسط">متوسط</option>
                    <option value="فاخر">فاخر</option>
                  </select>
                  <select
                    aria-label="ترتيب المطاعم"
                    value={sort}
                    onChange={(e) => setSort(e.target.value)}
                    className="h-10 rounded-xl border border-[#E4E2DC] bg-white px-3 text-sm text-[#111315] cursor-pointer"
                  >
                    <option value="rating">الأعلى تقييمًا</option>
                    <option value="time">الأسرع تجهيزًا</option>
                    <option value="delivery">الأقل توصيلاً</option>
                    <option value="newest">المطاعم الجديدة</option>
                  </select>
                </div>
              </div>

              {/* Restaurants Grid */}
              {filteredRestaurants.length === 0 ? (
                <div className="bg-white rounded-3xl border border-[#E4E2DC] p-12 text-center">
                  <Store className="w-10 h-10 text-[#8C8F94] mx-auto mb-3" />
                  <h3 className="font-display font-bold text-lg text-[#111315]">
                    لا توجد مطاعم مطابقة لبحثك حاليًا
                  </h3>
                  <p className="text-sm text-[#5B5E63] mt-1">جرّب تغيير المنطقة أو التصنيف أو مسح البحث.</p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-7">
                  {filteredRestaurants.map((rest) => {
                    const isFav = user?.favoriteRestaurantIds.includes(rest.id);
                    return (
                      <article
                        key={rest.id}
                        className="group bg-white rounded-3xl overflow-hidden border border-[#E4E2DC] hover:border-[#B85A14]/50 hover:shadow-[0_18px_40px_-22px_rgba(17,19,21,0.18)] transition-all duration-200 flex flex-col cursor-pointer"
                        onClick={() => openRestaurant(rest.id)}
                      >
                        <div className="relative aspect-[4/3] bg-[#F1F0EC] overflow-hidden">
                          <ImageWithFallback
                            src={rest.coverUrl}
                            alt={rest.name}
                            className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
                          />
                          <div className="absolute inset-0 bg-gradient-to-t from-black/50 via-transparent to-transparent" />
                          <button
                            type="button"
                            aria-label={isFav ? 'إزالة من المفضلة' : 'إضافة إلى المفضلة'}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleToggleFavorite(rest.id);
                            }}
                            className="absolute top-3.5 left-3.5 w-10 h-10 rounded-full bg-white/95 flex items-center justify-center shadow-sm hover:bg-white cursor-pointer"
                          >
                            <Heart
                              className={`w-4 h-4 ${
                                isFav ? 'fill-[#B91C1C] text-[#B91C1C]' : 'text-[#111315]'
                              }`}
                            />
                          </button>
                          <div
                            className={`absolute top-3.5 right-3.5 px-2.5 py-1 rounded-full text-[11px] font-bold shadow-sm ${
                              rest.acceptingOrders !== false
                                ? 'bg-[#0F766E]/95 text-white'
                                : 'bg-[#B91C1C]/95 text-white'
                            }`}
                          >
                            {rest.acceptingOrders !== false ? 'مفتوح الآن' : 'مغلق مؤقتًا'}
                          </div>
                          <div className="absolute bottom-3.5 right-3.5 flex items-center gap-1.5 text-white text-xs font-semibold">
                            <Star className="w-3.5 h-3.5 fill-[#F59E0B] text-[#F59E0B]" />
                            <span className="tabular-nums">{rest.rating}</span>
                            <span className="text-white/75 tabular-nums">({rest.reviewCount})</span>
                          </div>
                        </div>

                        <div className="p-5 flex-1 flex flex-col">
                          <div className="text-xs text-[#5B5E63] mb-1">
                            {rest.category} · {rest.priceTier}
                          </div>
                          <h3 className="font-display font-bold text-lg text-[#111315] group-hover:text-[#B85A14] transition-colors">
                            {rest.name}
                          </h3>
                          <p className="text-sm text-[#5B5E63] line-clamp-2 mt-1.5 flex-1 leading-relaxed">
                            {rest.description}
                          </p>
                          <div className="pt-4 mt-4 border-t border-[#F0EFEA] flex items-center justify-between text-xs text-[#5B5E63]">
                            <span className="inline-flex items-center gap-1">
                              <Clock className="w-3.5 h-3.5" />
                              <span className="tabular-nums">{rest.prepMinutes} دقيقة</span>
                            </span>
                            <span className="tabular-nums">
                              توصيل المطعم {formatEgp(rest.deliveryFee)}
                            </span>
                            <span className="tabular-nums">
                              أدنى طلب {formatEgp(rest.minOrder)}
                            </span>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Featured Dishes Strip */}
            <section className="space-y-5">
              <div className="flex items-end justify-between">
                <div>
                  <h2 className="font-display font-extrabold text-2xl sm:text-3xl text-[#111315]">
                    أطباق مختارة اليوم
                  </h2>
                  <p className="text-sm text-[#5B5E63] mt-1">
                    الأكثر طلبًا وتقييمًا من مطاعم القاهرة والإسكندرية
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
                {homeData.featuredItems.slice(0, 6).map((dish) => {
                  const rest = homeData.restaurants.find((r) => r.id === dish.restaurantId);
                  return (
                    <button
                      key={dish.id}
                      type="button"
                      onClick={() => {
                        if (rest) {
                          setActiveRestaurant(rest);
                          setSelectedBranchId(rest.branches[0]?.id || '');
                        }
                        setDishModalItem(dish);
                      }}
                      className="text-right bg-white rounded-2xl border border-[#E4E2DC] p-3.5 flex items-center gap-4 hover:border-[#B85A14]/60 transition-colors cursor-pointer"
                    >
                      <ImageWithFallback
                        src={dish.imageUrl}
                        alt={dish.name}
                        className="w-24 h-24 rounded-xl object-cover shrink-0 bg-[#F1F0EC]"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="text-xs text-[#5B5E63] truncate">{rest?.name}</div>
                        <div className="font-display font-bold text-base text-[#111315] line-clamp-1 mt-0.5">
                          {dish.name}
                        </div>
                        <div className="text-sm font-bold text-[#B85A14] tabular-nums mt-2">
                          {formatEgp(dish.basePrice)}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>
          </div>
        ) : view === 'restaurant' && activeRestaurant ? (
          <div className="space-y-8 animate-fade-in">
            <button
              type="button"
              onClick={() => setView('home')}
              className="inline-flex items-center gap-2 text-sm font-semibold text-[#5B5E63] hover:text-[#111315] cursor-pointer"
            >
              <ArrowRight className="w-4 h-4" />
              <span>العودة إلى قائمة المطاعم</span>
            </button>

            {/* Restaurant Cover Profile */}
            <div className="bg-white rounded-3xl overflow-hidden border border-[#E4E2DC]">
              <div className="relative h-56 sm:h-72 bg-[#111315]">
                <ImageWithFallback
                  src={activeRestaurant.coverUrl}
                  alt={activeRestaurant.name}
                  className="w-full h-full object-cover"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/30 to-transparent" />
                <div className="absolute bottom-5 right-6 left-6 text-white flex flex-wrap items-end justify-between gap-4">
                  <div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-white/80 mb-1.5">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${
                          activeRestaurant.acceptingOrders !== false
                            ? 'bg-[#0F766E] text-white'
                            : 'bg-[#B91C1C] text-white'
                        }`}
                      >
                        {activeRestaurant.acceptingOrders !== false ? 'مفتوح الآن للطلبات' : 'مغلق مؤقتًا'}
                      </span>
                      <span>
                        {activeRestaurant.category} · {activeRestaurant.openingHours}
                      </span>
                    </div>
                    <h1 className="font-display font-extrabold text-2xl sm:text-4xl">
                      {activeRestaurant.name}
                    </h1>
                  </div>
                  <div className="flex items-center gap-1.5 text-sm font-bold">
                    <Star className="w-4 h-4 fill-[#F59E0B] text-[#F59E0B]" />
                    <span className="tabular-nums">{activeRestaurant.rating}</span>
                    <span className="text-white/75 font-normal tabular-nums">
                      ({activeRestaurant.reviewCount} تقييم)
                    </span>
                  </div>
                </div>
              </div>

              <div className="p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-5">
                <p className="text-sm leading-relaxed text-[#4E5156] max-w-2xl">
                  {activeRestaurant.description}
                </p>
                <div className="flex flex-wrap items-center gap-3 shrink-0">
                  <label className="text-xs text-[#5B5E63] font-medium">الفرع:</label>
                  <select
                    value={selectedBranchId}
                    onChange={(e) => setSelectedBranchId(e.target.value)}
                    className="h-10 rounded-xl border border-[#DBD8D0] bg-[#FAFAF8] px-3 text-sm font-semibold text-[#111315]"
                  >
                    {activeRestaurant.branches.map((br) => (
                      <option key={br.id} value={br.id}>
                        {br.name} ({br.deliveryFee} ج.م توصيل)
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              {activeRestaurant.acceptingOrders === false && (
                <div className="px-6 py-3 bg-[#FEF2F2] border-t border-[#FECACA] text-[#B91C1C] text-xs font-bold">
                  هذا المطعم مغلق مؤقتًا حاليًا ولا يستقبل طلبات جديدة. يمكنك تصفح القائمة وسيتاح الطلب فور إعادة فتحه.
                </div>
              )}
            </div>

            {/* Menu Items */}
            <section className="space-y-4">
              <h2 className="font-display font-extrabold text-2xl text-[#111315]">قائمة الطعام</h2>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                {activeMenu.map((item) => (
                  <div
                    key={item.id}
                    className="bg-white rounded-2xl border border-[#E4E2DC] p-4 flex gap-4 hover:border-[#B85A14]/50 transition-colors"
                  >
                    <ImageWithFallback
                      src={item.imageUrl}
                      alt={item.name}
                      className="w-28 h-28 rounded-xl object-cover shrink-0 bg-[#F1F0EC]"
                    />
                    <div className="flex-1 min-w-0 flex flex-col">
                      <div className="text-xs text-[#5B5E63]">{item.category}</div>
                      <h3 className="font-display font-bold text-base text-[#111315] mt-0.5">
                        {item.name}
                      </h3>
                      <p className="text-xs text-[#5B5E63] line-clamp-2 mt-1 flex-1 leading-relaxed">
                        {item.description}
                      </p>
                      <div className="flex items-center justify-between gap-2 mt-3 pt-2 border-t border-[#F2F1EC]">
                        <span className="font-bold text-[#111315] tabular-nums">
                          {formatEgp(item.basePrice)}
                        </span>
                        <button
                          type="button"
                          disabled={!item.isAvailable}
                          onClick={() => setDishModalItem(item)}
                          className="px-4 py-1.5 rounded-lg bg-[#111315] hover:bg-[#B85A14] text-white text-xs font-semibold transition-colors disabled:opacity-40 cursor-pointer"
                        >
                          {item.isAvailable ? 'تخصيص وإضافة' : 'غير متاح'}
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </section>

            {/* Reviews Section */}
            <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 pt-4">
              <div className="lg:col-span-7 bg-white rounded-2xl border border-[#E4E2DC] p-6 space-y-4">
                <h3 className="font-display font-bold text-xl text-[#111315]">آراء العملاء</h3>
                {activeReviews.length === 0 ? (
                  <p className="text-sm text-[#5B5E63]">كن أول من يقيّم هذا المطعم.</p>
                ) : (
                  <div className="divide-y divide-[#F0EFEA]">
                    {activeReviews.map((rv) => (
                      <div key={rv.id} className="py-3.5">
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-sm text-[#111315]">{rv.customerName}</span>
                          <span className="text-xs font-semibold text-[#B45309] tabular-nums">
                            {rv.rating} / ٥
                          </span>
                        </div>
                        <p className="text-sm text-[#5B5E63] mt-1">{rv.comment}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <form
                onSubmit={handleSubmitReview}
                className="lg:col-span-5 bg-white rounded-2xl border border-[#E4E2DC] p-6 space-y-4 h-fit"
              >
                <h3 className="font-display font-bold text-lg text-[#111315]">أضف تقييمك</h3>
                <div>
                  <label className="text-xs text-[#5B5E63] block mb-1.5">التقييم</label>
                  <select
                    value={reviewForm.rating}
                    onChange={(e) => setReviewForm({ ...reviewForm, rating: Number(e.target.value) })}
                    className="w-full h-10 rounded-xl border border-[#DBD8D0] px-3 text-sm bg-[#FAFAF8]"
                  >
                    {[5, 4, 3, 2, 1].map((n) => (
                      <option key={n} value={n}>
                        {n} نجوم
                      </option>
                    ))}
                  </select>
                </div>
                <textarea
                  value={reviewForm.comment}
                  onChange={(e) => setReviewForm({ ...reviewForm, comment: e.target.value })}
                  required
                  rows={3}
                  placeholder="شارك تجربتك مع الطعام وجودة التغليف..."
                  className="w-full rounded-xl border border-[#DBD8D0] px-3 py-2.5 text-sm bg-[#FAFAF8]"
                />
                <button
                  type="submit"
                  className="w-full h-11 rounded-xl bg-[#111315] hover:bg-[#B85A14] text-white text-sm font-semibold transition-colors cursor-pointer"
                >
                  نشر التقييم
                </button>
              </form>
            </section>
          </div>
        ) : view === 'orders' ? (
          <div className="space-y-6">
            <div>
              <h1 className="font-display font-extrabold text-3xl text-[#111315]">طلباتي والتتبع اللحظي</h1>
              <p className="text-sm text-[#5B5E63] mt-1">
                يتم تحديث حالة كل طلب تلقائيًا فور تغييرها من مطعمك.
              </p>
            </div>
            {!user ? (
              <div className="bg-white rounded-3xl border border-[#E4E2DC] p-12 text-center space-y-4">
                <p className="text-base font-medium text-[#111315]">سجّل دخولك لمتابعة طلباتك وسجل الفواتير.</p>
                <button
                  onClick={() => setAuthModalOpen(true)}
                  className="px-6 py-3 rounded-xl bg-[#111315] text-white text-sm font-semibold cursor-pointer"
                >
                  تسجيل الدخول أو إنشاء حساب
                </button>
              </div>
            ) : orders.length === 0 ? (
              <div className="bg-white rounded-3xl border border-[#E4E2DC] p-12 text-center space-y-3">
                <p className="font-display font-bold text-lg">لا توجد طلبات حتى الآن</p>
                <button
                  onClick={() => setView('home')}
                  className="px-6 py-2.5 rounded-xl bg-[#B85A14] text-white text-sm font-semibold cursor-pointer"
                >
                  استكشف المطاعم الآن
                </button>
              </div>
            ) : (
              <div className="space-y-5">
                {orders.map((ord) => (
                  <OrderTracker
                    key={ord.id}
                    order={ord}
                    onCancel={handleCancelOrder}
                    onReorder={handleReorder}
                  />
                ))}
              </div>
            )}
          </div>
        ) : view === 'favorites' ? (
          <div className="space-y-6">
            <h1 className="font-display font-extrabold text-3xl text-[#111315]">المطاعم المفضلة</h1>
            {!user ? (
              <div className="bg-white rounded-3xl border border-[#E4E2DC] p-12 text-center space-y-4">
                <p className="text-sm text-[#5B5E63]">سجّل دخولك لحفظ مطاعمك المفضلة والوصول إليها بسرعة.</p>
                <button
                  onClick={() => setAuthModalOpen(true)}
                  className="px-6 py-3 rounded-xl bg-[#111315] text-white text-sm font-semibold cursor-pointer"
                >
                  تسجيل الدخول
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                {homeData?.restaurants
                  .filter((r) => user.favoriteRestaurantIds.includes(r.id))
                  .map((rest) => (
                    <button
                      key={rest.id}
                      onClick={() => openRestaurant(rest.id)}
                      className="text-right bg-white rounded-2xl border border-[#E4E2DC] overflow-hidden hover:border-[#B85A14] transition-colors cursor-pointer"
                    >
                      <ImageWithFallback
                        src={rest.coverUrl}
                        alt={rest.name}
                        className="w-full aspect-[4/3] object-cover"
                      />
                      <div className="p-4">
                        <div className="text-xs text-[#5B5E63]">{rest.category}</div>
                        <div className="font-display font-bold text-lg mt-0.5">{rest.name}</div>
                      </div>
                    </button>
                  ))}
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-8">
            {!user ? (
              <div className="bg-white rounded-3xl border border-[#E4E2DC] p-12 text-center space-y-4">
                <h2 className="font-display font-bold text-2xl">حساب مطاعم مصر</h2>
                <p className="text-sm text-[#5B5E63]">تابع نقاط الولاء والعناوين المحفوظة وطلبات الدعم الفني.</p>
                <button
                  onClick={() => setAuthModalOpen(true)}
                  className="px-6 py-3 rounded-xl bg-[#111315] text-white text-sm font-semibold cursor-pointer"
                >
                  تسجيل الدخول أو إنشاء حساب
                </button>
              </div>
            ) : (
              <>
                <div className="bg-[#111315] text-white rounded-3xl p-6 sm:p-8 flex flex-wrap items-center justify-between gap-6">
                  <div>
                    <div className="text-xs text-white/70 mb-1">عضوية الولاء · {user.membershipTier}</div>
                    <h1 className="font-display font-extrabold text-3xl">{user.name}</h1>
                    <p className="text-sm text-white/75 mt-1">
                      {user.email} · {user.phone}
                    </p>
                  </div>
                  <div className="flex items-center gap-6">
                    <div className="text-left">
                      <div className="flex items-center gap-1.5 text-xs text-white/70">
                        <Award className="w-4 h-4 text-[#F59E0B]" />
                        <span>نقاط الولاء</span>
                      </div>
                      <div className="font-display font-extrabold text-3xl tabular-nums mt-0.5">
                        {user.loyaltyPoints}
                      </div>
                    </div>
                    <button
                      onClick={handleLogout}
                      className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-sm font-semibold cursor-pointer"
                    >
                      <LogOut className="w-4 h-4" />
                      <span>خروج</span>
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  {/* Saved Addresses */}
                  <div className="bg-white rounded-2xl border border-[#E4E2DC] p-6 space-y-5">
                    <h3 className="font-display font-bold text-xl">العناوين المحفوظة</h3>
                    <div className="space-y-2.5">
                      {user.addresses.map((addr) => (
                        <div key={addr.id} className="p-3.5 rounded-xl border border-[#ECEAE4] bg-[#FAFAF8]">
                          <div className="font-bold text-sm text-[#111315]">{addr.label}</div>
                          <div className="text-xs text-[#5B5E63] mt-0.5 leading-relaxed">
                            {addr.city} — {addr.area}، {addr.street}، مبنى {addr.building}
                            {addr.apartment ? `، شقة ${addr.apartment}` : ''}
                            {addr.notes ? ` · ${addr.notes}` : ''}
                          </div>
                        </div>
                      ))}
                    </div>
                    <form onSubmit={handleAddAddress} className="grid grid-cols-2 gap-3 pt-3 border-t border-[#F0EFEA]">
                      <input
                        required
                        placeholder="تسمية العنوان (المنزل / العمل)"
                        value={newAddress.label}
                        onChange={(e) => setNewAddress({ ...newAddress, label: e.target.value })}
                        className="rounded-xl border border-[#DBD8D0] px-3 py-2 text-sm"
                      />
                      <input
                        required
                        placeholder="المدينة (مثال: القاهرة)"
                        value={newAddress.city}
                        onChange={(e) => setNewAddress({ ...newAddress, city: e.target.value })}
                        className="rounded-xl border border-[#DBD8D0] px-3 py-2 text-sm"
                      />
                      <input
                        required
                        placeholder="المنطقة"
                        value={newAddress.area}
                        onChange={(e) => setNewAddress({ ...newAddress, area: e.target.value })}
                        className="rounded-xl border border-[#DBD8D0] px-3 py-2 text-sm"
                      />
                      <input
                        required
                        placeholder="الشارع"
                        value={newAddress.street}
                        onChange={(e) => setNewAddress({ ...newAddress, street: e.target.value })}
                        className="rounded-xl border border-[#DBD8D0] px-3 py-2 text-sm"
                      />
                      <input
                        required
                        placeholder="رقم المبنى / العمارة"
                        value={newAddress.building}
                        onChange={(e) => setNewAddress({ ...newAddress, building: e.target.value })}
                        className="rounded-xl border border-[#DBD8D0] px-3 py-2 text-sm"
                      />
                      <input
                        placeholder="الدور / الشقة (اختياري)"
                        value={newAddress.apartment}
                        onChange={(e) => setNewAddress({ ...newAddress, apartment: e.target.value })}
                        className="rounded-xl border border-[#DBD8D0] px-3 py-2 text-sm"
                      />
                      <input
                        placeholder="علامة مميزة أو تعليمات للمندوب (اختياري)"
                        value={newAddress.notes}
                        onChange={(e) => setNewAddress({ ...newAddress, notes: e.target.value })}
                        className="rounded-xl border border-[#DBD8D0] px-3 py-2 text-sm col-span-2"
                      />
                      <button
                        type="submit"
                        className="col-span-2 h-10 rounded-xl bg-[#111315] text-white text-sm font-semibold hover:bg-[#B85A14] transition-colors cursor-pointer"
                      >
                        حفظ العنوان الجديد
                      </button>
                    </form>
                  </div>

                  {/* Support & Complaints */}
                  <form
                    onSubmit={handleSubmitComplaint}
                    className="bg-white rounded-2xl border border-[#E4E2DC] p-6 space-y-4 h-fit"
                  >
                    <h3 className="font-display font-bold text-xl">الدعم والشكاوى</h3>
                    <p className="text-xs text-[#5B5E63]">
                      تصل رسالتك مباشرة لفريق خدمة عملاء مطاعم مصر والإدارة الرئيسية.
                    </p>
                    <input
                      required
                      placeholder="عنوان الطلب أو الشكوى"
                      value={complaintForm.subject}
                      onChange={(e) => setComplaintForm({ ...complaintForm, subject: e.target.value })}
                      className="w-full rounded-xl border border-[#DBD8D0] px-3.5 py-2.5 text-sm"
                    />
                    <textarea
                      required
                      rows={4}
                      placeholder="اشرح التفاصيل لنساعدك بأسرع وقت..."
                      value={complaintForm.message}
                      onChange={(e) => setComplaintForm({ ...complaintForm, message: e.target.value })}
                      className="w-full rounded-xl border border-[#DBD8D0] px-3.5 py-2.5 text-sm"
                    />
                    <button
                      type="submit"
                      className="w-full h-11 rounded-xl bg-[#111315] text-white text-sm font-semibold hover:bg-[#B85A14] transition-colors cursor-pointer"
                    >
                      إرسال طلب الدعم
                    </button>
                  </form>
                </div>
              </>
            )}
          </div>
        )}
      </main>

      {/* Mobile Bottom Thumb Navigation (<=15% sticky height cap) */}
      <nav className="md:hidden fixed bottom-0 left-0 right-0 z-30 h-16 bg-white/95 backdrop-blur-md border-t border-[#E4E2DC] grid grid-cols-4 no-print">
        {[
          { id: 'home' as const, label: 'الرئيسية', icon: Home },
          { id: 'orders' as const, label: 'طلباتي', icon: Clock },
          { id: 'favorites' as const, label: 'المفضلة', icon: Heart },
          { id: 'account' as const, label: 'حسابي', icon: User },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = view === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => (tab.id === 'account' && !user ? setAuthModalOpen(true) : setView(tab.id))}
              className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium cursor-pointer ${
                active ? 'text-[#B85A14]' : 'text-[#5B5E63]'
              }`}
            >
              <Icon className="w-5 h-5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Dish Customization Modal */}
      {dishModalItem && (
        <DishModal
          item={dishModalItem}
          restaurantName={activeRestaurant?.name || ''}
          onClose={() => setDishModalItem(null)}
          onAdd={handleAddToCart}
        />
      )}

      {/* Slide-over Cart & Checkout Drawer */}
      {cartOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex justify-start animate-fade-in"
          onClick={() => setCartOpen(false)}
        >
          <div
            className="w-full max-w-md bg-white h-full flex flex-col shadow-2xl animate-slide-up"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-5 border-b border-[#E4E2DC] flex items-center justify-between">
              <h2 className="font-display font-extrabold text-xl">سلة الطلب وإتمام الشراء</h2>
              <button onClick={() => setCartOpen(false)} className="p-2 rounded-lg hover:bg-[#F5F4F0] cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            {cart.length === 0 ? (
              <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-[#5B5E63]">
                <ShoppingBag className="w-12 h-12 opacity-30 mb-3" />
                <p className="font-display font-bold text-base text-[#111315]">سلتك فارغة حاليًا</p>
                <p className="text-xs mt-1">أضف وجبتك المفضلة للبدء.</p>
              </div>
            ) : (
              <>
                <div className="flex-1 overflow-y-auto p-5 space-y-5">
                  <div className="text-xs text-[#5B5E63]">
                    الطلب من: <strong className="text-[#111315]">{cartRestaurant?.name}</strong>
                  </div>

                  {/* Items */}
                  <div className="divide-y divide-[#F0EFEA]">
                    {cart.map((line) => (
                      <div key={line.id} className="py-3 flex gap-3">
                        <ImageWithFallback
                          src={line.menuItem.imageUrl}
                          alt={line.menuItem.name}
                          className="w-16 h-16 rounded-xl object-cover shrink-0 bg-[#F1F0EC]"
                        />
                        <div className="flex-1 min-w-0">
                          <div className="font-bold text-sm text-[#111315]">{line.menuItem.name}</div>
                          {line.selectedOptions.length > 0 && (
                            <div className="text-[11px] text-[#5B5E63] mt-0.5">
                              {line.selectedOptions.map((o) => o.optionName).join(' · ')}
                            </div>
                          )}
                          <div className="flex items-center justify-between mt-2">
                            <span className="font-bold text-sm text-[#B85A14] tabular-nums">
                              {formatEgp(line.unitPrice * line.quantity)}
                            </span>
                            <div className="flex items-center gap-1.5">
                              <button
                                onClick={() =>
                                  setCart((prev) =>
                                    prev.map((c) =>
                                      c.id === line.id ? { ...c, quantity: Math.max(1, c.quantity - 1) } : c
                                    )
                                  )
                                }
                                className="w-7 h-7 rounded-lg border border-[#DBD8D0] flex items-center justify-center cursor-pointer"
                              >
                                <Minus className="w-3 h-3" />
                              </button>
                              <span className="w-5 text-center text-xs font-bold tabular-nums">{line.quantity}</span>
                              <button
                                onClick={() =>
                                  setCart((prev) =>
                                    prev.map((c) => (c.id === line.id ? { ...c, quantity: c.quantity + 1 } : c))
                                  )
                                }
                                className="w-7 h-7 rounded-lg border border-[#DBD8D0] flex items-center justify-center cursor-pointer"
                              >
                                <Plus className="w-3 h-3" />
                              </button>
                              <button
                                onClick={() => setCart((prev) => prev.filter((c) => c.id !== line.id))}
                                className="w-7 h-7 rounded-lg text-[#B91C1C] hover:bg-[#FEF2F2] flex items-center justify-center cursor-pointer"
                                aria-label="حذف"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Recipient Details (Mandatory per order) */}
                  <div className="pt-4 border-t border-[#ECEAE4] space-y-2.5">
                    <div className="text-sm font-bold text-[#111315]">
                      بيانات المستلم وتفاصيل الطلب <span className="text-[#B85A14] text-xs font-semibold">(مطلوب في كل طلب)</span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div className="space-y-1">
                        <label className="text-xs font-semibold text-[#5B5E63]">الاسم الكامل *</label>
                        <input
                          required
                          value={checkoutName}
                          onChange={(e) => setCheckoutName(e.target.value)}
                          placeholder="أدخل اسم المستلم"
                          className="w-full h-10 rounded-xl border border-[#DBD8D0] px-3 text-sm bg-[#FAFAF8]"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-xs font-semibold text-[#5B5E63]">رقم الهاتف *</label>
                        <input
                          required
                          type="tel"
                          value={checkoutPhone}
                          onChange={(e) => setCheckoutPhone(e.target.value)}
                          placeholder="01xxxxxxxxx"
                          className="w-full h-10 rounded-xl border border-[#DBD8D0] px-3 text-sm bg-[#FAFAF8]"
                        />
                      </div>
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-semibold text-[#5B5E63]">ملاحظة للمطعم أو التوصيل</label>
                      <textarea
                        value={orderNotes}
                        onChange={(e) => setOrderNotes(e.target.value)}
                        rows={2}
                        placeholder="مثال: بدون بصل، الاتصال عند الوصول لبوابة العمارة..."
                        className="w-full rounded-xl border border-[#DBD8D0] px-3 py-2 text-sm bg-[#FAFAF8]"
                      />
                    </div>
                  </div>

                  {/* Fulfillment */}
                  <div className="pt-4 border-t border-[#ECEAE4] space-y-2.5">
                    <div className="text-sm font-bold text-[#111315]">طريقة الاستلام</div>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setFulfillmentType('restaurant_delivery')}
                        className={`p-3 rounded-xl border text-xs font-semibold cursor-pointer ${
                          fulfillmentType === 'restaurant_delivery'
                            ? 'border-[#111315] bg-[#111315] text-white'
                            : 'border-[#DBD8D0] bg-white text-[#111315]'
                        }`}
                      >
                        توصيل بواسطة المطعم
                      </button>
                      <button
                        type="button"
                        onClick={() => setFulfillmentType('pickup')}
                        className={`p-3 rounded-xl border text-xs font-semibold cursor-pointer ${
                          fulfillmentType === 'pickup'
                            ? 'border-[#111315] bg-[#111315] text-white'
                            : 'border-[#DBD8D0] bg-white text-[#111315]'
                        }`}
                      >
                        استلام من المطعم
                      </button>
                    </div>
                  </div>

                  {/* Full delivery address selector & inline creation */}
                  {fulfillmentType === 'restaurant_delivery' && user && (() => {
                    const selectedAddr =
                      user.addresses.find((a) => a.id === selectedAddressId) || user.addresses[0];
                    return (
                      <div className="space-y-2.5 pt-3 border-t border-[#ECEAE4]">
                        <div className="flex items-center justify-between">
                          <label className="text-sm font-bold text-[#111315] flex items-center gap-1.5">
                            <MapPin className="w-4 h-4 text-[#B85A14]" />
                            <span>عنوان التوصيل</span>
                          </label>
                          <button
                            type="button"
                            onClick={() => setShowCheckoutAddressForm((v) => !v)}
                            className="text-xs font-semibold text-[#B85A14] hover:underline cursor-pointer"
                          >
                            {showCheckoutAddressForm ? 'إلغاء' : '+ إضافة عنوان جديد'}
                          </button>
                        </div>

                        {user.addresses.length > 0 && !showCheckoutAddressForm && (
                          <>
                            <select
                              value={selectedAddr?.id || ''}
                              onChange={(e) => setSelectedAddressId(e.target.value)}
                              className="w-full h-10 rounded-xl border border-[#DBD8D0] px-3 text-sm bg-[#FAFAF8]"
                            >
                              {user.addresses.map((addr) => (
                                <option key={addr.id} value={addr.id}>
                                  {addr.label} — {addr.area}، {addr.street}
                                </option>
                              ))}
                            </select>
                            {selectedAddr && (
                              <div className="rounded-xl border border-[#ECEAE4] bg-[#FAFAF8] p-3 text-xs text-[#3C3F44] space-y-1 leading-relaxed">
                                <div className="font-bold text-[#111315]">{selectedAddr.label}</div>
                                <div>
                                  {selectedAddr.city} — {selectedAddr.area}، شارع {selectedAddr.street}، مبنى{' '}
                                  {selectedAddr.building}
                                  {selectedAddr.apartment ? `، شقة ${selectedAddr.apartment}` : ''}
                                </div>
                                {selectedAddr.notes && (
                                  <div className="text-[#5B5E63]">ملاحظات العنوان: {selectedAddr.notes}</div>
                                )}
                              </div>
                            )}
                          </>
                        )}

                        {(showCheckoutAddressForm || user.addresses.length === 0) && (
                          <form
                            onSubmit={handleAddAddress}
                            className="grid grid-cols-2 gap-2 p-3 rounded-xl border border-[#E4E2DC] bg-[#FAFAF8]"
                          >
                            <input
                              required
                              placeholder="التسمية (المنزل / العمل)"
                              value={newAddress.label}
                              onChange={(e) => setNewAddress({ ...newAddress, label: e.target.value })}
                              className="h-9 rounded-lg border border-[#DBD8D0] bg-white px-2.5 text-xs"
                            />
                            <input
                              required
                              placeholder="المدينة"
                              value={newAddress.city}
                              onChange={(e) => setNewAddress({ ...newAddress, city: e.target.value })}
                              className="h-9 rounded-lg border border-[#DBD8D0] bg-white px-2.5 text-xs"
                            />
                            <input
                              required
                              placeholder="المنطقة"
                              value={newAddress.area}
                              onChange={(e) => setNewAddress({ ...newAddress, area: e.target.value })}
                              className="h-9 rounded-lg border border-[#DBD8D0] bg-white px-2.5 text-xs"
                            />
                            <input
                              required
                              placeholder="الشارع"
                              value={newAddress.street}
                              onChange={(e) => setNewAddress({ ...newAddress, street: e.target.value })}
                              className="h-9 rounded-lg border border-[#DBD8D0] bg-white px-2.5 text-xs"
                            />
                            <input
                              required
                              placeholder="رقم المبنى / العمارة"
                              value={newAddress.building}
                              onChange={(e) => setNewAddress({ ...newAddress, building: e.target.value })}
                              className="h-9 rounded-lg border border-[#DBD8D0] bg-white px-2.5 text-xs"
                            />
                            <input
                              placeholder="الدور / الشقة"
                              value={newAddress.apartment}
                              onChange={(e) => setNewAddress({ ...newAddress, apartment: e.target.value })}
                              className="h-9 rounded-lg border border-[#DBD8D0] bg-white px-2.5 text-xs"
                            />
                            <input
                              placeholder="علامة مميزة أو تعليمات الوصول..."
                              value={newAddress.notes}
                              onChange={(e) => setNewAddress({ ...newAddress, notes: e.target.value })}
                              className="col-span-2 h-9 rounded-lg border border-[#DBD8D0] bg-white px-2.5 text-xs"
                            />
                            <button
                              type="submit"
                              className="col-span-2 h-9 rounded-lg bg-[#111315] hover:bg-[#B85A14] text-white text-xs font-semibold cursor-pointer"
                            >
                              حفظ العنوان واستخدامه
                            </button>
                          </form>
                        )}
                      </div>
                    );
                  })()}

                  {/* Scheduled time */}
                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold text-[#5B5E63]">موعد الطلب (اختياري)</label>
                    <select
                      value={scheduledFor}
                      onChange={(e) => setScheduledFor(e.target.value)}
                      className="w-full h-10 rounded-xl border border-[#DBD8D0] px-3 text-sm bg-[#FAFAF8]"
                    >
                      <option value="">فوري (في أقرب وقت)</option>
                      <option value="خلال ساعة">مجدول — خلال ساعة</option>
                      <option value="خلال ساعتين">مجدول — خلال ساعتين</option>
                      <option value="اليوم مساءً">مجدول — اليوم مساءً</option>
                    </select>
                  </div>

                  {/* Coupon */}
                  <div className="space-y-2 pt-3 border-t border-[#ECEAE4]">
                    <div className="flex gap-2">
                      <input
                        value={couponInput}
                        onChange={(e) => setCouponInput(e.target.value)}
                        placeholder="كود الخصم (مثال: MASR15)"
                        className="flex-1 h-10 rounded-xl border border-[#DBD8D0] px-3 text-sm bg-[#FAFAF8]"
                      />
                      <button
                        type="button"
                        onClick={handleApplyCoupon}
                        className="px-4 h-10 rounded-xl border border-[#111315] text-sm font-semibold hover:bg-[#111315] hover:text-white transition-colors cursor-pointer"
                      >
                        تطبيق
                      </button>
                    </div>
                    {appliedCoupon && (
                      <div className="text-xs text-[#0F766E] font-semibold">
                        تم تطبيق {appliedCoupon.code} — خصم {formatEgp(appliedCoupon.discountAmount)}
                      </div>
                    )}
                  </div>

                  {/* Payment Methods (Coming Soon Strictly Enforced) */}
                  <div className="pt-4 border-t border-[#ECEAE4] space-y-2.5">
                    <div className="flex items-center gap-2 text-sm font-bold text-[#111315]">
                      <CreditCard className="w-4 h-4 text-[#B85A14]" />
                      <span>طريقة الدفع</span>
                    </div>
                    <div className="space-y-2">
                      {homeData?.paymentMethods.map((pm) => {
                        const selected = paymentMethod === pm.id;
                        return (
                          <button
                            key={pm.id}
                            type="button"
                            onClick={() => handleSelectPayment(pm.id, pm.available, pm.unavailableMessage)}
                            className={`w-full text-right p-3.5 rounded-xl border transition-colors cursor-pointer ${
                              selected
                                ? pm.available
                                  ? 'border-[#111315] bg-[#FAFAF8]'
                                  : 'border-[#B45309] bg-[#FFFBEB]'
                                : 'border-[#E4E2DC] bg-white hover:border-[#C9C5BB]'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-bold text-sm text-[#111315]">{pm.label}</span>
                              {!pm.available && (
                                <span className="text-xs font-bold text-[#B45309]">
                                  {pm.statusTag || 'قريبًا'}
                                </span>
                              )}
                            </div>
                            <div className="text-xs text-[#5B5E63] mt-0.5">{pm.description}</div>
                          </button>
                        );
                      })}
                    </div>
                    {paymentNotice && (
                      <div className="rounded-xl bg-[#FFFBEB] border border-[#F59E0B]/40 text-[#92400E] px-3.5 py-2.5 text-sm font-semibold">
                        {paymentNotice}
                      </div>
                    )}
                  </div>

                  {checkoutError && (
                    <div className="rounded-xl bg-[#FEF2F2] text-[#B91C1C] px-3.5 py-2.5 text-sm font-medium">
                      {checkoutError}
                    </div>
                  )}
                </div>

                <div className="p-5 border-t border-[#E4E2DC] bg-[#FAFAF8] space-y-3">
                  <div className="space-y-1 text-sm">
                    <div className="flex justify-between text-[#5B5E63]">
                      <span>المجموع الفرعي</span>
                      <span className="tabular-nums">{formatEgp(cartSubtotal)}</span>
                    </div>
                    {discountAmount > 0 && (
                      <div className="flex justify-between text-[#0F766E]">
                        <span>خصم الكوبون</span>
                        <span className="tabular-nums">- {formatEgp(discountAmount)}</span>
                      </div>
                    )}
                    <div className="flex justify-between text-[#5B5E63]">
                      <span>رسوم توصيل المطعم</span>
                      <span className="tabular-nums">{deliveryFee === 0 ? 'مجاني' : formatEgp(deliveryFee)}</span>
                    </div>
                    <div className="flex justify-between text-[#5B5E63]">
                      <span>رسوم الخدمة</span>
                      <span className="tabular-nums">{formatEgp(serviceFee)}</span>
                    </div>
                    <div className="flex justify-between font-display font-extrabold text-lg text-[#111315] pt-2 border-t border-[#E4E2DC]">
                      <span>الإجمالي النهائي</span>
                      <span className="tabular-nums">{formatEgp(cartTotal)}</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={placingOrder || cartRestaurant?.acceptingOrders === false}
                    onClick={handlePlaceOrder}
                    className="w-full h-12 rounded-xl bg-[#B85A14] hover:bg-[#94450B] text-white font-bold text-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                  >
                    {cartRestaurant?.acceptingOrders === false
                      ? 'المطعم مغلق مؤقتًا حاليًا'
                      : placingOrder
                        ? 'جارٍ إرسال الطلب...'
                        : user
                          ? 'تأكيد وإرسال الطلب'
                          : 'سجّل دخولك لإتمام الطلب'}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Auth Modal */}
      {authModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-center justify-center p-4 animate-fade-in"
          onClick={() => setAuthModalOpen(false)}
        >
          <div
            className="w-full max-w-md bg-white rounded-3xl p-6 sm:p-7 shadow-2xl space-y-5 animate-slide-up"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <BrandMark compact />
              <button onClick={() => setAuthModalOpen(false)} className="p-1.5 rounded-lg hover:bg-[#F5F4F0] cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div>
              <h2 className="font-display font-extrabold text-2xl">
                {authMode === 'register' ? 'إنشاء حساب عميل جديد' : 'تسجيل الدخول'}
              </h2>
              <p className="text-xs text-[#5B5E63] mt-1">
                احفظ عناوينك وتابع طلباتك لحظيًا واكسب نقاط الولاء مع كل طلب.
              </p>
            </div>
            <div className="grid grid-cols-2 p-1 rounded-xl bg-[#F1F0EC]">
              <button
                type="button"
                onClick={() => setAuthMode('register')}
                className={`py-2 rounded-lg text-sm font-semibold cursor-pointer ${authMode === 'register' ? 'bg-white shadow-xs' : 'text-[#5B5E63]'}`}
              >
                حساب جديد
              </button>
              <button
                type="button"
                onClick={() => setAuthMode('login')}
                className={`py-2 rounded-lg text-sm font-semibold cursor-pointer ${authMode === 'login' ? 'bg-white shadow-xs' : 'text-[#5B5E63]'}`}
              >
                دخول
              </button>
            </div>
            <form onSubmit={handleAuthSubmit} className="space-y-3">
              {authMode === 'register' && (
                <>
                  <input
                    required
                    placeholder="الاسم الكامل"
                    value={authForm.name}
                    onChange={(e) => setAuthForm({ ...authForm, name: e.target.value })}
                    className="w-full h-11 rounded-xl border border-[#DBD8D0] px-3.5 text-sm"
                  />
                  <input
                    required
                    placeholder="رقم الهاتف (01xxxxxxxxx)"
                    value={authForm.phone}
                    onChange={(e) => setAuthForm({ ...authForm, phone: e.target.value })}
                    className="w-full h-11 rounded-xl border border-[#DBD8D0] px-3.5 text-sm"
                  />
                </>
              )}
              <input
                required
                type="email"
                placeholder="البريد الإلكتروني"
                value={authForm.email}
                onChange={(e) => setAuthForm({ ...authForm, email: e.target.value })}
                className="w-full h-11 rounded-xl border border-[#DBD8D0] px-3.5 text-sm"
              />
              <input
                required
                type="password"
                placeholder="كلمة المرور"
                value={authForm.password}
                onChange={(e) => setAuthForm({ ...authForm, password: e.target.value })}
                className="w-full h-11 rounded-xl border border-[#DBD8D0] px-3.5 text-sm"
              />
              {authError && (
                <div className="rounded-xl bg-[#FEF2F2] text-[#B91C1C] px-3.5 py-2 text-xs font-medium">
                  {authError}
                </div>
              )}
              <button
                type="submit"
                className="w-full h-12 rounded-xl bg-[#111315] hover:bg-[#B85A14] text-white font-bold text-sm transition-colors cursor-pointer"
              >
                {authMode === 'register' ? 'إنشاء الحساب والمتابعة' : 'تسجيل الدخول'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Toast Notification */}
      {toast && (
        <div className="fixed bottom-20 md:bottom-6 left-1/2 -translate-x-1/2 z-50 px-5 py-3 rounded-xl bg-[#111315] text-white text-sm font-semibold shadow-xl animate-slide-up whitespace-nowrap">
          {toast}
        </div>
      )}
    </div>
  );
}
