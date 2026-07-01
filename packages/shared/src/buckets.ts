import { z } from "zod";

export const bucketColorSchema = z.string().regex(/^#([0-9a-fA-F]{6})$/);
export const bucketTypeSchema = z.enum(["general", "shopping", "packing"]);

export const bucketSchema = z.object({
  id: z.string(),
  name: z.string().min(1).max(60),
  type: bucketTypeSchema.optional().default("general"),
  color: bucketColorSchema,
  sortOrder: z.number().int().nonnegative(),
  archivedAt: z.string().datetime().nullable().optional().default(null),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export const createBucketRequestSchema = z.object({
  name: z.string().min(1).max(60),
  color: bucketColorSchema,
  type: bucketTypeSchema.optional(),
});

export const updateBucketRequestSchema = z.object({
  name: z.string().min(1).max(60).optional(),
  color: bucketColorSchema.optional(),
  type: bucketTypeSchema.optional(),
  archivedAt: z.string().datetime().nullable().optional(),
});

export const listBucketsResponseSchema = z.object({
  buckets: z.array(bucketSchema),
});

export type Bucket = z.infer<typeof bucketSchema>;
export type BucketType = z.infer<typeof bucketTypeSchema>;
export type CreateBucketRequest = z.infer<typeof createBucketRequestSchema>;
export type UpdateBucketRequest = z.infer<typeof updateBucketRequestSchema>;
export type ListBucketsResponse = z.infer<typeof listBucketsResponseSchema>;