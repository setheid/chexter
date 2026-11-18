import { z } from "zod";

export const bucketColorSchema = z.string().regex(/^#([0-9a-fA-F]{6})$/);
export const bucketTypeSchema = z.enum(["general", "shopping", "packing"]);
// A bucket the app manages rather than one the user made. Only the server sets
// it: create and update requests can't.
export const bucketSystemRoleSchema = z.enum(["groceries"]);

export const bucketSchema = z.object({
  id: z.string(),
  name: z.string().min(1).max(60),
  type: bucketTypeSchema,
  color: bucketColorSchema,
  sortOrder: z.number().int().nonnegative(),
  archivedAt: z.string().datetime().nullable(),
  system: bucketSystemRoleSchema.nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

// Trimmed before the length check, so a name of only spaces is refused
// instead of being stored as "" (which the response schema then rejects).
const bucketNameInputSchema = z.string().trim().min(1).max(60);

export const createBucketRequestSchema = z.object({
  name: bucketNameInputSchema,
  color: bucketColorSchema,
  type: bucketTypeSchema.optional(),
});

export const updateBucketRequestSchema = z.object({
  name: bucketNameInputSchema.optional(),
  color: bucketColorSchema.optional(),
  type: bucketTypeSchema.optional(),
  archivedAt: z.string().datetime().nullable().optional(),
});

export const listBucketsResponseSchema = z.object({
  buckets: z.array(bucketSchema),
});

// PRD §1: generated shopping lists land in a dedicated teal "Groceries"
// bucket. The name, type and color are only its defaults when created: the
// backend (which creates it) and the frontend (which renders it) both identify
// it by its system role, so the user can rename or retype it freely.
export const GROCERIES_BUCKET = {
  system: "groceries",
  name: "Groceries",
  type: "shopping",
  color: "#00B8C4",
} as const;

export function isGroceriesBucket(bucket: { system: BucketSystemRole | null }): boolean {
  return bucket.system === GROCERIES_BUCKET.system;
}

export type Bucket = z.infer<typeof bucketSchema>;
export type BucketType = z.infer<typeof bucketTypeSchema>;
export type BucketSystemRole = z.infer<typeof bucketSystemRoleSchema>;
export type CreateBucketRequest = z.infer<typeof createBucketRequestSchema>;
export type UpdateBucketRequest = z.infer<typeof updateBucketRequestSchema>;
export type ListBucketsResponse = z.infer<typeof listBucketsResponseSchema>;
