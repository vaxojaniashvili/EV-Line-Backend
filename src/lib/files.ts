import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { inArray } from 'drizzle-orm';
import { type Request, type RequestHandler, Router } from 'express';
import multer from 'multer';
import sharp from 'sharp';

import { config } from '../config.ts';
import { db } from '../db/client.ts';
import { files, type FileMap } from '../db/schema.ts';
import { ApiError } from './errors.ts';
import { limitUploads } from './limits.ts';

const MAX_SIDE = 1800;
sharp.cache(false);
sharp.concurrency(2);

const root = path.resolve(config.STORAGE_DIR);
await mkdir(root, { recursive: true });

export const filePath = (id: string) => path.join(root, `${id}.webp`);
export const fileUrl = (id: string) => `/v1/files/${id}`;
export const fileUrls = (map: FileMap) =>
  Object.fromEntries(Object.entries(map).map(([slot, id]) => [slot, fileUrl(id)]));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 12 * 1024 * 1024, files: 6, fields: 1, parts: 8, fieldSize: 64 * 1024 },
});

export const acceptPhotos = (slots: readonly string[]): RequestHandler =>
  Router().use(...limitUploads, upload.fields(slots.map((name) => ({ name, maxCount: 1 }))));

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

export function pickPhotos(
  photos: Record<string, Buffer>,
  required: readonly string[],
  optional: string[] = [],
) {
  if (required.some((slot) => !photos[slot])) throw new ApiError(400, 'photos-missing');
  return Object.fromEntries([...required, ...optional].flatMap((s) => (photos[s] ? [[s, photos[s]]] : [])));
}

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

export async function withSavedPhotos<T>(
  ownerId: string,
  photos: Record<string, Buffer>,
  isPrivate: boolean | ((slot: string) => boolean),
  use: (ids: FileMap) => Promise<T>,
) {
  const ready: [slot: string, data: Buffer][] = [];
  for (const [slot, data] of Object.entries(photos)) ready.push([slot, await toWebp(data)]);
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
