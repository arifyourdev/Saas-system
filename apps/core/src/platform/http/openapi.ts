import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';

const methods = ['get', 'post', 'put', 'patch', 'delete'] as const;

export function buildOpenApi(app: INestApplication): OpenAPIObject {
  const info = new DocumentBuilder().setTitle('SaaS API').setVersion('1').setOpenAPIVersion('3.1.0').build();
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
        .map((name) => ({ name, in: 'path' as const, required: true, schema: { type: 'string' } }));
      operation.parameters = [
        ...inPath,
        ...known,
        ...(operation.summary?.includes('If-Match') ? [ifMatchParameter] : []),
        ...(method === 'post' && /\{orgId\}|\/orgs$/.test(path) ? [idempotencyKeyParameter] : []),
      ];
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
  schema: { type: 'string', pattern: '^"\\d+"$' },
};

const idempotencyKeyParameter = {
  name: 'Idempotency-Key',
  in: 'header' as const,
  required: false,
  description:
    'A new random value for each action, sent again when retrying it. A retry within 24 hours returns the first answer instead of repeating the action.',
  schema: { type: 'string', minLength: 8, maxLength: 200 },
};
