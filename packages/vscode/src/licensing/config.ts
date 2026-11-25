/**
 * Where licences are sold and checked. Fill these in once the Lemon Squeezy store exists:
 * - CHECKOUT_URL: the product's checkout link ("Share" → checkout URL in Lemon Squeezy).
 * - PRODUCT_ID: the product's id, so keys from other Lemon Squeezy products are refused.
 */
export const CHECKOUT_URL = "";
export const PRODUCT_ID: number | undefined = undefined;

/** Lemon Squeezy's public licence API. Tests point it at a local stand-in (CODESTUDY_LICENSE_API). */
export const LICENSE_API = process.env.CODESTUDY_LICENSE_API || "https://api.lemonsqueezy.com";

export const PRICE = "$20";

/** How often an unlicensed commercial user is reminded. */
export const REMINDER_DAYS = 7;
