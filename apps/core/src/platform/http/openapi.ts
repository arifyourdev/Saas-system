import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';

export function buildOpenApi(app: INestApplication): OpenAPIObject {
  const info = new DocumentBuilder().setTitle('SaaS API').setVersion('1').setOpenAPIVersion('3.1.0').build();
  const document = SwaggerModule.createDocument(app, info, {
    operationIdFactory: (controller, method) => `${controller.replace(/Controller$/, '')}_${method}`,
  });
  for (const [path, item] of Object.entries(document.paths)) {
    if (!path.includes('{orgId}') || !item.post) continue;
    item.post.parameters = [...(item.post.parameters ?? []), idempotencyKeyParameter];
  }
  return document;
}

const idempotencyKeyParameter = {
  name: 'Idempotency-Key',
  in: 'header' as const,
  required: false,
  description:
    'A new random value for each action, sent again when retrying it. A retry within 24 hours returns the first answer instead of repeating the action.',
  schema: { type: 'string', minLength: 8, maxLength: 200 },
};
