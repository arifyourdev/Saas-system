"""Traces and metrics. Without an address to send them to, everything here does nothing."""

from opentelemetry import metrics, trace
from opentelemetry.exporter.otlp.proto.http.metric_exporter import OTLPMetricExporter
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.sdk.metrics import MeterProvider
from opentelemetry.sdk.metrics.export import PeriodicExportingMetricReader
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor

tracer = trace.get_tracer("saas")
_meter = metrics.get_meter("saas")

# Never by organization: thousands of them would make too many series. The database has those numbers.
tokens = _meter.create_counter("ai.tokens", description="Tokens by model and kind")
cost = _meter.create_counter("ai.cost", unit="micro-usd", description="Cost of the model, by feature")
runs = _meter.create_counter("ai.runs", description="Finished runs by feature, status and reason")
run_seconds = _meter.create_histogram("ai.run.duration", unit="s", description="From being asked to the end")
tool_calls = _meter.create_counter("ai.tool_calls", description="Tool calls by tool and outcome")
embedding_tokens = _meter.create_counter("ai.embedding.tokens", description="Tokens sent to be embedded")


def set_up_telemetry(service: str, endpoint: str | None) -> None:
    if not endpoint:
        return
    resource = Resource.create({"service.name": service})
    traces = TracerProvider(resource=resource)
    traces.add_span_processor(BatchSpanProcessor(OTLPSpanExporter()))
    trace.set_tracer_provider(traces)
    readers = [PeriodicExportingMetricReader(OTLPMetricExporter())]
    metrics.set_meter_provider(MeterProvider(resource=resource, metric_readers=readers))
