import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { inArray } from 'drizzle-orm';
import type { Request } from 'express';
import multer from 'multer';
import sharp from 'sharp';

import { config } from '../config.ts';
import { db } from '../db/client.ts';
import { files, type FileMap } from '../db/schema.ts';
import { ApiError } from './errors.ts';

const MAX_SIDE = 1800;
const root = path.resolve(config.STORAGE_DIR);
await mkdir(root, { recursive: true });

/** Names on disk come only from ids made by the database, never from the client. */
export const filePath = (id: string) => path.join(root, `${id}.webp`);
export const fileUrl = (id: string) => `/v1/files/${id}`;
export const fileUrls = (map: FileMap) =>
  Object.fromEntries(Object.entries(map).map(([slot, id]) => [slot, fileUrl(id)]));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 12 * 1024 * 1024, files: 8, fieldSize: 64 * 1024 },
});

/** Accepts one photo per named field. Text goes as JSON in the `data` field. */
export const acceptPhotos = (slots: readonly string[]) =>
  upload.fields(slots.map((name) => ({ name, maxCount: 1 })));

export function readUpload(req: Request) {
  const photos: Record<string, Buffer> = {};
  for (const [slot, list] of Object.entries((req.files ?? {}) as Record<string, Express.Multer.File[]>)) {
    if (list[0]) photos[slot] = list[0].buffer;
  }
  try {
    return { photos, data: JSON.parse(req.body?.data ?? '{}') as unknown };
  } catch {
    throw new ApiError(400, 'invalid-request');
  }
}

/** Picks the listed photos and fails when a required one is missing. */
export function pickPhotos(
  photos: Record<string, Buffer>,
  required: readonly string[],
  optional: string[] = [],
) {
  if (required.some((slot) => !photos[slot])) throw new ApiError(400, 'photos-missing');
  return Object.fromEntries([...required, ...optional].flatMap((s) => (photos[s] ? [[s, photos[s]]] : [])));
}

/** Drawing the picture again proves that it is one, and drops hidden data such as the GPS position. */
async function toWebp(data: Buffer) {
  try {
    return await sharp(data, { limitInputPixels: 60_000_000 })
      .rotate()
      .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer();
  } catch {
    throw new ApiError(400, 'invalid-image');
  }
}

export async function deleteFiles(ids: string[]) {
  if (!ids.length) return;
  await db.delete(files).where(inArray(files.id, ids));
  await Promise.all(ids.map((id) => rm(filePath(id), { force: true })));
}

/**
 * Stores the photos, then runs `use` with their ids. If `use` fails, the photos are removed again, so
 * a refused request leaves nothing behind.
 */
export async function withSavedPhotos<T>(
  ownerId: string,
  photos: Record<string, Buffer>,
  isPrivate: boolean | ((slot: string) => boolean),
  use: (ids: FileMap) => Promise<T>,
) {
  const ready = await Promise.all(
    Object.entries(photos).map(async ([slot, data]) => [slot, await toWebp(data)] as const),
  );
  const ids: FileMap = {};
  try {
    for (const [slot, data] of ready) {
      const hidden = typeof isPrivate === 'function' ? isPrivate(slot) : isPrivate;
      const [row] = await db.insert(files).values({ ownerId, isPrivate: hidden }).returning();
      ids[slot] = row!.id;
      await writeFile(filePath(row!.id), data);
    }
    return await use(ids);
  } catch (error) {
    await deleteFiles(Object.values(ids));
    throw error;
  }
}
