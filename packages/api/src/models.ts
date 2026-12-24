import * as z from "zod/v4";

export const TokenResponseSchema = z.object({
  access_token: z.string().min(1),
  token_type: z.string().default("Bearer"),
  expires_in: z.number().positive().default(900),
  refresh_token: z.string().min(1).optional(),
  id_token: z.string().optional(),
});
export type TokenResponse = z.infer<typeof TokenResponseSchema>;

export const EventTypeSchema = z.object({
  id: z.string().default(""),
  abbreviatedDescription: z.string().default(""),
  eventBackgroundColor: z.string().default(""),
  eventFontColor: z.string().default(""),
  iconUrl: z.string().nullable().optional(),
});
export type EventType = z.infer<typeof EventTypeSchema>;

export const PackageSchema = z.object({
  id: z.string(),
  counter: z.number().default(0),
  openComment: z.string().nullable().optional(),
  openUtc: z.string().nullable().optional(),
  eventType: EventTypeSchema.nullable().optional(),
});
export type Package = z.infer<typeof PackageSchema>;

export const PackageResponseSchema = z.object({
  lastRecordVersion: z.string().nullable().optional(),
  entities: z.array(PackageSchema).default([]),
});
export type PackageResponse = z.infer<typeof PackageResponseSchema>;

/** Normalized delivery object returned by BuildingLinkClient.getDeliveries(). */
export const DeliverySchema = z.object({
  id: z.string(),
  carrier: z.string(),
  tracking_or_comment: z.string().nullable(),
  received_utc: z.string().nullable(),
});
export type Delivery = z.infer<typeof DeliverySchema>;

export const AnnouncementSchema = z.object({
  id: z.union([z.number(), z.string()]).default(0),
  title: z.string().default(""),
  body: z.string().default(""),
  startDate: z.string().default(""),
  endDate: z.string().default(""),
});
export type Announcement = z.infer<typeof AnnouncementSchema>;

export const CalendarEventSchema = z.object({
  id: z.union([z.number(), z.string()]).default(0),
  title: z.string().default(""),
  description: z.string().default(""),
  startDateTime: z.string().default(""),
  endDateTime: z.string().default(""),
  location: z.string().default(""),
});
export type CalendarEvent = z.infer<typeof CalendarEventSchema>;

export const PropertySchema = z.object({
  id: z.string().default(""),
  name: z.string().default(""),
  streetAddress: z.string(),
  city: z.string().nullable().optional(),
  state: z.string().nullable().optional(),
  zipCode: z.string().nullable().optional(),
  country: z.string().nullable().optional(),
  legacyId: z.number().default(0),
});
export type Property = z.infer<typeof PropertySchema>;

export const AuthorizedPropertiesResponseSchema = z.object({
  authorizedProperties: z.object({ data: z.array(PropertySchema) }),
});

export const PhoneNumberSchema = z.object({
  id: z.string(),
  countryCode: z.number().nullable(),
  number: z.number(),
  extension: z.union([z.number(), z.string()]).nullable(),
  isEmergencyNumber: z.boolean(),
  isPreferred: z.boolean(),
});
export type PhoneNumber = z.infer<typeof PhoneNumberSchema>;

export const UserProfileSchema = z.object({
  id: z.string().default(""),
  firstName: z.string().default(""),
  lastName: z.string().default(""),
  emails: z.array(z.string()),
  phoneNumbers: z.array(PhoneNumberSchema),
});
export type UserProfile = z.infer<typeof UserProfileSchema>;
