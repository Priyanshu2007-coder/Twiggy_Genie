import { createMcpHandler, McpServer, OAuthError, OAuthErrorCode, type AuthInfo } from '@modelcontextprotocol/server';
import { createMcpExpressApp, requireBearerAuth, type OAuthTokenVerifier } from '@modelcontextprotocol/express';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { verifyUserToken, mcpResourceUrl } from '../utils/auth.js';
import { executeTool, toolDescriptions, toolSchemas, toolOutputSchemas, type ToolName } from '../tools/registry.js';

const verifier: OAuthTokenVerifier = {
  async verifyAccessToken(token: string): Promise<AuthInfo> {
    try {
      const claims = verifyUserToken(token);
      return {
        token,
        clientId: claims.sub,
        scopes: ['mcp'],
        expiresAt: claims.exp,
        resource: mcpResourceUrl()
      };
    } catch {
      throw new OAuthError(OAuthErrorCode.InvalidToken, 'Unknown or expired Twiggy bearer token.');
    }
  }
};

function createTwiggyMcpServer(userId: string): McpServer {
  if (!userId) throw new Error('MCP request has no authenticated user context.');
  const server = new McpServer({ name: 'twiggy-genie', version: '1.0.0' });
  const toolNames = Object.keys(toolSchemas) as ToolName[];
  for (const name of toolNames) {
    server.registerTool(
      name,
      {
        title: toolDescriptions[name].title,
        description: toolDescriptions[name].description,
        inputSchema: toolSchemas[name].shape,
        annotations: {
          readOnlyHint: ['search_restaurants', 'get_menu', 'view_cart', 'track_order'].includes(name),
          destructiveHint: ['place_order', 'cancel_order'].includes(name),
          idempotentHint: ['search_restaurants', 'get_menu', 'view_cart', 'track_order'].includes(name),
          openWorldHint: false
        }
      },
      async (rawInput: unknown) => {
        try {
          const input = toolSchemas[name].parse(rawInput);
          const result = await executeTool(userId, name, input as never);
          const output = name === 'search_restaurants' ? { restaurants: result } : result;
          const validated = toolOutputSchemas[name].parse(output);
          return {
            content: [{ type: 'text' as const, text: JSON.stringify(validated, null, 2) }],
            structuredContent: validated as Record<string, unknown>
          };
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Tool execution failed.';
          return { content: [{ type: 'text' as const, text: message }], isError: true };
        }
      }
    );
  }
  return server;
}

const mcpHandler = createMcpHandler(({ authInfo }) => createTwiggyMcpServer(authInfo?.clientId ?? ''));
const allowedHosts = [
  'localhost', '127.0.0.1', '0.0.0.0',
  ...(process.env.RENDER_EXTERNAL_HOSTNAME ? [process.env.RENDER_EXTERNAL_HOSTNAME] : []),
  ...(process.env.ALLOWED_MCP_HOSTS?.split(',').map((host) => host.trim()).filter(Boolean) ?? [])
];
const mcpApp = createMcpExpressApp({ host: '0.0.0.0', allowedHosts });
const mcpNodeHandler = toNodeHandler(mcpHandler);
const authMiddleware = requireBearerAuth({ verifier, requiredScopes: ['mcp'], expectedResource: mcpResourceUrl() });
mcpApp.all('/mcp', authMiddleware, (req, res) => {
  void mcpNodeHandler(req, res, req.body);
});

export { mcpApp };
