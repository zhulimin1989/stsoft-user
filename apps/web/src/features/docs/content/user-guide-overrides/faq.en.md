# Frequently Asked Questions (FAQ)

Covering five categories: Getting Started, Account & Teams, Credits & Billing, Data & Privacy, and Service Guarantees & Legal.

---

## Getting Started

### What is Raytone? How is it different from integrating providers directly?

Raytone is a unified API platform for the models currently published in the Raytone catalog. Compared with integrating each available provider separately:

- **Single API + Key** for models enabled on your Raytone product
- **OpenAI-compatible request format** for the documented endpoints
- **Managed routing and failover** when eligible backup routes are configured
- **Unified billing + usage analytics** across routed requests
- **Published effective pricing** on the Models page, including any platform pricing policy

### I already have OpenAI code. How do I migrate to Raytone?

For standard Chat Completions requests, migration usually starts with two changes:

1. Replace `api_key` with your Raytone `rk-` prefixed API Key
2. Change `base_url` to `https://api.raytone.ai/v1`

Then validate the request fields and streaming behavior against the API Reference. Provider-specific extensions are not guaranteed to be portable.

### Which SDKs does Raytone support?

Raytone works with clients that let you configure an OpenAI-compatible base URL and API key. Common starting points include:

- **Official OpenAI SDKs**: Python / Node.js / .NET / Java
- **Popular frameworks**: LangChain / LlamaIndex
- **Developer tools**: Codex / Cursor / Cline / CherryStudio / Dify

Tool compatibility depends on the protocol and model that the tool requires. Use the relevant integration guide and confirm that the required model is present in the live catalog.

### What is the model ID format? How do I know which models are available?

Raytone accepts the bare `modelName` shown in the live catalog, without a provider prefix. Examples available when this guide was updated included `glm-5.1` and `kimi-k2.6`; availability can change. The [Models page](/models) is the source of truth, and an API key can query `GET /v1/models` at runtime.

### Does Raytone support multimodal inputs (images / PDFs / audio)?

Only when the selected model and endpoint advertise the required capability. Check the live catalog's capability tags before sending images, documents, audio, or other non-text input. Do not assume every listed model supports every modality.

### How do I know when a streaming request has completed?

The stream ends when you receive `data: [DONE]`. On a normal completion, the last content-bearing chunk will have `choices[0].finish_reason` set to `stop` (normal end) or `length` (max_tokens reached). **Do not rely on connection close to determine completion** — use `[DONE]` as the authoritative signal.

### What should I do when I get a 429 error?

A 429 indicates a rate limit has been exceeded. There are several variants:

- `rpm_exceeded`: Requests per minute limit exceeded
- `tpm_exceeded`: Tokens per minute limit exceeded
- `concurrency_exceeded`: Concurrency limit exceeded
- `sse_exceeded`: Streaming connection limit exceeded

The `Retry-After` response header indicates the recommended number of seconds to wait. Implement an exponential backoff retry strategy. Quotas can be adjusted on the "Rate Limits" page in the Console.

### How do I fix a `context_length_exceeded` error?

The total token count of your messages has exceeded the model's context window. Solutions:

- Use tools like `tiktoken` to pre-calculate token counts and truncate accordingly
- Switch to a model with a larger context window
- Implement a sliding window that retains only the most recent N conversation turns
- Summarize long documents before passing them in

### Will Raytone automatically switch providers if one goes down?

Raytone supports health-aware routing, cooldowns, and failover when a model has an eligible backup route. A backup is not guaranteed for every model, so clients should still handle `429`, `503`, and `504` responses with bounded retries.

### What if I can't find the model I need?

If a model is not listed on the live Models page, treat it as unavailable. Contact `api-support@raytone.ai` to request an integration; a request does not imply availability or a delivery date.

---

## Account & Teams

### What is the difference between a personal account and an organization account?

- **Personal account**: Single-user use; all resources belong to one account.
- **Organization account**: Admins (Admin Users) can invite team members (Authorized Users) to share billing and resources, with support for multi-workspace isolation.

See Terms of Service §3 for details.

### What is a Workspace? When do I need one?

Workspaces let you isolate API Keys, routing policies, usage observability, and security policies by project, team, or environment (dev / staging / production). Each workspace has its own independent resource boundary with no cross-contamination.

If you're a solo user with no need for multi-environment isolation, **the default workspace is sufficient** — no additional configuration required.

### Can I belong to multiple workspaces at the same time?

Yes. A member can belong to multiple workspaces simultaneously, with keys and usage accounted for independently in each space. This is ideal for separating management by business line, environment, or client project.

### How do I create API Keys with different permissions for my team?

On the "API Keys" page in the Console, you can configure each key individually: the list of allowed models, a monthly token usage cap, and an RPM limit. We recommend creating separate keys for different projects and environments (dev / staging / production) to enforce permission isolation and track usage independently.

### What should I do if my API Key is compromised?

Immediately disable the compromised key in the Console, then create a new one. Raytone will never show you the plaintext of an issued key again — **the key is displayed only once at creation time**. Store it securely.

### How do I delete my account?

Contact support at `api-support@raytone.ai` to request account deletion. Please note:

- **Unconsumed Credits are forfeited upon account deletion and cannot be recovered**
- Certain data (e.g., billing records) must be retained for 7 years due to tax and compliance requirements
- Deletion requests are processed within 30 days

See Privacy Policy §4.2 / §11.2 for details.

### How do I report issues or submit feedback?

Contact support at `api-support@raytone.ai` for:

- Error codes, API anomalies
- Model output quality feedback
- Billing inquiries
- Product feature suggestions

Report security vulnerabilities separately at `security@raytone.ai`.

---

## Credits & Billing

### Which model price applies to my calls?

The effective input, output, and cache prices shown on the live Models page apply to Raytone calls. They may differ from a provider's direct price because product pricing policies can apply. Check the catalog before committing spend; the usage and billing records in the Console show the amount charged by Raytone.

### What payment methods does Raytone support?

V1 supports only credit / debit card payments processed through Stripe; all transactions are denominated in USD. **Cryptocurrency, PayPal, and AliPay are not supported.** We will provide advance notice if additional payment methods are added in the future.

### How does Raytone charge?

Raytone uses a prepaid Credits model. You top up Credits (denominated in USD), and each API call deducts Credits based on the model's token usage. The minimum transaction amount is **US$5** and the maximum is **US$25,000**.

### How do I request a refund?

Refunds on **unconsumed Credits** can be requested within **24 hours of purchase** by contacting support at `api-support@raytone.ai`. Credits that are consumed or purchases older than 24 hours are non-refundable.

**Stripe payment processing fees** and **platform service fees** are non-refundable. If Raytone terminates your account for a violation of the Terms of Service, any remaining Credits will be forfeited. See Terms of Service §4.1 for details.

### Do Credits expire?

Yes. Raytone reserves the right to expire **Credits that have not been consumed within 365 days of purchase**. We recommend estimating your consumption pace accordingly.

### What is Auto Recharge?

When Auto Recharge is enabled in the Console, the platform will automatically charge your designated payment method when your account Credits fall below a set threshold. You can cancel at any time through your account settings.

### Are prices tax-exclusive?

Yes. All fees are denominated in USD and **exclude** any applicable VAT, GST, sales tax, or similar government levies. Where required by applicable law, relevant taxes will be calculated and collected by Raytone or its payment processor at settlement. Customers holding a valid VAT/tax identification number may qualify for reverse-charge treatment.

### What happens if prices change?

Raytone will provide advance notice of any price changes. If you do not accept the change, you may stop using the service. Raytone also reserves the right to correct pricing errors or mistakes (including after an order has been accepted or payment collected): the corrected price may be applied (with any overcharge refunded), or the affected transaction may be cancelled with a full refund. See §4.4 for details.

### What should I do if Credits haven't arrived after topping up?

Credits typically arrive within 1 hour of Stripe processing. If they haven't arrived after 1 hour:

1. **Check your inbox** for a Stripe receipt email.
2. **Receipt received but Credits not credited** — Contact support at `api-support@raytone.ai` with your Stripe transaction ID.
3. **No receipt email** — The payment was likely declined; try a different card or payment method.

---

## Data & Privacy

### Will Raytone save my prompts and model responses?

**No.** Raytone does not persistently store your prompts or output text in its systems. All content is processed by Raytone solely in transit while routing to the selected model provider, and is discarded afterward.

We retain only **non-content metadata** (request timestamps, model names, token counts, costs, latency, status codes) for billing, security, abuse prevention, and service operations.

### Will Raytone use my data to train models?

**No.** Raytone does not train AI models and will not use your inputs or outputs to train any model.

### Will an upstream model provider save or train on my data?

They may. Each model provider has its own data policy — see the [Model Terms Page](https://platform.raytone.ai/docs/model-terms) for details.

**Raytone will not opt you out of provider training on your behalf** — you must review the Model Terms before submitting your inputs. If a Model Terms allows you to opt out of training, you must do so directly with that provider.

### Will Raytone proactively share my country information with providers?

**No.** Raytone will not proactively transmit your country of origin or precise geolocation to model providers. However, providers may independently infer this from technical data attached to the API request (e.g., IP addresses).

### Will my data be transferred across borders?

Yes. Raytone is incorporated in Hong Kong, with servers in the United States and potentially other jurisdictions. Data transfers for EU/UK/Swiss users are protected by EU Standard Contractual Clauses (SCCs). See Privacy Policy §9 for details.

### Can I export or delete my account data?

Yes. Under GDPR, you have rights of access, rectification, erasure, and data portability. Contact us at `api-support@raytone.ai` to exercise these rights; we will respond within 30 days.

Because Raytone does not store prompt/output content, the scope of exportable/deletable data covers: account information + billing records + usage metadata. See Privacy Policy §11.2 for details.

### Will Raytone provide my data to governments?

Only when required by applicable law. Raytone will not proactively provide user data to any government authority, but may comply with lawful requests from law enforcement agencies (e.g., subpoenas, court orders) as required by applicable laws and regulations. See Privacy Policy §3 for details.

---

## Service Guarantees & Legal

### Does Raytone guarantee the accuracy of model outputs?

**No.** Raytone acts solely as an API aggregation platform and assumes no responsibility for the accuracy, quality, or suitability of outputs. AI models may generate inaccurate, incomplete, or biased content.

You are solely responsible for evaluating outputs, implementing appropriate human review, and determining whether each model is suitable for your business, legal, security, privacy, and compliance requirements. **Not suitable for regulated, high-risk, safety-critical, legal, medical, financial, employment, or customer-facing critical use cases** (unless you have independently confirmed that the Model Terms permit such use). See Terms of Service §15 for details.

### Who is responsible for provider outages or model quality issues?

Model providers are responsible for their own models' availability, performance, and quality. Raytone is not liable for losses arising from a model provider's actions, omissions, terms, or access restriction decisions. See Terms of Service §5.4 / §5.5 for details.

### What is Raytone's legal entity?

**Raytone AI Lab Hong Kong Limited** (睿动AI香港有限公司), a company incorporated in Hong Kong. See Terms of Service §1 + §22 for details.

### What law governs the service? How are disputes resolved?

The Terms of Service are governed by the **laws of the Hong Kong Special Administrative Region**. Disputes are resolved by arbitration administered by the **Hong Kong International Arbitration Centre (HKIAC)**, with Hong Kong as the seat of arbitration and English as the language of arbitration. See Terms of Service §17 / §18 for details.

### How do I contact support?

All user inquiries, refund requests, GDPR rights, and other matters can be directed to **[api-support@raytone.ai](mailto:api-support@raytone.ai)**.

### How do I report a security vulnerability?

Security researchers can report vulnerabilities to **[security@raytone.ai](mailto:security@raytone.ai)**. Raytone welcomes responsible disclosure.
