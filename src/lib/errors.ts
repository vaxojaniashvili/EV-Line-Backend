import type { ErrorRequestHandler } from 'express';
import { MulterError } from 'multer';
import { z } from 'zod';

/** An error the client can act on. `code` is stable, and the app translates it. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

export const notFound = () => new ApiError(404, 'not-found');

/** Drizzle wraps the driver's error, so the code is one level down. */
export const isUniqueViolation = (error: unknown) => {
  const { code, cause } = error as { code?: string; cause?: { code?: string } };
  return (cause?.code ?? code) === '23505';
};

export const errorHandler: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof ApiError) {
    res.status(error.status).json({ error: { code: error.code } });
  } else if (error instanceof z.ZodError) {
    res.status(400).json({ error: { code: 'invalid-input', fields: z.flattenError(error).fieldErrors } });
  } else if (error instanceof MulterError) {
    const tooLarge = error.code === 'LIMIT_FILE_SIZE';
    res.status(tooLarge ? 413 : 400).json({ error: { code: tooLarge ? 'file-too-large' : 'invalid-files' } });
  } else if (error?.expose && error.status < 500) {
    // Broken JSON, a body that is too large and similar, reported by Express itself.
    res.status(error.status).json({ error: { code: 'invalid-request' } });
  } else {
    console.error(error);
    res.status(500).json({ error: { code: 'server-error' } });
  }
};
