import { google } from '@ai-sdk/google';
import { streamText, isStepCount, tool, type ModelMessage } from 'ai';
import { z } from 'zod';
import type { Response } from 'express';
import { getCart, getMenu, getUserProfile } from '../services/commerce.service.js';
import { executeTool, searchRestaurantsSchema, getMenuSchema, addToCartSchema, emptySchema, orderIdSchema } from '../tools/registry.js';
import type { ToolName } from '../tools/registry.js';
import { buildSystemPrompt } from './system-prompt.js';

interface ChatMessage { role: 'user' | 'assistant'; content: string; }
interface PendingConfirmation {
  confirmation_id: string;
  total: number;
  estimated_eta_minutes: number;
  requires_additional_confirmation: boolean;
  items: unknown[];
  subtotal: number;
  delivery_fee: number;
  taxes: number;
  additional_confirmation_reason: string | null;
  expires_in_seconds: number;
}

type EventWriter = (event: string, payload: unknown) => void;

function emitToolEvent(send: EventWriter, type: 'tool_call' | 'tool_result' | 'tool_error', toolName: string, data: unknown) {
  if (type === 'tool_call') send(type, { toolName, input: data });
  else if (type === 'tool_error') send(type, { toolName, error: data instanceof Error ? data.message : String(data) });
  else send(type, { toolName, output: data });
}

function makeAiTools(userId: string, send: EventWriter, pending: { current: PendingConfirmation | null }) {
  const run = async <T extends ToolName>(name: T, input: unknown) => {
    emitToolEvent(send, 'tool_call', name, input);
    try {
      const parsed = (name === 'search_restaurants' ? searchRestaurantsSchema
        : name === 'get_menu' ? getMenuSchema
        : name === 'add_to_cart' ? addToCartSchema
        : name === 'view_cart' || name === 'preview_order' ? emptySchema
        : orderIdSchema).parse(input);
      const output = await executeTool(userId, name, parsed as never);
      if (name === 'preview_order') pending.current = output as PendingConfirmation;
      emitToolEvent(send, 'tool_result', name, output);
      return output;
    } catch (error) {
      emitToolEvent(send, 'tool_error', name, error);
      throw error;
    }
  };

  return {
    search_restaurants: tool({
      description: 'Search open restaurants and safe dishes by cuisine, query, price, spice and ETA. User diet and allergens are always read from their authenticated profile.',
      inputSchema: searchRestaurantsSchema,
      execute: (input) => run('search_restaurants', input)
    }),
    get_menu: tool({
      description: 'Get a restaurant menu filtered for this user profile. Use restaurant_id from search results.',
      inputSchema: getMenuSchema,
      execute: (input) => run('get_menu', input)
    }),
    add_to_cart: tool({
      description: 'Add or update a cart item. Backend rechecks allergens, diet, availability, and closed-restaurant status.',
      inputSchema: addToCartSchema,
      execute: (input) => run('add_to_cart', input)
    }),
    view_cart: tool({
      description: 'Read the current authenticated user cart and its calculated total.',
      inputSchema: emptySchema,
      execute: (input) => run('view_cart', input)
    }),
    preview_order: tool({
      description: 'Validate the cart and create an expiring confirmation id. Always show preview and wait for explicit user approval.',
      inputSchema: emptySchema,
      execute: (input) => run('preview_order', input)
    }),
    track_order: tool({
      description: 'Track the current status of an order owned by this user.',
      inputSchema: orderIdSchema,
      execute: (input) => run('track_order', input)
    }),
    cancel_order: tool({
      description: 'Cancel the specified order if it is still PLACED or ACCEPTED. Only call when the user asks to cancel.',
      inputSchema: orderIdSchema,
      execute: (input) => run('cancel_order', input)
    })
  };
}

function sendFinalText(send: EventWriter, text: string) {
  // The fallback path streams in small chunks so the same web client can be used
  // without a model API key. It is explicitly identified in the README as fallback.
  const words = text.match(/\S+\s*/g) ?? [text];
  for (const word of words) send('delta', { text: word });
}

function numberAfterBudget(text: string): number | undefined {
  const match = text.match(/(?:under|below|less than|within|max(?:imum)?)\s*(?:₹|rs\.?\s*|inr\s*)?(\d{2,6})/i)
    ?? text.match(/[₹]\s*(\d{2,6})/);
  return match ? Number(match[1]) : undefined;
}
function numberEta(text: string): number | undefined {
  const match = text.match(/(?:within|in|under|arrives? in)\s*(\d{1,3})\s*(?:mins?|minutes?)/i);
  return match ? Number(match[1]) : undefined;
}
function quantityFromText(text: string): number {
  const match = text.match(/\b(?:make it|for|quantity|qty|order|add)\s*(\d{1,2})\b/i)
    ?? text.match(/\b(?:make it|for)\s+(one|two|three|four|five|six|seven|eight|nine|ten)\b/i);
  if (!match) return 1;
  const words: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
  return Math.min(50, Number(match[1]) || words[match[1].toLowerCase()] || 1);
}
function cuisineFromText(text: string): string | undefined {
  const cuisines = ['South Indian', 'North Indian', 'Street Food', 'Chinese', 'Healthy', 'Seafood'];
  return cuisines.find((cuisine) => text.toLowerCase().includes(cuisine.toLowerCase()));
}
function queryFromText(text: string): string | undefined {
  const lower = text.toLowerCase();
  const restaurantMatch = lower.match(/(?:from|at)\s+([a-z0-9 ]{3,40}?)(?:,|\.|$)/i);
  if (restaurantMatch && /spice|house|junction|kitchen|express|hub|darbar|cafe|point/i.test(restaurantMatch[1])) {
    return restaurantMatch[1].trim();
  }
  const keywords = [
    'paneer', 'biryani', 'chicken', 'prawn', 'shrimp', 'curry', 'dosa', 'idli', 'vada',
    'pav', 'manchurian', 'noodles', 'fried rice', 'egg', 'tikka', 'dessert', 'sweet',
    'seafood', 'fish', 'mutton', 'chaat', 'pizza', 'burger', 'rice'
  ];
  const found = keywords.filter((keyword) => lower.includes(keyword));
  return found.length ? found.slice(0, 5).join(' ') : undefined;
}

async function runFallback(userId: string, messages: ChatMessage[], send: EventWriter) {
  const last = messages.at(-1)?.content?.trim() ?? '';
  const lower = last.toLowerCase();
  const profile = await getUserProfile(userId);
  const cart = await getCart(userId);
  const invoke = async (name: ToolName, input: unknown) => {
    emitToolEvent(send, 'tool_call', name, input);
    try {
      const output = await executeTool(userId, name, input as never);
      emitToolEvent(send, 'tool_result', name, output);
      return output;
    } catch (error) {
      emitToolEvent(send, 'tool_error', name, error);
      throw error;
    }
  };

  if (/\b(make it two|make it 2|make that two|increase.*quantity)\b/i.test(last)) {
    if (!cart.items.length) {
      const text = 'What would you like me to make two of? Your cart is currently empty.';
      sendFinalText(send, text); send('done', { pendingConfirmation: null, agentMode: 'fallback' }); return;
    }
    const item = cart.items[0];
    const output = await invoke('add_to_cart', { dish_id: item.dish_id, quantity: 2, operation: 'set' });
    const updated = await invoke('view_cart', {}) as Awaited<ReturnType<typeof getCart>>;
    const preview = await invoke('preview_order', {}) as PendingConfirmation;
    sendFinalText(send, `Updated ${item.name} to quantity 2. Your new cart total is ₹${updated.total}. Review the preview and confirm below before I place the order.`);
    send('done', { pendingConfirmation: preview, agentMode: 'fallback' }); return;
  }

  if (/\b(something nice|anything|whatever|surprise me|make it two)\b/i.test(lower) && !cart.items.length && !/paneer|chicken|biryani|dosa|prawn|dessert|noodles/i.test(lower)) {
    const text = 'What kind of food are you in the mood for, and is there a budget or delivery-time limit I should use?';
    sendFinalText(send, text); send('done', { pendingConfirmation: null, agentMode: 'fallback' }); return;
  }

  if (/\b(swap|replace)\b/i.test(lower) && cart.items.length && cart.restaurant_id) {
    const targetPhrase = last.match(/(?:swap|replace)\s+(?:the\s+)?(.+?)\s+(?:for|with)\b/i)?.[1]?.trim().toLowerCase();
    const target = (targetPhrase && cart.items.find((item) => item.name.toLowerCase().includes(targetPhrase))) || cart.items[0];
    const menu = await invoke('get_menu', { restaurant_id: cart.restaurant_id }) as { dishes: Array<{ id: string; name: string; spice_level: number }> };
    const alternative = menu.dishes.find((dish) => dish.spice_level < target.spice_level && !cart.items.some((item) => item.dish_id === dish.id));
    if (!alternative) {
      const text = `I could not find a lower-spice eligible alternative for ${target.name} in this restaurant. Would you like me to search other restaurants?`;
      sendFinalText(send, text); send('done', { pendingConfirmation: null, agentMode: 'fallback' }); return;
    }
    await invoke('add_to_cart', { dish_id: target.dish_id, quantity: 1, operation: 'remove' });
    await invoke('add_to_cart', { dish_id: alternative.id, quantity: target.quantity, operation: 'add' });
    const preview = await invoke('preview_order', {}) as PendingConfirmation;
    const text = `I swapped the cart to ${alternative.name}, which has a lower spice level. Review the updated preview and confirm below if it looks right.`;
    sendFinalText(send, text); send('done', { pendingConfirmation: preview, agentMode: 'fallback' }); return;
  }

  if (/\b(track|where is|status of)\b/i.test(lower)) {
    const orderId = last.match(/ORD-[A-Z0-9]+/i)?.[0];
    if (!orderId) {
      const text = 'Please share the order ID (for example, ORD-ABC123) so I can track it.';
      sendFinalText(send, text); send('done', { pendingConfirmation: null, agentMode: 'fallback' }); return;
    }
    const trace = await invoke('track_order', { order_id: orderId }) as { status: string };
    sendFinalText(send, `Your order ${orderId} is currently ${trace.status}.`);
    send('done', { pendingConfirmation: null, agentMode: 'fallback' }); return;
  }

  const explicitBudget = numberAfterBudget(last);
  const requestedEta = numberEta(last);
  const spiceLevel = /spicy|hot|very spicy/i.test(last) ? 4 : undefined;
  const cuisine = cuisineFromText(last);
  const query = queryFromText(last);
  const quantity = quantityFromText(last);
  const looksLikeFollowUp = /\b(make it|swap|replace|remove|increase|decrease)\b/i.test(last);
  if (looksLikeFollowUp && !cart.items.length) {
    const text = 'I do not have an item in your cart to modify yet. Which dish should I start with?';
    sendFinalText(send, text); send('done', { pendingConfirmation: null, agentMode: 'fallback' }); return;
  }

  const searchInput = {
    ...(query ? { query } : {}),
    ...(cuisine ? { cuisine } : {}),
    ...(explicitBudget != null ? { max_budget: explicitBudget } : {}),
    ...(requestedEta != null ? { max_eta_minutes: requestedEta } : {}),
    ...(spiceLevel != null ? { spice_level: spiceLevel } : {}),
    limit: 8
  };
  const found = await invoke('search_restaurants', searchInput) as Array<{
    restaurant_id: string; name: string; estimated_eta_minutes: number;
    matching_dishes: Array<{ id: string; name: string; price: number; estimated_total: number; spice_level: number }>;
  }>;
  const first = found.find((restaurant) => restaurant.matching_dishes.length > 0);
  if (!first) {
    const allergyNames = profile.allergens.length ? ` while avoiding ${profile.allergens.join(', ')}` : '';
    const text = `I could not find an eligible match in ${profile.city}${allergyNames} with those constraints. I have not added or ordered anything. Would you like to relax the budget or delivery-time limit?`;
    sendFinalText(send, text); send('done', { pendingConfirmation: null, agentMode: 'fallback' }); return;
  }
  const chosen = first.matching_dishes[0];
  await invoke('add_to_cart', { dish_id: chosen.id, quantity, operation: 'add' });
  const viewed = await invoke('view_cart', {}) as Awaited<ReturnType<typeof getCart>>;
  const preview = await invoke('preview_order', {}) as PendingConfirmation;
  const text = `I found ${chosen.name} at ${first.name}. The estimated delivery time is ${first.estimated_eta_minutes} minutes. Your cart total is ₹${viewed.total}. ${preview.requires_additional_confirmation ? `${preview.additional_confirmation_reason} ` : ''}Review the preview below; nothing has been ordered yet. Use the confirmation control only when you approve.`;
  sendFinalText(send, text);
  send('done', { pendingConfirmation: preview, agentMode: 'fallback' });
}

export async function handleGenieChat(userId: string, messages: ChatMessage[], res: Response): Promise<void> {
  const send: EventWriter = (event, payload) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
  };
  const profile = await getUserProfile(userId);
  if (!process.env.GOOGLE_GENERATIVE_AI_API_KEY) {
    await runFallback(userId, messages, send);
    return;
  }

  const pending = { current: null as PendingConfirmation | null };
  const modelMessages = messages.slice(-20).map((message) => ({
    role: message.role,
    content: message.content
  })) as ModelMessage[];
  const result = streamText({
    model: google(process.env.GOOGLE_MODEL || 'gemini-3.8-flash'),
    instructions: buildSystemPrompt(profile),
    messages: modelMessages,
    tools: makeAiTools(userId, send, pending),
    stopWhen: isStepCount(8),
    onError: ({ error }) => console.error('Genie model stream error:', error)
  });
  for await (const rawPart of result.stream) {
    const part = rawPart as { type?: string; text?: string; delta?: string; error?: unknown };
    if (part.type === 'text-delta') {
      const text = part.text ?? part.delta ?? '';
      if (text) send('delta', { text });
    } else if (part.type === 'error') {
      const errorText = part.error instanceof Error ? part.error.message : 'The AI model returned an error.';
      send('agent_error', { message: errorText });
    }
  }
  try {
    const usage = await result.usage;
    // AI SDK versions/providers expose either numeric token counts or objects
    // such as { total: number }. Normalize both forms for the eval harness.
    const tokenCount = (value: unknown): number => {
      if (typeof value === 'number' && Number.isFinite(value)) return value;
      if (value && typeof value === 'object' && 'total' in value) {
        const total = (value as { total?: unknown }).total;
        if (typeof total === 'number' && Number.isFinite(total)) return total;
      }
      return 0;
    };
    const normalizedUsage = usage as unknown as {
      inputTokens?: unknown; outputTokens?: unknown; totalTokens?: unknown;
    };
    const inputTokens = tokenCount(normalizedUsage.inputTokens);
    const outputTokens = tokenCount(normalizedUsage.outputTokens);
    const totalTokens = tokenCount(normalizedUsage.totalTokens) || inputTokens + outputTokens;
    send('usage', { inputTokens, outputTokens, totalTokens });
  } catch { /* Some provider adapters do not return usage for every stream. */ }
  send('done', { pendingConfirmation: pending.current, agentMode: 'gemini' });
}
