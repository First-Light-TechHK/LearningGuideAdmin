import { boRequest, postJson } from './api'

export const orderStatuses = ['paid', 'processing', 'failed', 'refunded'] as const
export type OrderStatus = typeof orderStatuses[number]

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
  status: OrderStatus
  validFrom: string | null
  validTo: string | null
}

export type OrderDetail = OrderRow & {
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
  detail: (id: string, signal: AbortSignal) => boRequest<OrderDetail>(path(id), { signal, cache: 'no-store' }),
  receipt: (id: string) => path(id) + '/receipt',
  previewRefund: (id: string) => postJson<RefundPreview>(path(id) + '/refund-preview', {}),
  confirmRefund: (id: string, revision: string) => postJson<{ order: OrderDetail; duplicate: boolean; impact?: RefundPreview['impact'] }>(path(id) + '/confirm-refund', { revision }),
}
