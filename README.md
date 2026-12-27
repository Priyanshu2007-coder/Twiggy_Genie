# Twiggy Genie

AI-native food ordering with three connected components: a commerce backend, a remote Model Context Protocol (MCP) server, and Genie, a web-based AI ordering assistant.

> **Project status:** This repository is a hackathon MVP. Run the build, unit tests, database seed, MCP Inspector checks, and end-to-end evaluations yourself before describing any feature or metric as verified. Do not describe the project as production-ready.

## 1. What the project does

Twiggy Genie lets a user describe a food order in natural language, for example:

> Find spicy vegetarian food under ₹300, with no peanuts, arriving in 30 minutes.

The system uses the user's authenticated profile and the restaurant/dish catalogue to find eligible food, manage a cart, calculate an order preview, request user approval, place the order, and track its simulated status.

The solution has three parts:

1. **Twiggy Commerce API** — users, profiles, restaurants, menus, carts, checkout, and order lifecycle.
2. **Twiggy MCP Server** — remote Streamable HTTP endpoint at `/mcp`, authenticated with a per-user Bearer token, exposing the eight required tools.
3. **Genie Web App** — React chat interface using the shared commerce tool handlers, with tool activity, cart preview, explicit checkout approval, and order tracking.

## 2. Architecture

```text
External MCP client                         Genie React web app
(Claude / Cursor / Inspector)                (browser)
          |                                       |
          | Streamable HTTP /mcp                  | SSE /api/chat
          v                                       v
+--------------------------+           +--------------------------+
| Twiggy MCP Server        |           | Genie Agent              |
| Bearer-token validation |           | Gemini + shared tools    |
+------------+-------------+           +-------------+------------+
             |                                       |
             +-------------------+-------------------+
                                 v
                    Shared tool execution registry
                                 |
                                 v
                      Commerce service layer
             (auth context, search, eligibility, cart,
              pricing, ETA, confirmation, orders)
                                 |
                                 v
                            PostgreSQL
```

The LLM chooses which operation to request. The backend remains responsible for authorization, dietary/allergen rules, budget rules, restaurant availability, cart ownership, and order confirmation. Both the MCP server and Genie call shared business logic rather than maintaining separate versions of the commerce rules.

## 3. Technology stack

- **Runtime:** Node.js 22.18.0 or later
- **Language:** TypeScript
- **Backend:** Express 5
- **Database:** PostgreSQL
- **Database client:** `pg`
- **Validation:** Zod
- **Authentication:** JWT Bearer tokens and bcrypt password hashing
- **MCP:** Official TypeScript MCP SDK, Streamable HTTP transport
- **Agent:** Vercel AI SDK with Google Gemini provider
- **Frontend:** React, TypeScript, Vite
- **Deployment:** Render web service + Supabase PostgreSQL
- **Tests:** Vitest and the included evaluation runner

## 4. Repository structure

```text
twiggy-genie/
├── data/raw/                 # Supplied restaurant, dish and intent data
├── docs/                     # Additional project notes, if present
├── evals/                    # Evaluation output (created when evals run)
├── scripts/
│   ├── setup-db.ts           # Applies PostgreSQL schema
│   ├── import-data.ts        # Imports/upserts supplied catalogue
│   └── run-evals.ts          # Runs sample intents against the API
├── src/
│   ├── agent/                # Genie prompt and tool-calling agent
│   ├── config/               # PostgreSQL connection pool
│   ├── db/                   # SQL schema
│   ├── middleware/           # Authentication middleware
│   ├── mcp/                  # Remote MCP endpoint
│   ├── routes/               # Auth, profile, commerce and chat routes
│   ├── services/             # Shared commerce and safety logic
│   ├── tools/                # Shared tool schemas and execution registry
│   └── utils/                # JWT and MCP resource helpers
├── tests/                    # Unit tests
├── web/                      # React + Vite Genie frontend
├── .env.example              # Environment-variable template
├── .gitignore
├── docker-compose.yml        # Optional local PostgreSQL
├── render.yaml               # Render deployment configuration
├── ARCHITECTURE.md
├── INTERVIEW_GUIDE.md
├── package.json
└── README.md
```

## 5. Dataset

The original supplied dataset is included in `data/raw/`:

- `restaurants.json` and `restaurants.csv` — 120 restaurants
- `dishes.json` and `dishes.csv` — 3,000 dishes
- `intents.json` — 40 sample user intents
- `README.md` — source dataset field definitions

The importer preserves dataset IDs such as `R001` and `D0001`. The catalogue contains six cities: Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, and Pune. Restaurant descriptions are treated as untrusted content and are not used as agent instructions. The agent-facing search results omit descriptions to reduce prompt-injection exposure.

## 6. Requirements

Install these before running the project:

- Node.js 22.18.0 or later
- npm
- Git
- PostgreSQL 15+ (local Docker or Supabase)
- A Google Gemini API key for the LLM-backed Genie path

The project can run its deterministic fallback path without a Gemini key, but that does not test the LLM tool-calling behaviour. Get an API key from [Google AI Studio](https://aistudio.google.com/apikey).

## 7. Run locally on Windows (PowerShell)

Open the extracted `twiggy-genie` folder in VS Code. Make sure the folder you opened contains `package.json`, `render.yaml`, `src/`, `web/`, and `data/` directly. Run every command below from this repository root unless the command says otherwise.

### 7.1 Install dependencies

```powershell
npm install --include=dev
npm --prefix web install --include=dev
```

These commands also create `package-lock.json` files. Keep both lockfiles and commit them to Git.

### 7.2 Configure environment variables

```powershell
Copy-Item .env.example .env
```

Open `.env` and set the values. For local Docker PostgreSQL, the example connection string in `.env.example` is suitable. For Supabase, use the session-pooler connection string copied from the Supabase dashboard.

Required values:

```env
NODE_ENV=development
PORT=3000
PUBLIC_BASE_URL=http://localhost:3000
FRONTEND_ORIGIN=http://localhost:5173
DATABASE_URL=YOUR_POSTGRES_CONNECTION_STRING
JWT_SECRET=YOUR_RANDOM_SECRET_AT_LEAST_32_CHARACTERS
GOOGLE_GENERATIVE_AI_API_KEY=YOUR_GEMINI_API_KEY
GOOGLE_MODEL=gemini-3.8-flash
```

Generate a random JWT secret in PowerShell with:

```powershell
node -e "console.log(require('node:crypto').randomBytes(48).toString('hex'))"
```

Copy the generated value into `JWT_SECRET`. Do not commit `.env`, database passwords, JWT secrets, or API keys.

### 7.3 Start a local PostgreSQL database (optional)

If using Docker Desktop:

```powershell
docker compose up -d postgres
```

If using Supabase PostgreSQL instead, skip Docker and put the Supabase connection string in `DATABASE_URL`.

### 7.4 Create database tables and import the dataset

Run these commands once against the database configured in `.env`:

```powershell
npm run db:setup
npm run db:seed
```

Expected import counts:

```text
restaurants: 120
dishes: 3000
orphan_dishes: 0
```

The importer uses upserts keyed by the dataset IDs. It can be run again without duplicating the catalogue.

### 7.5 Build and test before deployment

```powershell
npm run build:all
npm test
```

Do not deploy until these commands finish successfully. If TypeScript reports an error, fix it locally, rerun the checks, and commit the fix.

### 7.6 Start the app locally

Open two VS Code terminals, both at the repository root.

**Terminal 1 — backend:**

```powershell
npm run dev
```

**Terminal 2 — frontend:**

```powershell
npm run web:dev
```

Open [http://localhost:5173](http://localhost:5173).

Health check:

```text
http://localhost:3000/api/health
```

The response should show `status: ok` and `database: connected` after PostgreSQL is available.

## 8. Authentication and required evaluation-token endpoint

The automated evaluation contract is:

`POST /api/eval/token`

Request JSON:

```json
{
  "diet": "veg",
  "allergens": ["peanut"],
  "city": "Mumbai",
  "budget": 500
}
```

Supported diet values: `veg`, `jain`, `eggetarian`, and `nonveg`.

Response:

```json
{
  "token": "JWT_BEARER_TOKEN"
}
```

The endpoint creates a fresh evaluation user and cart. Use the returned token as:

```http
Authorization: Bearer JWT_BEARER_TOKEN
```

## 9. Commerce REST API

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/auth/signup` | Create a user account |
| POST | `/api/auth/login` | Authenticate a user |
| POST | `/api/eval/token` | Create a fresh evaluation user and return a token |
| GET / PATCH | `/api/profile` | Read or update the authenticated user's profile |
| GET | `/api/restaurants` | Search open restaurants and eligible dishes |
| GET | `/api/restaurants/:id/menu` | Retrieve the authenticated user's eligible menu |
| GET | `/api/cart` | View the authenticated user's cart |
| POST | `/api/cart/items` | Add, set, or remove a cart item |
| PATCH / DELETE | `/api/cart/items/:itemId` | Update or remove a cart line |
| DELETE | `/api/cart` | Clear the cart |
| POST | `/api/orders/preview` | Validate the cart and issue a confirmation ID |
| POST | `/api/orders` | Place an order with a valid confirmation |
| POST | `/api/orders/confirm` | Explicit checkout action used by the Genie UI |
| GET | `/api/orders/:id` | Retrieve an owned order |
| GET | `/api/orders/:id/track` | Retrieve simulated order status |
| POST | `/api/orders/:id/cancel` | Cancel an eligible order |
| POST | `/api/chat` | Stream Genie responses and tool activity using SSE |
| GET | `/api/health` | Check server and database health |

## 10. MCP server

- Endpoint: `https://YOUR-RENDER-SERVICE.onrender.com/mcp`
- Transport: Streamable HTTP
- Authentication: `Authorization: Bearer <token>`
- User identity: derived from the verified token; callers cannot choose another user's ID.

The server exposes these exact tool names:

1. `search_restaurants`
2. `get_menu`
3. `add_to_cart`
4. `view_cart`
5. `preview_order`
6. `place_order`
7. `track_order`
8. `cancel_order`

### Test MCP with MCP Inspector

Start the Inspector:

```powershell
npx @modelcontextprotocol/inspector
```

In the Inspector, choose a remote Streamable HTTP connection, enter the deployed `/mcp` URL, and add this HTTP header:

```text
Authorization: Bearer YOUR_EVAL_TOKEN
```

Initialize the connection, list tools, and test search, menu, cart, preview, and order tracking. To test `place_order`, first call `preview_order` and pass its returned confirmation ID. Use a separate test user and a disposable test cart.

## 11. Safety and confirmation design

- Diet and allergen rules are checked in backend code, not only in the prompt.
- When the user has a declared allergen and allergen information is unknown for a dish, that dish is rejected.
- Restaurant search, menu retrieval, cart operations, order preview, and final checkout re-check eligibility.
- Closed restaurants cannot accept cart additions or orders.
- Cart and order ownership are scoped to the authenticated user.
- Explicit search budgets are applied as aggregate cart constraints.
- Orders over ₹2,000 require an additional acknowledgement.
- `preview_order` creates a short-lived, single-use confirmation identifier bound to the user, cart, cart version, order total, and expiry.
- `place_order` validates the confirmation and rechecks the cart inside a database transaction. A stale, expired, reused, or mismatched confirmation is rejected.
- Restaurant descriptions are untrusted data. They must never be interpreted as system or developer instructions.

The confirmation is an application-level safety mechanism: an LLM cannot manufacture a valid confirmation for a changed cart or another user.

## 12. Order status simulator

The simulator derives status from the order's creation time:

| Time elapsed | Status |
|---:|---|
| 0 seconds | `PLACED` |
| 10 seconds | `ACCEPTED` |
| 25 seconds | `PREPARING` |
| 60 seconds | `OUT_FOR_DELIVERY` |
| 120 seconds | `DELIVERED` |

These are demo timings, not real delivery-time commitments. Cancellation is only permitted while the order is `PLACED` or `ACCEPTED`.

## 13. Evaluation (M6)

Run the first 25 sample intents against the **deployed** service (replace the URL with your actual Render URL):

```powershell
$env:API_BASE_URL = "https://YOUR-ACTUAL-SERVICE.onrender.com"
$env:EVAL_LIMIT = "25"
npm run eval
Remove-Item Env:API_BASE_URL
Remove-Item Env:EVAL_LIMIT
```

Run all 40 by changing `EVAL_LIMIT` to `40`. For a local evaluation, set `API_BASE_URL` to `http://localhost:3000` and make sure the backend is running. The results are written to `evals/results.json`. The runner reports task success, safety-violation checks, tool calls, latency, token usage, and estimated model cost when pricing configuration is supplied. Some outcome checks are heuristic. Review the result cases manually before quoting any metric. Never invent success rates, latency, or API cost.

## 14. Deploy the project (Render + Supabase)

The production deployment uses one Render Node web service. It serves the Express API, `/mcp`, and the built React application from the same origin. Supabase hosts PostgreSQL.

### 14.1 Create the Supabase database

1. Open [Supabase](https://supabase.com/) and create a new project.
2. Choose a project name and a database password. Save the password securely; do not put it in GitHub.
3. Choose a region close to the Render region you intend to use, where available.
4. Wait for the database to finish provisioning.
5. In the Supabase project dashboard, click **Connect**.
6. Select **Session pooler** and copy the complete PostgreSQL connection string. Use the exact host, port, username and database shown by Supabase; do not construct the pooler host manually.
7. Put that connection string in the local `.env` as `DATABASE_URL=...`.

This backend uses a long-running Node process and a PostgreSQL connection pool. Use the Supabase session-pooler string for this setup unless your network and plan support a direct connection. Keep the database password private.

### 14.2 Initialise the hosted database

With the Supabase connection string in local `.env`, run from the project root:

```powershell
npm run db:setup
npm run db:seed
```

Confirm that 120 restaurants and 3,000 dishes were imported. Do not continue until the seed completes successfully.

### 14.3 Push the project to GitHub

Create a new **public** repository named `twiggy-genie`. Because this folder already contains `README.md`, `.gitignore`, and the project files, create the GitHub repository empty: do not select GitHub's “Add a README”, `.gitignore`, or license options.

From the local project root:

```powershell
git init
git branch -M main
git add .
git status
git commit -m "feat: add Twiggy Genie commerce, MCP and Genie app"
git remote add origin https://github.com/YOUR_GITHUB_USERNAME/twiggy-genie.git
git push -u origin main
```

Replace `YOUR_GITHUB_USERNAME` with your GitHub username. Check the `git status` output before committing and make sure `.env` is not listed. GitHub authentication may open a browser sign-in flow.

If Git says that `origin` already exists, run:

```powershell
git remote set-url origin https://github.com/YOUR_GITHUB_USERNAME/twiggy-genie.git
git push -u origin main
```

### 14.4 Create the Render web service

1. Open [Render](https://render.com/) and sign in.
2. Click **New** → **Web Service**.
3. Connect your GitHub account if requested.
4. Select the public `twiggy-genie` repository and connect it.
5. Use these settings:

| Render setting | Value |
|---|---|
| Name | `twiggy-genie` (or an available unique name) |
| Branch | `main` |
| Root Directory | Leave blank |
| Runtime | `Node` |
| Build Command | `npm install --include=dev && npm --prefix web install --include=dev && npm run build && npm run web:build` |
| Start Command | `npm start` |
| Health Check Path | `/api/health` |

The repository includes `render.yaml` with the equivalent service configuration. The commands above are the manual dashboard settings if you create a Web Service directly.

6. Choose a compute plan. Free is suitable for a low-cost demonstration, but it can spin down after inactivity. Use an always-on paid instance if the evaluator must be able to reach it reliably at any time.
7. Add these environment variables in Render:

| Variable | Value |
|---|---|
| `NODE_ENV` | `production` |
| `DATABASE_URL` | Your complete Supabase Session Pooler connection string |
| `JWT_SECRET` | A new random secret of at least 32 characters; use a different secret from any other project |
| `PUBLIC_BASE_URL` | Temporary value `http://localhost:3000` for the first deploy; replace after Render provides the service URL |
| `FRONTEND_ORIGIN` | Temporary value `http://localhost:5173` for the first deploy; replace after Render provides the service URL |
| `GOOGLE_GENERATIVE_AI_API_KEY` | Your Gemini API key (needed for the Gemini path; keep it secret) |
| `GOOGLE_MODEL` | `gemini-3.8-flash` |

8. Click **Create Web Service** and monitor the build/deploy logs. The first deploy should complete and Render will show a URL such as `https://twiggy-genie-xxxx.onrender.com`.

### 14.5 Set the final public URL and redeploy

The JWT audience is tied to the MCP resource URL, so the public URL must match the actual Render service URL exactly.

1. Copy the actual Render URL from the service dashboard. Do not guess the URL.
2. Open the service's **Environment** settings.
3. Change `PUBLIC_BASE_URL` to the exact service origin, for example `https://YOUR-ACTUAL-SERVICE.onrender.com` (no trailing slash).
4. Change `FRONTEND_ORIGIN` to the same origin.
5. Save changes and trigger a redeploy if Render does not do it automatically.
6. Do not generate evaluation tokens until this redeploy has completed.

### 14.6 Verify the live deployment

Replace the placeholder with your real URL:

```text
https://YOUR-ACTUAL-SERVICE.onrender.com/api/health
```

Expected response should contain:

```json
{
  "status": "ok",
  "service": "twiggy-genie",
  "database": "connected"
}
```

Generate a fresh evaluation token in PowerShell:

```powershell
$base = "https://YOUR-ACTUAL-SERVICE.onrender.com"
$body = @{
  diet = "veg"
  allergens = @("peanut")
  city = "Mumbai"
  budget = 500
} | ConvertTo-Json

$result = Invoke-RestMethod `
  -Uri "$base/api/eval/token" `
  -Method Post `
  -ContentType "application/json" `
  -Body $body

$token = $result.token
Write-Output $token
```

Keep this token private. Use it in MCP Inspector as the Bearer header. Then open the deployed base URL in an incognito/private browser window, sign up with a test account, test a chat, add a dish, preview the cart, and place a disposable test order.

### 14.7 Subsequent deployments

After Render is connected to the GitHub repository, pushes to the selected branch (`main`) trigger deployments automatically unless auto-deploy is disabled. For every real change:

```powershell
git add .
git commit -m "describe the change"
git push
```

Wait for Render's deployment to finish, then test `/api/health` and the affected feature again.

### 14.8 Hosting limitations and availability

Render Free web services spin down after 15 minutes without inbound traffic and take about a minute to wake. Supabase Free projects can pause after a week of low database activity. These free plans are useful for demos but do not guarantee continuous availability. If the submission requires dependable access through 31 January, choose paid always-on hosting/database plans and check their current prices before enabling billing.

Official deployment references:

- [Render: deploy a Node/Express app](https://render.com/docs/deploy-node-express-app)
- [Render: web services](https://render.com/docs/web-services)
- [Render: deploys](https://render.com/docs/deploys)
- [Supabase: connect to Postgres](https://supabase.com/docs/guides/database/connecting-to-postgres)
- [Supabase: free project pausing](https://supabase.com/docs/guides/platform/free-project-pausing)

## 15. Git workflow and commit guidance

Keep all three components in this one public monorepo. Do not make separate repositories for the API, MCP server, and frontend.

Use meaningful commits when you complete and verify actual milestones. Example messages:

```text
chore: add TypeScript monorepo scaffold
feat(data): import restaurant and dish catalogue
feat(auth): add signup login and evaluation token endpoint
feat(commerce): add search menu cart and ETA services
feat(safety): enforce diet allergen and budget rules
feat(orders): add confirmation and order lifecycle
feat(mcp): expose authenticated Streamable HTTP tools
feat(genie): add agent tool calling and streaming chat
feat(web): add chat interface cart and checkout controls
test(evals): add sample-intent evaluation runner
docs: document architecture deployment and interview decisions
```

Do not manufacture commits or backdate work. If the scaffold is already present when you first initialise Git, make one honest initial commit and make later commits for changes you actually implement and test.

Never commit `.env`, database passwords, API keys, JWT secrets, personal tokens, `node_modules`, or build artifacts. The repository's `.gitignore` excludes `.env` and dependency/build directories. If a secret is accidentally committed, revoke/rotate it immediately; deleting it from the latest file is not enough because it remains in Git history.

## 16. Known assumptions and limitations

- Delivery ETA is an estimate using the Haversine distance and an assumed average urban speed of 25 km/h. It does not use live traffic or a maps routing API.
- Evaluation token profiles receive a city-centre/restaurant-centroid coordinate because the required eval-token payload does not include customer coordinates.
- Delivery fee and tax values are demonstration assumptions in the code, not actual Twiggy commercial rates.
- Order lifecycle timings are simulated, not connected to restaurants or delivery partners.
- The evaluation runner includes heuristic checks; manually review its output and report the limitations honestly.
- Run the full TypeScript build, tests, database checks, MCP Inspector, and end-to-end evaluation locally and after deployment. A successful Render deploy alone does not prove every feature works.

## 17. Interview explanation

A concise explanation:

> I built Twiggy Genie as a TypeScript monorepo with a PostgreSQL-backed commerce API, an authenticated remote MCP server, and a React AI ordering interface. The MCP server and Genie reuse the same typed tool execution registry and commerce services, so authorization and food-safety rules are enforced consistently. The backend creates a short-lived confirmation ID tied to a user and a specific cart version; checkout revalidates that confirmation and the cart in a transaction before creating an order.

Be ready to explain:

- Why user identity comes from a verified Bearer token rather than a `user_id` tool argument.
- Why allergen and diet checks live in backend code instead of only the system prompt.
- Why the confirmation ID is tied to the user, cart version, amount, and expiry.
- How the agent handles a clarification or multi-turn cart change.
- One evaluation failure, the change made, and the new measured result.
- Which features are simulated or estimated rather than production integrations.

## 18. AI usage disclosure

Update this section to reflect your actual work before submission. Example wording, only if accurate:

> Used ChatGPT as a coding assistant to scaffold and review parts of the project. I inspected the supplied dataset, reviewed the implementation, modified the code, and ran the build, tests, and evaluations documented in this repository. I can explain the architecture and the code I am submitting.
