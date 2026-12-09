import { z } from "../openapi";

export const VISIBILITIES = ["shared", "internal"] as const;

export type Visibility = (typeof VISIBILITIES)[number];

export const visibilitySchema = z.enum(VISIBILITIES).openapi({
  description:
    "Who can see the item: 'shared' is visible to everyone with task read access, 'internal' is hidden from roles without read_internal.",
});
