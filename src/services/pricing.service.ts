export const DELIVERY_FEE = 30;
export const TAX_RATE = 0.05;

export function calculatePrice(subtotal: number): { subtotal: number; deliveryFee: number; taxes: number; total: number } {
  const deliveryFee = subtotal > 0 ? DELIVERY_FEE : 0;
  const taxes = Math.round(subtotal * TAX_RATE);
  return { subtotal, deliveryFee, taxes, total: subtotal + deliveryFee + taxes };
}
