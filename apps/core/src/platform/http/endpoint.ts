import { applyDecorators, HttpCode, SerializeOptions } from '@nestjs/common';
import { ApiOperation, ApiResponse } from '@nestjs/swagger';
import { problemSchema } from '@saas/contracts';
import type { ZodType } from 'zod';

/**
 * Declares what a route returns. The one schema documents the response and filters it: fields missing from
 * the schema are removed, so a new database column cannot leak by accident.
 */
export function Endpoint(options: {
  summary: string;
  response: ZodType;
  status?: 200 | 201 | 202;
}): MethodDecorator {
  const status = options.status ?? 200;
  return applyDecorators(
    HttpCode(status),
    ApiOperation({ summary: options.summary }),
    ApiResponse({ status, description: 'Success', standardSchema: options.response }),
    ApiResponse({ status: 'default', description: 'Any error', standardSchema: problemSchema }),
    SerializeOptions({ schema: options.response }),
  );
}
