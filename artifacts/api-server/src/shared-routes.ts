import { z } from 'zod';
import { insertMessageSchema, insertUserProfileSchema, insertEventAttendanceSchema } from '@workspace/db';

// Defined as plain z.object() to avoid drizzle-zod/zod version mismatch
// (drizzle-zod 0.8.3 pairs with a different zod peer than the workspace uses,
//  causing "expected a Zod schema" errors when mixing drizzle schemas with our z.* calls)
const createEventInput = z.object({
  title: z.string(),
  description: z.string(),
  location: z.string(),
  areaCode: z.string().optional().nullable(),
  date: z.coerce.date(),
  vendorSpaces: z.number().optional().nullable(),
  boothWidth: z.number().int().positive().optional().nullable(),
  boothDepth: z.number().int().positive().optional().nullable(),
  spotPrice: z.number().optional().nullable(),
  registrationCode: z.string().optional().nullable(),
  vendorRegistrationType: z.string().optional().nullable(),
  vendorRegistrationUrl: z.string().optional().nullable(),
  bannerUrl: z.string().optional().nullable(),
  contactEmail: z.string().optional().nullable(),
  eventWebsiteUrl: z.string().optional().nullable(),
  // Category was missing here: zod strips unknown keys, so the create form's
  // category was silently dropped before storage even though the client sends
  // it, the events table has the column, and Edit (PATCH allowlist) stores
  // it fine. One-line fix; no schema change.
  category: z.string().optional().nullable(),
  canceledAt: z.coerce.date().optional().nullable(),
  endTime: z.string().optional().nullable(),
  extraDates: z.array(z.object({ date: z.string(), endTime: z.string().optional().nullable() })).optional(),
  notifyMessage: z.string().max(160).optional(),
});

const createVendorPostInput = z.object({
  itemsDescription: z.string(),
  imageUrl: z.string().optional().nullable(),
  imageUrls: z.array(z.string()).optional().nullable(),
  isVendorPro: z.boolean().optional().nullable(),
});

export const errorSchemas = {
  validation: z.object({ message: z.string(), field: z.string().optional() }),
  notFound: z.object({ message: z.string() }),
  unauthorized: z.object({ message: z.string() }),
};

export const PRO_TIERS = {
  vendor_pro: { label: 'VendorGrid Pro', price: 1495, displayPrice: '$14.95' },
} as const;

// Vendor categories — profile-level (user_profiles.category). Vendors pick
// one in setup and on their profile; organizers see the tally per category
// on the event manage page. "Event Coordinator" covers organizers so the
// same list works for every profile type.
export const VENDOR_CATEGORIES = [
  "Baked Goods & Food",
  "Crafts & Handmade",
  "Jewelry",
  "Art & Photography",
  "Clothing & Accessories",
  "Home & Decor",
  "Health & Beauty",
  "Toys & Games",
  "Plants & Garden",
  "Services",
  "Other",
  "Event Coordinator",
] as const;

// Organizer cost categories for the per-event cost log on the manage page.
// "custom" entries carry a free-text label typed by the organizer.
export const EVENT_COST_CATEGORIES = [
  { value: "space_rental", label: "Event space rental" },
  { value: "marketing", label: "Marketing" },
  { value: "supplies", label: "Supplies" },
  { value: "decorations", label: "Decorations" },
  { value: "custom", label: "Custom" },
] as const;

export const api = {
  profile: {
    get: { method: 'GET' as const, path: '/api/profile' as const, responses: { 200: z.any() } },
    getById: { method: 'GET' as const, path: '/api/profile/:userId' as const, responses: { 200: z.any() } },
    upsert: { method: 'POST' as const, path: '/api/profile' as const, input: insertUserProfileSchema, responses: { 200: z.any() } },
    completeOnboarding: { method: 'POST' as const, path: '/api/profile/onboarding' as const, responses: { 200: z.any() } },
  },
  events: {
    list: { method: 'GET' as const, path: '/api/events' as const, responses: { 200: z.array(z.any()) } },
    states: { method: 'GET' as const, path: '/api/events/states' as const, responses: { 200: z.array(z.any()) } },
    get: { method: 'GET' as const, path: '/api/events/:id' as const, responses: { 200: z.any(), 404: errorSchemas.notFound } },
    create: { method: 'POST' as const, path: '/api/events' as const, input: createEventInput, responses: { 201: z.any() } },
    delete: { method: 'DELETE' as const, path: '/api/events/:id' as const, responses: { 204: z.void() } },
  },
  attendance: {
    setStatus: { method: 'POST' as const, path: '/api/events/:eventId/attendance' as const, input: z.object({ status: z.enum(['attending', 'interested']) }), responses: { 200: z.any() } },
    removeStatus: { method: 'DELETE' as const, path: '/api/events/:eventId/attendance' as const, responses: { 204: z.void() } },
  },
  vendorPosts: {
    listByEvent: { method: 'GET' as const, path: '/api/events/:eventId/posts' as const, responses: { 200: z.array(z.any()) } },
    create: { method: 'POST' as const, path: '/api/events/:eventId/posts' as const, input: createVendorPostInput, responses: { 201: z.any() } },
  },
  messages: {
    list: { method: 'GET' as const, path: '/api/messages' as const, responses: { 200: z.array(z.any()) } },
    create: { method: 'POST' as const, path: '/api/messages' as const, input: insertMessageSchema, responses: { 201: z.any() } },
  },
  notifications: {
    list: { method: 'GET' as const, path: '/api/notifications' as const, responses: { 200: z.array(z.any()) } },
    send: { method: 'POST' as const, path: '/api/notifications/send' as const, input: z.object({ eventId: z.number().optional(), title: z.string(), message: z.string() }), responses: { 200: z.any() } },
    markRead: { method: 'PATCH' as const, path: '/api/notifications/:id/read' as const, responses: { 200: z.any() } },
    markAllRead: { method: 'POST' as const, path: '/api/notifications/read-all' as const, responses: { 200: z.any() } },
    unreadCount: { method: 'GET' as const, path: '/api/notifications/unread-count' as const, responses: { 200: z.any() } },
  },
  dm: {
    send: { method: 'POST' as const, path: '/api/dm' as const, input: z.object({ recipientId: z.string(), content: z.string() }), responses: { 201: z.any() } },
    inbox: { method: 'GET' as const, path: '/api/dm' as const, responses: { 200: z.array(z.any()) } },
    thread: { method: 'GET' as const, path: '/api/dm/thread/:userId' as const, responses: { 200: z.array(z.any()) } },
    markThreadRead: { method: 'POST' as const, path: '/api/dm/thread/:userId/read' as const, responses: { 200: z.any() } },
    unreadCount: { method: 'GET' as const, path: '/api/dm/unread-count' as const, responses: { 200: z.any() } },
  },
  users: {
    search: { method: 'GET' as const, path: '/api/users/search' as const, responses: { 200: z.array(z.any()) } },
  },
  eventMap: {
    get: { method: 'GET' as const, path: '/api/events/:id/map' as const, responses: { 200: z.any() } },
    save: { method: 'PUT' as const, path: '/api/events/:id/map' as const, input: z.object({ mapData: z.any() }), responses: { 200: z.any() } },
  },
  vendorRegistrations: {
    listByEvent: { method: 'GET' as const, path: '/api/events/:eventId/registrations' as const, responses: { 200: z.array(z.any()) } },
    listByUser: { method: 'GET' as const, path: '/api/vendor/registrations' as const, responses: { 200: z.array(z.any()) } },
    create: { method: 'POST' as const, path: '/api/events/:eventId/register' as const, input: z.object({ spotId: z.string().optional(), spotName: z.string().optional() }), responses: { 200: z.any() } },
    setManualFeeStatus: { method: 'PATCH' as const, path: '/api/vendor/registrations/:registrationId/manual-fee-status' as const, input: z.object({ paid: z.boolean() }), responses: { 200: z.any() } },
  },
  admin: {
    getSettings: { method: 'GET' as const, path: '/api/admin/settings' as const, responses: { 200: z.array(z.any()) } },
    upsertSetting: { method: 'POST' as const, path: '/api/admin/settings' as const, input: z.object({ key: z.string(), value: z.string() }), responses: { 200: z.any() } },
    getUsers: { method: 'GET' as const, path: '/api/admin/users' as const, responses: { 200: z.array(z.any()) } },
    setUserAdmin: { method: 'POST' as const, path: '/api/admin/users/:userId/admin' as const, input: z.object({ isAdmin: z.boolean() }), responses: { 200: z.any() } },
    deleteEvent: { method: 'DELETE' as const, path: '/api/admin/events/:id' as const, responses: { 204: z.void() } },
    getStats: { method: 'GET' as const, path: '/api/admin/stats' as const, responses: { 200: z.any() } },
    getEvents: { method: 'GET' as const, path: '/api/admin/events' as const, responses: { 200: z.array(z.any()) } },
    getRegistrations: { method: 'GET' as const, path: '/api/admin/registrations' as const, responses: { 200: z.array(z.any()) } },
    getAnalytics: { method: 'GET' as const, path: '/api/admin/analytics/:userId' as const, responses: { 200: z.any() } },
  },
  stripe: {
    subscriptionStatus: { method: 'GET' as const, path: '/api/stripe/subscription' as const, responses: { 200: z.any() } },
    checkout: {
      method: 'POST' as const,
      path: '/api/stripe/checkout' as const,
      input: z.object({
        tier: z.literal('vendor_pro'),
        billingInterval: z.enum(['month', 'year']).default('month'),
        promoCode: z.string().optional(),
        returnTo: z.string().optional(),
      }),
      responses: { 200: z.object({ url: z.string() }) },
    },
    manageSubscription: { method: 'POST' as const, path: '/api/stripe/portal' as const, responses: { 200: z.object({ url: z.string() }) } },
    acceptTerms: { method: 'POST' as const, path: '/api/stripe/terms-accept' as const, responses: { 200: z.any() } },
  },
};

export function buildUrl(path: string, params?: Record<string, string | number>): string {
  let url = path;
  if (params) {
    Object.entries(params).forEach(([key, value]) => {
      if (url.includes(`:${key}`)) url = url.replace(`:${key}`, String(value));
    });
  }
  return url;
}
