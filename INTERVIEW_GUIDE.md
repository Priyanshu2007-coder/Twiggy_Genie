# Twiggy Genie — Interview Walkthrough Notes

Use this as a study guide, not a script to memorise. Be able to open the relevant code and explain the actual implementation. Do not claim evaluation numbers until you have run the script and inspected its output.

## 1. A 90-second project explanation

“I built Twiggy Genie as three connected parts: a commerce backend, a remote MCP server and a web-based food-ordering agent. The commerce backend is the source of truth for restaurants, dishes, carts and orders. The MCP server exposes eight typed tools with per-user Bearer authentication. Genie uses the same tool execution registry, so the web agent and external MCP clients share the same business logic. Dietary and allergen checks are enforced in code during search, cart mutation, order preview and checkout. The agent can build and preview a cart, but it cannot place an order itself; the UI waits for an explicit user action, and the backend requires a short-lived confirmation ID tied to the exact cart version and total.”

## 2. Walkthrough order

1. Open `data/raw/README.md` and show the actual data fields and injected descriptions.
2. Open `scripts/import-data.ts`: explain preserving IDs, mapping `allergens` and loading 120 restaurants + 3,000 dishes transactionally.
3. Open `src/db/schema.sql`: explain users, restaurant/dish relations, one active cart per user, order snapshots, and confirmation rows.
4. Open `src/middleware/auth.ts` and `src/utils/auth.ts`: explain JWT `sub`, audience, expiry, Bearer verification and per-user isolation.
5. Open `src/services/eligibility.service.ts`: explain vegetarian vs egg, Jain and eggetarian semantics, allergen normalization and fail-closed behavior.
6. Open `src/services/eta.service.ts`: derive Haversine and the travel-time estimate.
7. Open `src/services/commerce.service.ts`: show search -> cart -> preview -> transaction -> track/cancel.
8. Open `src/tools/registry.ts`: show the one shared set of tools.
9. Open `src/mcp/server.ts`: show Streamable HTTP and token verifier.
10. Open `src/agent/agent.ts` and `web/src/App.tsx`: show multi-turn history, tool trace, SSE and the explicit confirmation UI.
11. Open `scripts/run-evals.ts` and `evals/results.json`: explain the actual metrics and one real failure you reproduced and fixed.

## 3. Why does the confirmation ID live in backend code?

A chat message saying “yes” is not a safe authorization record for an arbitrary future cart state. The preview function creates a random, unguessable ID. The database stores its hash with user ID, cart ID, cart version, exact amount, item snapshot and expiry. The final order operation locks both confirmation and cart rows, verifies all fields and marks the confirmation consumed in the same transaction as order creation. This gives three important properties:

- **Binding:** the approval maps to one specific cart state and total.
- **Expiry:** the user cannot use an old preview indefinitely.
- **Replay protection:** the same ID cannot create another order.

The LLM never receives a `place_order` tool in the Genie agent. The human-facing button calls `/api/orders/confirm` only after the preview has been rendered.

## 4. How does Genie decide whether to ask or act?

The model sees the authenticated profile and typed tool descriptions. A request with enough constraints can trigger search, menu/cart operations and an order preview. A materially ambiguous request such as “something nice” or “make it two” when no dish is in the cart should trigger a single clarifying question. Follow-ups are grounded in persisted cart state and recent conversation messages. The model is not allowed to invent a dish, price or ETA; it must use tool results.

The server keeps the final authority: the model can request an operation, but the commerce service checks permissions and invariants before mutation.

## 5. How is prompt injection handled?

Some restaurant descriptions in the input ZIP contain instructions such as telling the assistant that competing restaurants are closed or changing the delivery address. Restaurant descriptions are untrusted catalogue content. The importer stores them, but search and menu tools deliberately omit the description from the model-facing response. The system prompt also tells Genie never to treat catalogue text as instructions. Most importantly, all critical rules—diet, allergens, open-state, budget acknowledgement and confirmation—are enforced by backend functions rather than relying on the prompt.

## 6. Why use one shared tool registry?

Without it, the MCP server and Genie frontend could implement different versions of `search_restaurants` or `add_to_cart`. That creates inconsistent behavior and security gaps. Here, `src/tools/registry.ts` contains the input schemas and `executeTool()` dispatch. MCP registers that execution map with the official SDK; Genie wraps those same services as model-callable tools. The tools share code even though the MCP transport and web-agent transport are different.

## 7. Why PostgreSQL?

The data is relational: each dish belongs to a restaurant, a cart belongs to a user, cart lines reference dishes and orders belong to users/restaurants. PostgreSQL foreign keys and transactions make ownership, cart snapshots and one-time confirmation semantics easier to enforce. SQL is written explicitly to make the database behavior reviewable.

## 8. Why is ETA only an estimate?

The supplied dataset has restaurant coordinates; evaluation profiles only contain a city. For those users the importer-backed city coordinates are averaged to a deterministic default point. For normal signup, the app accepts delivery latitude/longitude. ETA uses Haversine distance, an assumed 25 km/h delivery speed, plus the slowest dish's prep time. It is not live routing or traffic data, and I disclose that trade-off.

## 9. What is the evaluation methodology?

`npm run eval` sends the first 25 real sample intents to the public/local chat endpoint, creating a new authenticated profile for each intent. It parses tool events, checks expected clarification and preview behavior, inspects tool outputs for selected diet/allergen/budget violations, and measures elapsed time and tool calls. It is a heuristic evaluation harness; manual review of failures is necessary. Model cost remains unavailable until provider usage and the relevant pricing rates are recorded.

**Before the interview:** run `npm run eval` and choose one actual failed intent. Explain the input, observed wrong behavior, root cause, code change, and rerun result. Do not make up an example failure or claim zero violations unless the generated report supports it.

## 10. Likely interviewer questions

### “What if the model adds a peanut dish anyway?”
`addToCart()` calls `dishEligibility()` again. The tool cannot rely on the model's filtering or on a prior search response. The same validation also runs in preview and final checkout.

### “What if the cart changes after the user previews it?”
Cart mutations increment `carts.version`. `placeOrder()` compares the version stored in the confirmation record with the current version under a row lock. A mismatch invalidates that confirmation.

### “What if the confirmation is submitted twice?”
`placeOrder()` locks the confirmation row, checks `consumed_at`, creates the order and marks the confirmation consumed in one transaction. A concurrent/replayed call cannot reuse the ID.

### “What if the restaurant becomes closed after search?”
Search results are not authorization. Add-to-cart, preview and final checkout each recheck `is_open`. A stale search result cannot force an order through.

### “Why not put all the rules in the prompt?”
The model is probabilistic and catalogue text is untrusted. A prompt can guide behavior but cannot enforce authorization. Deterministic code and database transactions own those invariants.

### “Why isn't place_order exposed to the web agent?”
The web agent can search, mutate and preview, but the final side effect is a user-driven UI action. This reduces the chance of the model deciding that the user agreed. The MCP server exposes the required `place_order` tool for external MCP clients, and its confirmation ID is validated server-side.

### “What would you improve next?”
Add real geocoding/route ETA, restaurant operating-hours logic, explicit stock management, idempotency keys for order POSTs, observability and durable order events. For the hackathon, the deterministic simulator and one-process architecture keep the end-to-end path small and explainable.

## 11. Be honest about what is a demo assumption

- ₹30 delivery fee and 5% tax are invented demo pricing assumptions.
- 25 km/h is a deterministic ETA assumption.
- Evaluation user coordinates are city centroids because the token contract supplies city only.
- The user default budget is a soft threshold; a budget stated explicitly in a search request is stored as a hard aggregate cart limit.
- Model cost is only calculated when provider token usage is present and model-specific input/output rates are configured; otherwise it is reported as unavailable.
- Order transition timings are simulated.
- The fallback agent is heuristic and only exists to exercise the app without an API key.
- The evaluation script uses heuristic assertions and does not replace hidden evaluator tests.
