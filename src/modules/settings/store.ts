import { db, type Db } from '../../db/client.ts';
import { type LocalizedText, settings } from '../../db/schema.ts';
import { fileUrl } from '../../lib/files.ts';
import { DEFAULT_SETTINGS } from './defaults.ts';
import type { Settings } from './schema.ts';

const ROW = 1;

export async function readSettings(tx: Db = db) {
  const [row] = await tx.select().from(settings);
  const values: Settings = { ...DEFAULT_SETTINGS, ...row?.data };
  return { ...values, promoFileId: row?.promoFileId ?? null };
}

type Change = { data?: Settings; promoFileId?: string | null };
export const writeSettings = (change: Change, tx: Db = db) =>
  tx
    .insert(settings)
    .values({ id: ROW, data: change.data ?? {}, promoFileId: change.promoFileId ?? null })
    .onConflictDoUpdate({ target: settings.id, set: { ...change, updatedAt: new Date() } });

export function adminSettings({ promoFileId, promo, ...values }: Awaited<ReturnType<typeof readSettings>>) {
  return { ...values, promo, promoImageUrl: promoFileId && fileUrl(promoFileId) };
}

export function publicSettings(all: Awaited<ReturnType<typeof readSettings>>) {
  const { rejectReasons: _private, extras, discounts, ...rest } = adminSettings(all);
  return {
    ...rest,
    extras: extras.filter(({ active }) => active).map(({ active: _active, ...extra }) => extra),
    discounts: discounts.toSorted((a, b) => a.days - b.days),
  };
}

export function reasonTexts(presets: LocalizedText[], reason: string | null): LocalizedText | null {
  if (!reason) return null;
  return presets.find(({ ka }) => ka === reason) ?? { ka: reason, en: reason, ru: reason };
}

export const needsTerms = ({ terms, privacy }: Settings) => Boolean(terms.ka || privacy.ka);
