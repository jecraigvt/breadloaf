import { z } from "zod";

export const bulletinPatchSchema = z
  .object({
    content: z.string().trim().min(1).max(5000).optional(),
    pinned: z.boolean().optional(),
  })
  .strict()
  .refine((value) => value.content !== undefined || value.pinned !== undefined, {
    message: "Provide content or pinned to update.",
  });
