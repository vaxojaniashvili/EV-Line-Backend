import { isProduction } from '../config.ts';
import { ApiError } from './errors.ts';

export async function sendSms(phone: string, text: string) {
  if (isProduction) throw new ApiError(503, 'sms-unavailable');
  console.log(`[SMS to ${phone}] ${text}`);
}
