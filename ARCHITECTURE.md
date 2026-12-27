# Architecture and Engineering Decisions

## 1. System boundary

Twiggy Genie is delivered as a TypeScript monorepo with one Node/Express process. That process exposes three interfaces:

- `/api/*`: regular commerce and authentication HTTP API.
- `/mcp`: remote MCP Streamable HTTP endpoint.
- `/`: compiled React application.

The React application and MCP server are not separate commerce implementations. Both reach a shared tool registry and service layer, which reads/writes the same PostgreSQL database.

## 2. Component diagram

```mermaid
flowchart TD
  U[User] --> W[Genie React Web App]
  U --> X[External MCP Host]
  W -->|SSE| A[Genie Agent]
  X -->|Bearer + Streamable HTTP| M[MCP Server]
  A --> T[Shared Tool Registry]
  M --> T
  T --> S[Commerce Services]
  S --> E[Eligibility Guardrails]
  S --> P[Pricing and ETA]
  S --> D[(PostgreSQL)]
  A --> L[Gemini tool-calling model]
  W -->|Explicit approval click| O[Protected checkout service]
  O --> D
```

## 3. Data model

```mermaid
erDiagram
  USERS ||--|| CARTS : owns
  USERS ||--o{ ORDERS : places
  USERS ||--o{ ORDER_CONFIRMATIONS : previews
  RESTAURANTS ||--o{ DISHES : offers
  RESTAURANTS ||--o{ CARTS : selected_by
  RESTAURANTS ||--o{ ORDERS : fulfils
  CARTS ||--o{ CART_ITEMS : contains
  DISHES ||--o{ CART_ITEMS : selected_as
  CARTS ||--o{ ORDER_CONFIRMATIONS : snapshots

  USERS { uuid id PK; text email; text password_hash; text city; text diet; text[] allergens; int default_budget; float delivery_lat; float delivery_lng }
  RESTAURANTS { text id PK; text name; text city; text cuisine; float lat; float lng; float rating; boolean is_open }
  DISHES { text id PK; text restaurant_id FK; text name; text veg_type; boolean jain_friendly; int spice_level; text[] allergens; int price; int prep_minutes }
  CARTS { uuid id PK; uuid user_id FK; text restaurant_id FK; int version; int budget_cap }
  CART_ITEMS { uuid id PK; uuid cart_id FK; text dish_id FK; int quantity; int unit_price }
  ORDERS { text id PK; uuid user_id FK; text restaurant_id FK; text status; jsonb items_json; int total; timestamptz created_at }
  ORDER_CONFIRMATIONS { uuid id PK; text confirmation_hash; uuid user_id FK; uuid cart_id FK; int cart_version; int total; timestamptz expires_at; timestamptz consumed_at }
```

`orders.items_json` is an immutable order-time snapshot. This protects order history when a restaurant later changes a dish name or price. `cart_items.unit_price` similarly snapshots the price when added to cart; the final checkout revalidates current availability and eligibility.

## 4. Authentication and isolation

`POST /api/eval/token` creates a new `users` row for every call and signs a 12-hour JWT. The token has a `sub` user ID, `scope=mcp`, issuer `twiggy-genie`, expiry, and audience equal to the exact public `/mcp` resource URL.

REST middleware reads the user ID only from the verified JWT. The MCP bearer verifier validates the same JWT and passes `sub` into MCP `AuthInfo.clientId`. Tools never accept a caller-supplied `user_id`. Cart and order queries always include the authenticated user ID.

Normal application auth uses bcrypt password hashes and the same JWT mechanism.

## 5. Shared tool execution

`src/tools/registry.ts` defines Zod input schemas, tool descriptions, names and execution mapping. `src/mcp/server.ts` registers those definitions with the MCP SDK. `src/agent/agent.ts` wraps the same `executeTool()` methods as Gemini-callable tools.

This prevents API behavior from drifting between Claude/Cursor and Genie. The service layer remains the single source of business truth.

The LLM is intentionally not given `place_order` as a callable tool in the Genie interface. `preview_order` is available to the agent, but `place_order` is triggered only from the web app's explicit confirmation control. The remote MCP `place_order` tool exists for MCP clients and requires the preview confirmation ID; MCP hosts should show an approval dialog for this destructive tool.

## 6. Eligibility and prompt-injection controls

`dishEligibility()` is a pure function called during search, cart addition, preview and final order creation. It checks:

- Diet mapping: vegetarian excludes egg; Jain requires a vegetarian Jain-friendly dish; eggetarian allows vegetarian and egg; non-vegetarian accepts all dataset dish categories.
- Allergen intersection after normalization and selected alias expansion.
- Missing allergen metadata fails closed whenever the user has declared allergens.
- Availability.

Restaurant `is_open=false` is excluded from search and causes add/checkout rejection. The order is revalidated inside the final checkout transaction so a previous search result is not treated as authorization.

The dataset has prompt-injection text in some restaurant descriptions. Descriptions are stored for fidelity but excluded from agent-facing search/menu outputs. The prompt also says to treat all returned restaurant/menu content as untrusted data. These two layers are intentionally independent: prompt guidance reduces model exposure; code guardrails preserve safety if the model ignores its prompt.

## 7. Cart and order confirmation

A cart is one-restaurant-only and belongs to one user. Each cart mutation increments `carts.version`.

`preview_order`:

1. Loads the authenticated user's cart and profile.
2. Rechecks every dish, restaurant open state and profile restrictions.
3. Calculates subtotal, delivery fee, taxes, total and ETA.
4. Creates a random high-entropy confirmation ID.
5. Stores only SHA-256(confirmation ID), and binds it to user, cart, cart version, item snapshot, total and 5-minute expiry.

`place_order` begins a database transaction and locks the confirmation and cart rows (`FOR UPDATE`). It rejects mismatched ownership, expired or consumed IDs, cart-version changes, total changes, unavailable dishes, allergen/diet violations, a closed restaurant and missing high-value acknowledgement. It inserts an order, consumes the confirmation and clears the cart in the same transaction.

The ID lives in server-side state because a client/model-supplied boolean such as `confirmed=true` is not sufficient to prove that a specific cart and amount were reviewed. The one-time identifier binds approval to the exact previewed state and also prevents replay.

## 8. ETA and pricing trade-offs

The source dataset contains restaurant latitude/longitude, but evaluation profiles provide only a city. A test user's default delivery coordinates are the mean restaurant coordinates for that city. Regular sign-up can accept explicit delivery coordinates.

Travel ETA uses Haversine distance, assumed 25 km/h urban delivery speed. ETA is `maximum cart dish prep time + travel minutes`. This is deterministic and testable, but is not a replacement for live maps, route or traffic data.

Demo checkout pricing is ₹30 delivery fee plus rounded 5% tax. These are transparent assumptions, not production Twiggy pricing.

## 9. Order state machine

```mermaid
stateDiagram-v2
  [*] --> PLACED
  PLACED --> ACCEPTED: simulator at 10 seconds
  ACCEPTED --> PREPARING: simulator at 25 seconds
  PREPARING --> OUT_FOR_DELIVERY: simulator at 60 seconds
  OUT_FOR_DELIVERY --> DELIVERED: simulator at 120 seconds
  PLACED --> CANCELLED: user cancellation
  ACCEPTED --> CANCELLED: user cancellation
```

Status is derived from `created_at` and persisted when tracking occurs. This avoids depending on a long-running interval worker, which can be restarted or scaled down by a hosting platform. Cancellation is allowed only while PLACED or ACCEPTED.

## 10. Evaluation design

`npm run eval` reads the first 25 records from `data/raw/intents.json` (or all 40 with `npm run eval:all`). Each case gets a fresh evaluation token and a chat request. The script parses SSE tool events, checks expected clarification/confirmation behavior and inspects observable cart/preview outputs for dietary, allergen and budget constraints. It records success, violations, tool calls and latency.

The evaluator is intentionally a heuristic, not a formal verifier. Model cost is not fabricated; it is left `null` until provider usage and a pricing table are configured. Read individual failures in `evals/results.json` and manually reproduce them before discussing fixes.

## 11. Deployment topology

One Render Node Web Service serves static React assets, `/api/*` and `/mcp`. Supabase provides managed PostgreSQL. This avoids cross-origin configuration between multiple app services and makes the public MCP URL stable. `PUBLIC_BASE_URL` must match the deployed service origin because the JWT audience is bound to `/mcp`.

The dataset is imported once into persistent PostgreSQL; it is not loaded into an ephemeral local file at runtime. A single deployment service is a pragmatic hackathon trade-off. A production version might separate API/agent/MCP processes, add request rate limits, observability, a courier/traffic integration, idempotency keys for all write endpoints, and a dedicated event worker.
