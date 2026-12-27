import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { IORedisInstrumentation } from '@opentelemetry/instrumentation-ioredis';
import { PgInstrumentation } from '@opentelemetry/instrumentation-pg';
import { RuntimeNodeInstrumentation } from '@opentelemetry/instrumentation-runtime-node';
import { PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { register } from 'import-in-the-middle/register-hooks.mjs';

let sdk: NodeSDK | undefined;

/**
 * Must run before pg, ioredis and http are first imported, hence the --import flag. Does nothing unless
 * OTEL_EXPORTER_OTLP_ENDPOINT is set. The standard OTEL_* variables configure the rest, such as sampling.
 */
export function startTelemetry(): void {
  if (!process.env['OTEL_EXPORTER_OTLP_ENDPOINT']) return;
  // Lets OpenTelemetry wrap packages loaded with import. Must be the same version OpenTelemetry depends on.
  register({ include: ['http', 'https', 'pg', 'pg-pool', 'ioredis'] });
  sdk = new NodeSDK({
    traceExporter: new OTLPTraceExporter(),
    metricReaders: [new PeriodicExportingMetricReader({ exporter: new OTLPMetricExporter() })],
    instrumentations: [
      new HttpInstrumentation({
        ignoreIncomingRequestHook: ({ url }) => url?.startsWith('/health/') ?? false,
      }),
      // Polling for work would otherwise create an endless stream of traces with nothing in them.
      new PgInstrumentation({ requireParentSpan: true }),
      new IORedisInstrumentation({ requireParentSpan: true }),
      new RuntimeNodeInstrumentation(),
    ],
  });
  sdk.start();
}

export async function stopTelemetry(): Promise<void> {
  await sdk?.shutdown();
}
