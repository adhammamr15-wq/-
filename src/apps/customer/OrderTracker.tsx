import { CheckCircle2, Printer, RotateCcw, XCircle } from 'lucide-react';
import type { Order } from '../../../shared-backend/types.ts';
import {
  formatDateTime,
  formatEgp,
  STATUS_LABELS_AR,
  STATUS_TONE,
  TRACKING_STEPS,
} from '../../lib/format.ts';

export function OrderTracker({
  order,
  onCancel,
  onReorder,
}: {
  order: Order;
  onCancel?: (orderId: string) => void;
  onReorder?: (order: Order) => void;
}) {
  const isRejectedOrCancelled = order.status === 'cancelled' || order.status === 'rejected';
  const currentIdx = TRACKING_STEPS.indexOf(order.status);
  const canCancel = ['received', 'awaiting_confirmation'].includes(order.status);

  return (
    <div className="bg-white rounded-2xl border border-[#E4E2DC] p-5 sm:p-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="text-xs text-[#5B5E63] tabular-nums">
            طلب رقم {order.orderNumber} · {formatDateTime(order.createdAt)}
          </div>
          <h3 className="font-display font-bold text-lg text-[#111315] mt-0.5">
            {order.restaurantName}
          </h3>
          <div className="text-xs text-[#5B5E63] mt-0.5">
            {order.branchName} ·{' '}
            {order.fulfillmentType === 'pickup' ? 'استلام من الفرع' : 'توصيل بواسطة المطعم'}
          </div>
          {order.fulfillmentType === 'restaurant_delivery' && order.address && (
            <div className="text-xs text-[#3C3F44] mt-1.5 leading-relaxed">
              <strong>العنوان ({order.address.label}):</strong> {order.address.city} — {order.address.area}،{' '}
              {order.address.street}، مبنى {order.address.building}
              {order.address.apartment ? `، شقة ${order.address.apartment}` : ''}
              {order.address.notes ? ` (${order.address.notes})` : ''}
            </div>
          )}
        </div>
        <div className="text-left">
          <div className={`text-sm font-bold ${STATUS_TONE[order.status]}`}>
            {STATUS_LABELS_AR[order.status]}
          </div>
          <div className="text-sm font-bold text-[#111315] tabular-nums mt-0.5">
            {formatEgp(order.total)}
          </div>
        </div>
      </div>

      {/* 7-Step Horizontal / Stacked Real-Time Progress */}
      {isRejectedOrCancelled ? (
        <div className="flex items-center gap-3 rounded-xl bg-[#FEF2F2] text-[#B91C1C] px-4 py-3 text-sm font-medium">
          <XCircle className="w-5 h-5 shrink-0" />
          <span>
            {STATUS_LABELS_AR[order.status]}
            {order.rejectionReason || order.cancellationReason
              ? ` — ${order.rejectionReason || order.cancellationReason}`
              : ''}
          </span>
        </div>
      ) : (
        <div className="space-y-3 pt-2">
          <div className="grid grid-cols-7 gap-1.5">
            {TRACKING_STEPS.map((step, idx) => {
              const done = idx <= currentIdx;
              return (
                <div
                  key={step}
                  title={STATUS_LABELS_AR[step]}
                  className={`h-2 rounded-full transition-colors duration-300 ${
                    done ? 'bg-[#0F766E]' : 'bg-[#EAE8E2]'
                  }`}
                />
              );
            })}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 text-xs">
            {TRACKING_STEPS.map((step, idx) => {
              const done = idx <= currentIdx;
              const active = idx === currentIdx;
              return (
                <div
                  key={step}
                  className={`flex items-center gap-1.5 ${
                    active
                      ? 'text-[#111315] font-bold'
                      : done
                      ? 'text-[#0F766E]'
                      : 'text-[#8C8F94]'
                  }`}
                >
                  <CheckCircle2 className={`w-3.5 h-3.5 shrink-0 ${done ? 'opacity-100' : 'opacity-30'}`} />
                  <span className="truncate">{STATUS_LABELS_AR[step]}</span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Order Items Summary */}
      <div className="pt-4 border-t border-[#F0EFEA] space-y-2">
        {order.items.map((item) => (
          <div key={item.id} className="flex items-start justify-between gap-3 text-sm">
            <div>
              <span className="font-semibold text-[#111315] tabular-nums">{item.quantity}×</span>{' '}
              <span className="text-[#111315]">{item.name}</span>
              {item.selectedOptions.length > 0 && (
                <div className="text-xs text-[#5B5E63] mt-0.5">
                  {item.selectedOptions.map((o) => o.optionName).join(' · ')}
                </div>
              )}
            </div>
            <span className="font-medium text-[#111315] tabular-nums whitespace-nowrap">
              {formatEgp(item.lineTotal)}
            </span>
          </div>
        ))}
      </div>

      {/* Totals Breakdown */}
      <div className="pt-3 border-t border-[#F0EFEA] grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs text-[#5B5E63]">
        <div>
          المجموع الفرعي:{' '}
          <strong className="text-[#111315] tabular-nums">{formatEgp(order.subtotal)}</strong>
        </div>
        {order.discountAmount > 0 && (
          <div>
            الخصم ({order.couponCode}):{' '}
            <strong className="text-[#0F766E] tabular-nums">- {formatEgp(order.discountAmount)}</strong>
          </div>
        )}
        <div>
          التوصيل:{' '}
          <strong className="text-[#111315] tabular-nums">
            {order.deliveryFee === 0 ? 'مجاني (استلام)' : formatEgp(order.deliveryFee)}
          </strong>
        </div>
        <div>
          الخدمة:{' '}
          <strong className="text-[#111315] tabular-nums">{formatEgp(order.serviceFee)}</strong>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[#F0EFEA] no-print">
        <div className="text-xs text-[#5B5E63]">
          طريقة الدفع:{' '}
          <strong className="text-[#111315]">
            {order.paymentMethod === 'pay_at_pickup'
              ? 'الدفع عند استلام الطلب من المطعم'
              : 'الدفع عند الاستلام'}
          </strong>
          {order.status === 'completed' && (
            <span className="text-[#0F766E] mr-2">
              · نقاط مكتسبة: +{order.loyaltyPointsEarned}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {canCancel && onCancel && (
            <button
              type="button"
              onClick={() => onCancel(order.id)}
              className="px-3 py-1.5 rounded-lg text-xs font-semibold text-[#B91C1C] hover:bg-[#FEF2F2] transition-colors cursor-pointer"
            >
              إلغاء الطلب
            </button>
          )}
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-[#111315] border border-[#DBD8D0] hover:bg-[#FAFAF8] cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>طباعة الفاتورة</span>
          </button>
          {onReorder && (
            <button
              type="button"
              onClick={() => onReorder(order)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#111315] text-white hover:bg-[#B85A14] transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>إعادة الطلب</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
