import 'server-only'

import { type Implementation, McpServer } from '@modelcontextprotocol/server'

import { instrumentMcpServer } from './analytics'
import { type McpCallerContext, type McpTool, runTool, toolAnnotations } from './context'
import { addExtra } from './tools/add-extra'
import { addHouseholdNote } from './tools/add-household-note'
import { addShoppingItem } from './tools/add-shopping-item'
import { addToPantry } from './tools/add-to-pantry'
import { adjustMeal } from './tools/adjust-meal'
import { applyPlan } from './tools/apply-plan'
import { changeMealIngredients } from './tools/change-meal-ingredients'
import { checkPlan } from './tools/check-plan'
import { checkShoppingItem } from './tools/check-shopping-item'
import { clearMeal } from './tools/clear-meal'
import { createMeal } from './tools/create-meal'
import { deleteMeal } from './tools/delete-meal'
import { fillPlan } from './tools/fill-plan'
import { getHousehold } from './tools/get-household'
import { getMeal } from './tools/get-meal'
import { getMealPlan } from './tools/get-meal-plan'
import { getPantry } from './tools/get-pantry'
import { getShoppingList } from './tools/get-shopping-list'
import { listMeals } from './tools/list-meals'
import { markPurchased } from './tools/mark-purchased'
import { planFridgeMeal } from './tools/plan-fridge-meal'
import { planMeal } from './tools/plan-meal'
import { rateMeal } from './tools/rate-meal'
import { removeExtra } from './tools/remove-extra'
import { removeFromPantry } from './tools/remove-from-pantry'
import { removeHouseholdNote } from './tools/remove-household-note'
import { removeShoppingItem } from './tools/remove-shopping-item'
import { restoreMeal } from './tools/restore-meal'
import { setExtraAmount } from './tools/set-extra-amount'
import { setFavourite } from './tools/set-favourite'
import { setMealServings } from './tools/set-meal-servings'
import { setMealStatus } from './tools/set-meal-status'
import { setPantryStatus } from './tools/set-pantry-status'
import { setStaple } from './tools/set-staple'
import { swapMeal } from './tools/swap-meal'
import { updateMeal } from './tools/update-meal'

/**
 * Every tool the server lists, for every token. The write tools (HON-1154,
 * HON-1173, HON-1174, HON-1246, HON-1305, HON-1306, HON-1311, HON-1314, HON-1281, HON-1329,
 * HON-1330, HON-1331, HON-1332, HON-1333, HON-1334, HON-1337, HON-1385, HON-1459, HON-1497,
 * HON-1649, HON-1651, HON-1652) need
 * `mcp:write`; `runTool` answers a read-only token with the reconnect message,
 * so the model can tell the user what to do.
 */
export const MCP_TOOLS: readonly McpTool[] = [
  getMealPlan,
  getShoppingList,
  getPantry,
  listMeals,
  getMeal,
  getHousehold,
  checkPlan,
  markPurchased,
  addShoppingItem,
  checkShoppingItem,
  setPantryStatus,
  setStaple,
  addToPantry,
  removeFromPantry,
  swapMeal,
  rateMeal,
  adjustMeal,
  changeMealIngredients,
  createMeal,
  updateMeal,
  planMeal,
  planFridgeMeal,
  fillPlan,
  applyPlan,
  addExtra,
  removeExtra,
  clearMeal,
  setMealStatus,
  setMealServings,
  removeShoppingItem,
  setFavourite,
  setExtraAmount,
  deleteMeal,
  restoreMeal,
  addHouseholdNote,
  removeHouseholdNote,
] as McpTool[]

export const MCP_SERVER_DESCRIPTION = "Wobblepot is the household's meal planner."

/**
 * What the server says about itself in `initialize`. Claude shows `icons` in
 * its connector list; without them it falls back to a favicon cache that still
 * held the pre-rebrand icon (HON-1171). The URLs are absolute and built from
 * the deployment's origin, because one build serves staging and production.
 * `name` and `version` stay fixed: `@posthog/mcp` reports them on every event.
 */
export function mcpServerInfo(origin: string): Implementation {
  return {
    name: 'wobblepot',
    title: 'Wobblepot',
    version: '1.0.0',
    description: MCP_SERVER_DESCRIPTION,
    websiteUrl: origin,
    icons: [
      { src: `${origin}/icons/icon-192x192.png`, mimeType: 'image/png', sizes: ['192x192'] },
      { src: `${origin}/icons/icon-512x512.png`, mimeType: 'image/png', sizes: ['512x512'] },
    ],
  }
}

/**
 * One `McpServer` for one request, bound to the caller the route resolved from
 * the access token. A fresh instance per request is the stateless serving
 * model, so no caller's household outlives its request.
 */
export function buildMcpServer(ctx: McpCallerContext, origin: string): McpServer {
  const server = new McpServer(mcpServerInfo(origin), {
    // The tool list is fixed and a stateless server sends no notifications.
    // The SDK's default `listChanged: true` makes a 2026-era client open a
    // `subscriptions/listen` stream that the SDK keeps open with keepalives,
    // so each one ran until Vercel's `maxDuration` killed it (HON-1659).
    // With `false`, the server honours no subscription and ends the stream.
    capabilities: { tools: { listChanged: false } },
    instructions: `${MCP_SERVER_DESCRIPTION} These tools read its meal plan, shopping list, pantry and meals, and its rules and servings (get_household), check a draft week (check_plan), update its shopping list, pantry, meal plan and household notes, and add, change and delete recipes. The update tools work only when the user allowed this assistant to make changes.`,
  })

  for (const tool of MCP_TOOLS) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        outputSchema: tool.outputSchema,
        annotations: toolAnnotations(tool),
      },
      (input) => runTool(tool, ctx, input),
    )
  }

  instrumentMcpServer(server, ctx)
  return server
}
