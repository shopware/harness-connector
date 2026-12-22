export type IndicatorId =
  | 'toShip' | 'returnsToRefund'
  | 'toCapture' | 'awaitingPayment' | 'staleUnpaid' | 'failedPayments' | 'chargebacks'
  | 'oversold' | 'outOfStock' | 'lowStock'
  | 'reviews' | 'businessRequests'
export type Count = { value: number } | { error: string }
/** An indicator that does not apply to this shop is absent. */
export type Snapshot = { at: number; counts: Partial<Record<IndicatorId, Count>> }
export type HealthCheckId =
  | 'stuckOrders' | 'paymentFailuresRising' | 'bestsellersLowStock'
  | 'bestsellersUnavailable' | 'salesDrop' | 'unbuyableProducts'
export type Severity = 'critical' | 'warning'
export type HealthResult =
  | { status: 'ok'; at: number }
  | { status: 'found'; at: number; count: number; text: string }
  | { status: 'error'; at: number; error: string }
export type DashboardState = {
  /** Last result per enabled health check, mirrored from the store for drawing. */
  health: Partial<Record<HealthCheckId, HealthResult>>
  snapshot: Snapshot | null
  lastError: string | null
  refreshedAt: number | null
}
/** One MCP tool call on the shop's server: (tool, args) → the MCP result. */
export type McpCall = (
  tool: string,
  args: Record<string, unknown>,
) => Promise<{ isError: boolean; structuredContent?: unknown; content: readonly unknown[] }>

declare module 'claude-code' {
  interface PluginState {
    shopware: { dashboard: Shaped<DashboardState> }
  }
}
