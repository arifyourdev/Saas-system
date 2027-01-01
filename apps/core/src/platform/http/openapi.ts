import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';

import { idempotencyKeyPattern } from './idempotency-key.js';
import { ifMatchPattern } from './if-match.js';

const methods = ['get', 'post', 'put', 'patch', 'delete'] as const;

export function buildOpenApi(app: INestApplication): OpenAPIObject {
  const info = new DocumentBuilder()
    .setTitle('SaaS API')
    .setVersion('1')
    .setOpenAPIVersion('3.1.0')
    .addBearerAuth({ type: 'http', description: 'The access token from signing in. It lasts a few minutes' })
    .build();
  const document = SwaggerModule.createDocument(app, info, {
    operationIdFactory: (controller, method) => `${controller.replace(/Controller$/, '')}_${method}`,
  });
  // Guards and our own decorators read these parameters, which the generator does not see.
  for (const [path, item] of Object.entries(document.paths)) {
    for (const method of methods) {
      const operation = item[method];
      if (!operation) continue;
      const known = operation.parameters ?? [];
      const inPath = [...path.matchAll(/\{(\w+)\}/g)]
        .map(([, name = '']) => name)
        .filter((name) => !known.some((parameter) => 'name' in parameter && parameter.name === name))
        .map((name) => ({
          ...{ name, in: 'path' as const, required: true },
          schema: { type: 'string', ...(/id$/i.test(name) && { format: 'uuid' }) },
        }));
      operation.parameters = [
        ...inPath,
        ...known,
        ...(operation.summary?.includes('If-Match') ? [ifMatchParameter] : []),
        ...(method === 'post' && /\{orgId\}|\/orgs$/.test(path) ? [idempotencyKeyParameter] : []),
      ];
      // The generator knows only one content type for a route, and errors have their own.
      const error = operation.responses['default'];
      if (error && 'content' in error && error.content['application/json']) {
        error.content = { 'application/problem+json': error.content['application/json'] };
      }
    }
  }
  return document;
}

const ifMatchParameter = {
  name: 'If-Match',
  in: 'header' as const,
  required: true,
  description:
    'The version you edited, in double quotes. If someone else changed it since, the answer is 412.',
  schema: { type: 'string', pattern: ifMatchPattern.source },
};

const idempotencyKeyParameter = {
  name: 'Idempotency-Key',
  in: 'header' as const,
  required: false,
  description:
    'A new random value for each action, sent again when retrying it: 8 to 200 characters without spaces. A retry within 24 hours returns the first answer instead of repeating the action.',
  schema: { type: 'string', pattern: idempotencyKeyPattern.source },
};
