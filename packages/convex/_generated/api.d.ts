/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as auth from "../auth.js";
import type * as authAdapterCompatibility from "../authAdapterCompatibility.js";
import type * as blog from "../blog.js";
import type * as contactRateLimits from "../contactRateLimits.js";
import type * as convex__generated_api from "../convex/_generated/api.js";
import type * as convex__generated_server from "../convex/_generated/server.js";
import type * as crons from "../crons.js";
import type * as deals from "../deals.js";
import type * as http from "../http.js";
import type * as indexNow from "../indexNow.js";
import type * as leafletAliases from "../leafletAliases.js";
import type * as leafletAnalyze from "../leafletAnalyze.js";
import type * as leafletFeedback from "../leafletFeedback.js";
import type * as leafletGemini from "../leafletGemini.js";
import type * as leafletIgnored from "../leafletIgnored.js";
import type * as legal from "../legal.js";
import type * as lib_dealIngredientCounts from "../lib/dealIngredientCounts.js";
import type * as lib_expandGroupDeals from "../lib/expandGroupDeals.js";
import type * as lib_expandPromotionRelations from "../lib/expandPromotionRelations.js";
import type * as lib_leafletCategoryMap from "../lib/leafletCategoryMap.js";
import type * as lib_leafletDates from "../lib/leafletDates.js";
import type * as lib_leafletGeminiDiagnostics from "../lib/leafletGeminiDiagnostics.js";
import type * as lib_leafletLimits from "../lib/leafletLimits.js";
import type * as lib_leafletNormalization from "../lib/leafletNormalization.js";
import type * as lib_leafletOfferFilter from "../lib/leafletOfferFilter.js";
import type * as lib_leafletPdf from "../lib/leafletPdf.js";
import type * as lib_leafletProductMatch from "../lib/leafletProductMatch.js";
import type * as lib_leafletRetry from "../lib/leafletRetry.js";
import type * as lib_newsletterRecipient from "../lib/newsletterRecipient.js";
import type * as lib_newsletterUnsubscribe from "../lib/newsletterUnsubscribe.js";
import type * as lib_pushDelivery from "../lib/pushDelivery.js";
import type * as lib_requireAdmin from "../lib/requireAdmin.js";
import type * as notifications from "../notifications.js";
import type * as products from "../products.js";
import type * as promotionGroups from "../promotionGroups.js";
import type * as promotionProductRelations from "../promotionProductRelations.js";
import type * as recipeImports from "../recipeImports.js";
import type * as recipes from "../recipes.js";
import type * as userDashboard from "../userDashboard.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  auth: typeof auth;
  authAdapterCompatibility: typeof authAdapterCompatibility;
  blog: typeof blog;
  contactRateLimits: typeof contactRateLimits;
  "convex/_generated/api": typeof convex__generated_api;
  "convex/_generated/server": typeof convex__generated_server;
  crons: typeof crons;
  deals: typeof deals;
  http: typeof http;
  indexNow: typeof indexNow;
  leafletAliases: typeof leafletAliases;
  leafletAnalyze: typeof leafletAnalyze;
  leafletFeedback: typeof leafletFeedback;
  leafletGemini: typeof leafletGemini;
  leafletIgnored: typeof leafletIgnored;
  legal: typeof legal;
  "lib/dealIngredientCounts": typeof lib_dealIngredientCounts;
  "lib/expandGroupDeals": typeof lib_expandGroupDeals;
  "lib/expandPromotionRelations": typeof lib_expandPromotionRelations;
  "lib/leafletCategoryMap": typeof lib_leafletCategoryMap;
  "lib/leafletDates": typeof lib_leafletDates;
  "lib/leafletGeminiDiagnostics": typeof lib_leafletGeminiDiagnostics;
  "lib/leafletLimits": typeof lib_leafletLimits;
  "lib/leafletNormalization": typeof lib_leafletNormalization;
  "lib/leafletOfferFilter": typeof lib_leafletOfferFilter;
  "lib/leafletPdf": typeof lib_leafletPdf;
  "lib/leafletProductMatch": typeof lib_leafletProductMatch;
  "lib/leafletRetry": typeof lib_leafletRetry;
  "lib/newsletterRecipient": typeof lib_newsletterRecipient;
  "lib/newsletterUnsubscribe": typeof lib_newsletterUnsubscribe;
  "lib/pushDelivery": typeof lib_pushDelivery;
  "lib/requireAdmin": typeof lib_requireAdmin;
  notifications: typeof notifications;
  products: typeof products;
  promotionGroups: typeof promotionGroups;
  promotionProductRelations: typeof promotionProductRelations;
  recipeImports: typeof recipeImports;
  recipes: typeof recipes;
  userDashboard: typeof userDashboard;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  betterAuth: import("@convex-dev/better-auth/_generated/component.js").ComponentApi<"betterAuth">;
};
