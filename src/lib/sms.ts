import { isProduction } from '../config.ts';
import { ApiError } from './errors.ts';

/** Connect the SMS company here. Until then the text is printed in the terminal, and production refuses. */
export async function sendSms(phone: string, text: string) {
  if (isProduction) throw new ApiError(503, 'sms-unavailable');
  console.log(`[SMS to ${phone}] ${text}`);
}
