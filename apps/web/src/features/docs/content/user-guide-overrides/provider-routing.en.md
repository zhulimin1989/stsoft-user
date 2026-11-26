# Model Calls & Provider Routing

Raytone exposes the models enabled in the live catalog through one API. Specify a current model name and the platform applies the routing policy configured for that model. Load balancing and failover apply only when eligible upstream candidates exist.

---

## Provider Routing Overview

Raytone routes requests using operator-managed health, weight, and policy settings. The exact candidate pool varies by model and can change without changing the public model ID.

### Core Value of Routing

- **Single interface, current models** — Use one API Key and endpoint for models enabled in the live catalog
- **Conditional failover** — When an eligible backup exists, unhealthy upstreams can be skipped or cooled down
- **Unified billing** — All provider calls are settled on the Raytone platform; no need to manage separate invoices
- **Unified response format** — All provider responses are normalized to OpenAI-compatible format; no per-provider adaptation needed

### Default Routing Strategy

1. **Eligibility first** — Only routes allowed for the requested model and product are considered
2. **Health and configured weight** — Unhealthy or cooling credentials can be excluded
3. **Fallback when available** — Retry can move to another eligible candidate in the configured pool

### Current Capabilities

- ✅ Managed routing for the requested model
- ✅ Specify a current catalog model name in the request (for example, `glm-5.1`)
- ⏳ Finer-grained routing controls (provider priority, ZDR, price caps, latency thresholds, etc.) are under development

---

## Quick Start

Point `base_url` to the platform address and replace the API Key with one issued by the platform. That's all you need.

**Python**

```python
from openai import OpenAI

client = OpenAI(
    api_key="rk-...",
    base_url="https://api.raytone.ai/v1",
)

response = client.chat.completions.create(
    model="glm-5.1",
    messages=[{"role": "user", "content": "Hello"}],
)
print(response.choices[0].message.content)
```

**TypeScript / Node.js**

```typescript
import OpenAI from "openai";

const client = new OpenAI({
  apiKey: "rk-...",
  baseURL: "https://api.raytone.ai/v1",
});

const response = await client.chat.completions.create({
  model: "glm-5.1",
  messages: [{ role: "user", content: "Hello" }],
});
```

**curl**

```bash
curl https://api.raytone.ai/v1/chat/completions \
  -H "Authorization: Bearer rk-..." \
  -H "Content-Type: application/json" \
  -d '{
    "model": "glm-5.1",
    "messages": [{"role": "user", "content": "Hello"}]
  }'
```

---

## Choosing a Model

Choose a model from the live catalog and pass its exact `modelName` in the request:

```python
response = client.chat.completions.create(
    model="glm-5.1",   # replace with a current catalog modelName
    messages=[{"role": "user", "content": "Hello"}],
)
```

**For the full list of supported models, call `GET /v1/models` to retrieve it in real time.** Model names follow the `<model>` format using the model ID directly.

> A summary of service terms and privacy policies for each model provider is available on the [Model Terms Page](https://platform.raytone.ai/docs/model-terms). Cross-border data transfer compliance is governed by the [Raytone Privacy Policy](https://platform.raytone.ai/docs/privacy-policy).

---

The available `<model>` names can be queried via `GET /v1/models`.

Example:

```python
response = client.chat.completions.create(
    model="kimi-k2.6",  # exact bare modelName from the catalog
    messages=[{"role": "user", "content": "Hello"}],
)
```

---

## What the Platform Handles Automatically

The following are handled by the platform in the background, completely transparent to the caller.

### Load Balancing

When a model has multiple eligible routes, requests can be distributed according to configured weights and health. Some models may have only one eligible route; clients must not assume redundancy from the model name alone.

### Failover

When an eligible backup route exists, selected upstream failures can trigger another candidate:

- **Upstream 5xx**: The current provider request fails; the platform automatically switches to the next candidate provider and retries.
- **Upstream 429**: The affected provider credential enters a cooldown period and is temporarily removed from the candidate pool; the request is automatically forwarded to another provider.
- **4xx (non-429)**: These are errors with the request itself (e.g., invalid parameters) and do not trigger a switch; the error is returned directly.

### Rate-Limit Retry

When an upstream provider returns a rate-limit response (429), the platform does not immediately pass the error to the caller. Instead, it:

1. Marks the rate-limited credential as cooling down and temporarily removes it from the candidate pool.
2. Attempts another eligible provider or credential when one is configured.
3. Returns an error if no eligible route can complete the request.

Clients should still implement bounded retry handling for `429`, `503`, and `504` responses.

### Streaming Responses

`stream: true` is fully compatible with the OpenAI SSE format — no adaptation needed. The platform normalizes the streaming protocols of different providers into the standard OpenAI format before returning them to the caller.

```python
with client.chat.completions.stream(
    model="glm-5.1",
    messages=[{"role": "user", "content": "Write a quicksort in Python"}],
) as stream:
    for text in stream.text_stream:
        print(text, end="", flush=True)
```

To retrieve token usage after the stream ends, attach `stream_options`:

```python
response = client.chat.completions.create(
    model="glm-5.1",
    messages=[{"role": "user", "content": "Hello"}],
    stream=True,
    stream_options={"include_usage": True},
)
for chunk in response:
    if chunk.usage:
        print(chunk.usage)  # the last chunk carries usage data
```

---

## Rate Limits

The platform enforces call quotas per API Key; exceeding them returns `429`. Quotas can be adjusted on the "Rate Limits" page in the Console.

### Rate-Limit Dimensions

| Dimension | Default | Description | Error Code |
|-----------|---------|-------------|------------|
| RPM (requests per minute) | **60** | Total requests in a sliding window. Customizable in Console; clearing the value removes the key-level RPM limit. | `rpm_exceeded` |
| TPM (tokens per minute) | Unlimited | Total tokens consumed in a sliding window. Customizable in Console. | `tpm_exceeded` |
| Concurrency | Unlimited | Number of requests being processed simultaneously. Customizable in Console. | `concurrency_exceeded` |
| SSE (streaming connections) | Unlimited | Number of simultaneously maintained streaming connections. Customizable in Console. | `sse_exceeded` |

All four dimensions are checked independently; hitting any one of them returns `429`.

### Error Response Format

```json
{
  "error": {
    "type": "rate_limit_error",
    "code": "rpm_exceeded",
    "message": "Requests per minute limit exceeded"
  }
}
```

### Recommended Handling

```python
import time
from openai import RateLimitError

def call_with_retry(client, **kwargs):
    for attempt in range(3):
        try:
            return client.chat.completions.create(**kwargs)
        except RateLimitError as e:
            if attempt == 2:
                raise
            # Exponential backoff: 1s, 2s, 4s
            time.sleep(2 ** attempt)
```

When quota is insufficient, visit the "API Keys" page in the Console to self-service adjust the RPM / TPM / concurrency / SSE limits, or reduce the number of concurrent requests.

---

## Timeouts

### Timeout Rules

| Scenario | Timeout | Error Code |
|----------|---------|------------|
| Non-streaming request (full response) | 60 s | `upstream_timeout` |
| Streaming request first byte (TTFB) | 30 s | `upstream_ttfb_timeout` |
| Streaming request total duration | 5 min | `upstream_stream_timeout` |

All timeouts return HTTP `504`.

### Error Response Format

```json
{
  "error": {
    "type": "upstream_error",
    "code": "upstream_ttfb_timeout",
    "message": "Upstream first token timeout"
  }
}
```

### Recommended Handling

- **Long-form generation**: Prefer streaming (`stream: true`) to significantly reduce first-byte wait pressure; the total time limit is generous (5 minutes).
- **Batch tasks**: Split into multiple small concurrent requests to avoid any single request exceeding 60 seconds.
- **Client timeout**: Set the client timeout slightly above the platform timeout to avoid client-side disconnections that make it hard to distinguish client from server timeouts.

```python
client = OpenAI(
    api_key="rk-...",
    base_url="https://api.raytone.ai/v1",
    timeout=65.0,  # non-streaming: slightly above the platform's 60s
)
```

---

## Data Security

### Transport Encryption

All API communication is enforced over TLS 1.2 or higher. Plaintext HTTP access is not supported.

### Authentication & Key Security

- API Keys (prefixed with `rk-`) are stored on the platform side in an irreversible manner. The plaintext is shown only once at the time of issuance and cannot be retrieved afterward.
- Upstream provider credentials are encrypted and managed centrally by the platform. Callers never touch or have access to any upstream API keys.

### Gateway Log Scope

The platform records **metadata** for each call for billing, monitoring, and auditing purposes:

| Recorded Item | Description |
|---------------|-------------|
| Timestamp, Request ID | Unique request identifier and time of occurrence |
| Model name, Provider | The model and provider actually routed to |
| Token usage | Input/output token counts, used for billing |
| Response latency, Status code | Performance and availability monitoring |
| Client IP, User-Agent | Security auditing |

**Request bodies (prompts) and response content are not persistently stored by the gateway.** Data passes through the gateway in memory and is discarded immediately after forwarding. Whether upstream providers retain content depends on each provider's own data policies.

Call metadata logs (timestamps, model names, token usage, etc.) are retained according to the retention rules in the Raytone Privacy Policy.

---

## Embeddings

Embedding availability is catalog-dependent. Use the embeddings endpoint only when the live catalog lists an enabled embedding model for your product; otherwise treat the capability as unavailable.

---

## Error Handling Overview

| HTTP Status | Meaning | Recommended Action |
|-------------|---------|-------------------|
| `401` | Invalid or expired API Key | Check that the key is correct |
| `403` | No permission to access this model | Contact your admin to grant access |
| `429` | Call quota exceeded | See the "Rate Limits" section |
| `504` | Upstream response timeout | See the "Timeouts" section |
| `503` | All upstreams temporarily unavailable | Retry later or contact the platform |

```python
from openai import RateLimitError, AuthenticationError, APIStatusError

try:
    response = client.chat.completions.create(
        model="glm-5.1",
        messages=[{"role": "user", "content": "Hello"}],
    )
except AuthenticationError:
    print("Invalid API Key — please check your configuration")
except RateLimitError as e:
    print(f"Quota exceeded: {e.body.get('error', {}).get('code')}")
except APIStatusError as e:
    if e.status_code == 504:
        print("Request timed out — consider switching to streaming or splitting the request")
    elif e.status_code == 503:
        print("Service temporarily unavailable — retry later")
```

---

## Related Policies

By using this service, you confirm that you have read and agreed to the following:

- [Raytone Terms of Service](https://platform.raytone.ai/docs/terms-of-service)
- [Raytone Privacy Policy](https://platform.raytone.ai/docs/privacy-policy)
- [Model Terms Page](https://platform.raytone.ai/docs/model-terms) — Summary of terms for each model provider
