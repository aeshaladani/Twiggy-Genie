/**
 * Centralized pricing constants and calculation.
 * All money values are integer paise.
 */

export const DELIVERY_FEE_PAISE = 3000; // ₹30
export const GST_RATE = 0.05; // 5% GST
export const HIGH_BUDGET_THRESHOLD_PAISE = 200000; // ₹2,000

export interface PricingConfig {
  deliveryFeePaise?: number;
  gstRate?: number;
}

export interface OrderPricing {
  subtotalPaise: number;
  deliveryFeePaise: number;
  taxPaise: number;
  totalPaise: number;
}

export function calculateOrderPricing(
  items: ReadonlyArray<{ unitPricePaise: number; quantity: number }>,
  config: PricingConfig = {},
): OrderPricing {
  const deliveryFeePaise = items.length > 0 ? (config.deliveryFeePaise ?? DELIVERY_FEE_PAISE) : 0;
  const gstRate = config.gstRate ?? GST_RATE;

  let subtotalPaise = 0;
  for (const item of items) {
    subtotalPaise += item.unitPricePaise * item.quantity;
  }

  const taxPaise = Math.round(subtotalPaise * gstRate);
  const totalPaise = subtotalPaise + deliveryFeePaise + taxPaise;

  return {
    subtotalPaise,
    deliveryFeePaise,
    taxPaise,
    totalPaise,
  };
}
