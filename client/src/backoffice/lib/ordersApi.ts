import { boRequest, postJson } from './api'

export const orderStatuses = ['pending', 'processing', 'paid_pending_activation', 'review', 'paid', 'failed', 'canceled', 'expired', 'refunded'] as const
export type OrderStatus = typeof orderStatuses[number]
export type PaymentResolution = 'accept_historical' | 'verify_refund'
type PaymentResult = 'paid' | 'processing' | 'failed' | 'refunded'

export type OrderRow = {
  id: string
  studentEmail: string | null
  product: string
  productScope: string | null
  purchaseScope?: { kind: 'category'; name: string } | { kind: 'everything' } | null
  paymentDate: string | null
  paymentAttemptAt?: string | null
  amountMinor: number
  currency: string
  status: PaymentResult | null
  paymentStatus?: PaymentResult | null
  orderStatus?: OrderStatus
  orderType?: 'purchase' | 'upgrade' | 'renewal'
  syncStatus?: 'unverified' | 'synced' | 'syncing' | 'retry' | 'review'
  createdAt?: string
  checkoutExpiresAt?: string
  actualAmountMinor?: number
  actualCurrency?: string
  paidAt?: string | null
  canRetryPayment?: boolean
  requiresReview?: boolean
  validFrom: string | null
  validTo: string | null
}

export type OrderDetail = OrderRow & {
  canConfirmRefund?: boolean
  studentId?: string
  checkoutCreatedAt?: string
  closedAt?: string
  closureReason?: string
  replacementOrderId?: string
  relatedOrderIds?: string[]
  upgradeCancellationPending?: boolean
  renewalRisk?: boolean
  renewalAt?: string
  renewalCurrency?: string
  renewalAmountMinor?: number
  issueReason?: string
  canAcceptHistoricalPayment?: boolean
  canVerifyMismatchedRefund?: boolean
  reviewRevision?: string
  historicalPaymentAcceptedAt?: string
  stripeCheckoutSessionId?: string
  stripeSubscriptionId?: string
  lastStripeStatus?: string
  subscription?: { id: string; state: string; validFrom: string; validTo: string }
  entitlements?: { id: string; state: string; validTo: string; sourceOrderId?: string }[]
  checkedAt?: string
  lastSuccessfulSyncAt?: string
  retryCount?: number
  nextRetryAt?: string
  errorCode?: string
  activities?: { action: string; result: string; operatorId?: string; createdAt: string; previousStatus?: string; newStatus?: string; errorCode?: string }[]
  termMonths?: number
  checkoutStatus?: string
  stripePaymentStatus?: string
  invoiceStatus?: string
  consistency?: 'passed' | 'review' | 'unverified'
  refundFollowUp?: 'check' | 'retry'
  stripeInvoiceId: string | null
  stripePaymentIntentId: string | null
  receiptAvailable: boolean
  paymentAttempt?: {
    reason: 'insufficient_funds' | 'card_declined' | 'payment_failed' | null
    canRetry: boolean | null
    processingStage: 'provider' | 'synchronising' | null
  }
}

export type IssuePage = {
  items: {
    id: string
    orderId?: string
    reference: string
    amountMinor?: number
    currency?: string
    createdAt: string
    reason: string
    state: 'retry' | 'review' | 'syncing'
    nextRetryAt?: string
  }[]
  total: number
  page: number
  pageSize: number
}

export type OrdersPage = {
  items: OrderRow[]
  categories: { id: string; name: string }[] | null
  total: number
  page: number
  pageSize: number
}

export type RefundPreview = {
  amountMinor: number
  refundedMinor: number
  result: 'none' | 'partial' | 'pending' | 'failed' | 'full'
  impact?: 'cancel' | 'revoke' | 'historical' | 'record' | 'repair'
  revision?: string
}

const path = (id: string) => '/api/orders/' + encodeURIComponent(id)

export const ordersApi = {
  list: (query: string, signal: AbortSignal) => boRequest<OrdersPage>('/api/orders?' + query, { signal, cache: 'no-store' }),
  detail: (id: string, signal: AbortSignal) => boRequest<OrderDetail>(path(id) + '?version=2', { signal, cache: 'no-store' }),
  issues: (page: number, pageSize: number, signal: AbortSignal) => boRequest<IssuePage>(
    `/api/orders/reconciliation/issues?page=${page}&pageSize=${pageSize}`, { signal, cache: 'no-store' }),
  sync: (id: string) => postJson<{ state: 'queued' | 'running' }>(path(id) + '/sync', {}),
  resolvePayment: (id: string, action: PaymentResolution, revision: string) =>
    postJson<{ order: OrderDetail }>(path(id) + '/resolve-payment', { action, revision }),
  receipt: (id: string) => path(id) + '/receipt',
  previewRefund: (id: string) => postJson<RefundPreview>(path(id) + '/refund-preview', {}),
  confirmRefund: (id: string, revision: string) => postJson<{ order: OrderDetail; duplicate: boolean; impact?: RefundPreview['impact'] }>(path(id) + '/confirm-refund', { revision }),
}
