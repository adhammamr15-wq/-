import { Check, Minus, Plus, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { MenuItem, OrderSelectedOption } from '../../../shared-backend/types.ts';
import { ImageWithFallback } from '../../components/ImageWithFallback.tsx';
import { formatEgp } from '../../lib/format.ts';

export interface CartDraft {
  id: string;
  restaurantId: string;
  restaurantName: string;
  menuItem: MenuItem;
  quantity: number;
  selectedOptionIds: string[];
  selectedOptions: OrderSelectedOption[];
  unitPrice: number;
  notes: string;
}

export function DishModal({
  item,
  restaurantName,
  onClose,
  onAdd,
}: {
  item: MenuItem;
  restaurantName: string;
  onClose: () => void;
  onAdd: (draft: CartDraft) => void;
}) {
  const [selectedByGroup, setSelectedByGroup] = useState<Record<string, string[]>>(() => {
    const init: Record<string, string[]> = {};
    for (const grp of item.customizationGroups) {
      if (grp.required && grp.options.length > 0) {
        const firstAvailable = grp.options.find((o) => o.isAvailable);
        if (firstAvailable) init[grp.id] = [firstAvailable.id];
      } else {
        init[grp.id] = [];
      }
    }
    return init;
  });
  const [quantity, setQuantity] = useState(1);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');

  const { selectedOptions, unitPrice, selectedOptionIds } = useMemo(() => {
    const opts: OrderSelectedOption[] = [];
    const ids: string[] = [];
    let delta = 0;
    for (const grp of item.customizationGroups) {
      const picked = selectedByGroup[grp.id] || [];
      for (const optId of picked) {
        const opt = grp.options.find((o) => o.id === optId);
        if (!opt) continue;
        ids.push(opt.id);
        delta += opt.priceDelta;
        opts.push({
          groupId: grp.id,
          groupName: grp.name,
          optionId: opt.id,
          optionName: opt.name,
          priceDelta: opt.priceDelta,
        });
      }
    }
    return {
      selectedOptions: opts,
      selectedOptionIds: ids,
      unitPrice: Math.max(0, item.basePrice + delta),
    };
  }, [item, selectedByGroup]);

  const toggleOption = (groupId: string, optionId: string, type: 'single' | 'multiple', maxSelect: number) => {
    setError('');
    setSelectedByGroup((prev) => {
      const current = prev[groupId] || [];
      if (type === 'single') {
        return { ...prev, [groupId]: current.includes(optionId) ? [] : [optionId] };
      }
      if (current.includes(optionId)) {
        return { ...prev, [groupId]: current.filter((id) => id !== optionId) };
      }
      if (current.length >= maxSelect) {
        setError(`يمكنك اختيار ${maxSelect} إضافات كحد أقصى في هذه المجموعة.`);
        return prev;
      }
      return { ...prev, [groupId]: [...current, optionId] };
    });
  };

  const handleConfirm = () => {
    for (const grp of item.customizationGroups) {
      const picked = selectedByGroup[grp.id] || [];
      if (grp.required && picked.length < Math.max(1, grp.minSelect)) {
        setError(`يرجى تحديد اختيار مطلوب في "${grp.name}".`);
        return;
      }
    }
    onAdd({
      id: `${item.id}_${selectedOptionIds.sort().join('-')}_${Date.now()}`,
      restaurantId: item.restaurantId,
      restaurantName,
      menuItem: item,
      quantity,
      selectedOptionIds,
      selectedOptions,
      unitPrice,
      notes: notes.trim(),
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-xs p-0 sm:p-4 animate-fade-in"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-xl max-h-[92vh] bg-white rounded-t-3xl sm:rounded-3xl overflow-hidden flex flex-col shadow-2xl animate-slide-up"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="relative aspect-[16/10] bg-[#F1F0EC] shrink-0">
          <ImageWithFallback
            src={item.imageUrl}
            alt={item.name}
            className="w-full h-full object-cover"
          />
          <button
            onClick={onClose}
            aria-label="إغلاق"
            className="absolute top-4 left-4 w-10 h-10 rounded-full bg-white/95 text-[#111315] flex items-center justify-center shadow-md hover:bg-white cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="overflow-y-auto p-6 flex-1 space-y-6">
          <div>
            <div className="text-xs text-[#5B5E63] mb-1">
              {item.category} · {item.prepMinutes} دقيقة تحضير
              {item.calories ? ` · ${item.calories} سعرة` : ''}
            </div>
            <h3 className="font-display font-extrabold text-2xl text-[#111315]">{item.name}</h3>
            <p className="text-sm leading-relaxed text-[#5B5E63] mt-1.5">{item.description}</p>
            <div className="text-lg font-bold text-[#B85A14] mt-2 tabular-nums">
              {formatEgp(item.basePrice)}
            </div>
          </div>

          {item.customizationGroups.map((grp) => {
            const picked = selectedByGroup[grp.id] || [];
            return (
              <div key={grp.id} className="pt-5 border-t border-[#ECEAE4]">
                <div className="flex items-center justify-between mb-3">
                  <div>
                    <h4 className="font-display font-bold text-base text-[#111315]">{grp.name}</h4>
                    <p className="text-xs text-[#5B5E63]">
                      {grp.type === 'single' ? 'اختيار واحد' : `اختر حتى ${grp.maxSelect}`}
                    </p>
                  </div>
                  <span className={`text-xs font-semibold ${grp.required ? 'text-[#B85A14]' : 'text-[#5B5E63]'}`}>
                    {grp.required ? 'مطلوب' : 'اختياري'}
                  </span>
                </div>

                <div className="divide-y divide-[#F2F1EC]">
                  {grp.options.map((opt) => {
                    const active = picked.includes(opt.id);
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={!opt.isAvailable}
                        onClick={() => toggleOption(grp.id, opt.id, grp.type, grp.maxSelect)}
                        className="w-full py-3 flex items-center justify-between gap-3 text-right hover:bg-[#FAFAF8] rounded-lg px-2 transition-colors disabled:opacity-45 cursor-pointer"
                      >
                        <div className="flex items-center gap-3">
                          <span
                            className={`w-5 h-5 flex items-center justify-center border transition-colors ${
                              grp.type === 'single' ? 'rounded-full' : 'rounded-md'
                            } ${
                              active
                                ? 'bg-[#B85A14] border-[#B85A14] text-white'
                                : 'border-[#C9C5BB] bg-white'
                            }`}
                          >
                            {active && <Check className="w-3.5 h-3.5" />}
                          </span>
                          <span className="text-sm font-medium text-[#111315]">{opt.name}</span>
                        </div>
                        <span className="text-sm text-[#5B5E63] tabular-nums whitespace-nowrap">
                          {opt.priceDelta === 0
                            ? 'مشمول'
                            : opt.priceDelta > 0
                            ? `+ ${formatEgp(opt.priceDelta)}`
                            : formatEgp(opt.priceDelta)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}

          <div className="pt-5 border-t border-[#ECEAE4]">
            <label className="block font-display font-bold text-sm text-[#111315] mb-2">
              ملاحظات خاصة للمطبخ
            </label>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={2}
              placeholder="مثال: بدون بصل، الصلصة جانبية..."
              className="w-full rounded-xl border border-[#DBD8D0] bg-[#FAFAF8] px-3.5 py-2.5 text-sm resize-none focus:border-[#B85A14] focus:bg-white"
            />
          </div>

          {error && (
            <div className="rounded-xl bg-[#FEF2F2] text-[#B91C1C] px-4 py-2.5 text-sm font-medium">
              {error}
            </div>
          )}
        </div>

        <div className="p-4 sm:p-5 border-t border-[#ECEAE4] bg-white flex items-center gap-3 shrink-0">
          <div className="flex items-center gap-2 border border-[#DBD8D0] rounded-xl px-1.5 py-1.5 bg-[#FAFAF8]">
            <button
              type="button"
              onClick={() => setQuantity((q) => Math.max(1, q - 1))}
              className="w-9 h-9 rounded-lg flex items-center justify-center hover:bg-white cursor-pointer"
              aria-label="تقليل الكمية"
            >
              <Minus className="w-4 h-4" />
            </button>
            <span className="w-7 text-center font-bold tabular-nums">{quantity}</span>
            <button
              type="button"
              onClick={() => setQuantity((q) => q + 1)}
              className="w-9 h-9 rounded-lg flex items-center justify-center hover:bg-white cursor-pointer"
              aria-label="زيادة الكمية"
            >
              <Plus className="w-4 h-4" />
            </button>
          </div>

          <button
            type="button"
            onClick={handleConfirm}
            className="flex-1 h-12 rounded-xl bg-[#111315] hover:bg-[#B85A14] text-white font-semibold text-sm flex items-center justify-between px-5 transition-colors cursor-pointer"
          >
            <span>إضافة إلى السلة</span>
            <span className="tabular-nums font-bold">{formatEgp(unitPrice * quantity)}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
