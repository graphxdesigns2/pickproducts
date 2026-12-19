import type { CollectionConfig } from 'payload'
import { createOrderNumber } from '../lib/orders'

/**
 * Every paid (or attempted) checkout ends up here.
 *
 * The collection is written only by the PayPal routes with
 * `overrideAccess: true`; the storefront never creates orders directly.
 * Customers can read their own orders, admins can read and edit all of them.
 */
export const Orders: CollectionConfig = {
  slug: 'orders',

  admin: {
    useAsTitle: 'orderNumber',
    defaultColumns: ['orderNumber', 'status', 'total', 'email', 'createdAt'],
    group: 'Shop',
    description:
      'Orders captured through checkout. Supplier IDs and wholesale costs stay hidden from customers.',
  },

  access: {
    // Only the payment routes (which bypass access) and admins may create.
    create: ({ req }) => req.user?.collection === 'users',
    read: ({ req }) => {
      if (req.user?.collection === 'users') return true
      if (req.user?.collection === 'customers') {
        return { customer: { equals: req.user.id } }
      }
      return false
    },
    update: ({ req }) => req.user?.collection === 'users',
    delete: ({ req }) => req.user?.collection === 'users',
  },

  hooks: {
    beforeValidate: [
      ({ data, operation }) => {
        // Only on create: an update patch does not carry the order number, and
        // regenerating it would break the reference the customer was given.
        if (operation === 'create' && data && !data.orderNumber) {
          data.orderNumber = createOrderNumber()
        }
        return data
      },
    ],
  },

  fields: [
    {
      name: 'orderNumber',
      type: 'text',
      required: true,
      unique: true,
      index: true,
      admin: {
        readOnly: true,
        description: 'Shown to the customer on the confirmation and in their account.',
      },
    },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'pending',
      index: true,
      options: [
        { label: 'Pending payment', value: 'pending' },
        { label: 'Paid', value: 'paid' },
        { label: 'Refunded', value: 'refunded' },
        { label: 'Cancelled', value: 'cancelled' },
      ],
    },
    {
      name: 'email',
      type: 'text',
      label: 'Customer email',
      admin: {
        description: 'Taken from the PayPal payer when the payment is captured.',
      },
    },
    {
      name: 'customer',
      type: 'relationship',
      relationTo: 'customers',
      admin: {
        description: 'Set when the buyer was logged in at checkout.',
      },
    },

    // --- Money -------------------------------------------------------------
    {
      type: 'row',
      fields: [
        { name: 'subtotal', type: 'number', required: true, admin: { width: '25%' } },
        { name: 'shippingCost', type: 'number', required: true, admin: { width: '25%' } },
        { name: 'tax', type: 'number', required: true, admin: { width: '25%' } },
        { name: 'total', type: 'number', required: true, admin: { width: '25%' } },
      ],
    },
    {
      name: 'currency',
      type: 'text',
      required: true,
      defaultValue: 'USD',
      admin: { position: 'sidebar' },
    },

    // --- Line items --------------------------------------------------------
    {
      name: 'items',
      type: 'array',
      required: true,
      minRows: 1,
      fields: [
        {
          name: 'product',
          type: 'relationship',
          relationTo: 'products',
          // Not required: the relation is ON DELETE set null, and Postgres
          // refuses to null a NOT NULL column, so a required field would make
          // every ordered product undeletable. The line keeps its own name,
          // price and CJ id, so the order stays complete without the product.
          required: false,
        },
        { name: 'name', type: 'text', required: true },
        {
          name: 'size',
          type: 'text',
          admin: { description: 'Variant chosen on the product page, if any.' },
        },
        { name: 'price', type: 'number', required: true },
        { name: 'qty', type: 'number', required: true, min: 1 },
        { name: 'lineTotal', type: 'number', required: true },
        // Snapshotted so an order can still be fulfilled after the product is
        // re-synced or deleted. Hidden from customers, like the product fields.
        {
          name: 'cjPid',
          type: 'text',
          access: { read: ({ req }) => req.user?.collection === 'users' },
        },
        {
          name: 'cjSku',
          type: 'text',
          access: { read: ({ req }) => req.user?.collection === 'users' },
        },
      ],
    },

    // --- Payment -----------------------------------------------------------
    {
      name: 'payment',
      type: 'group',
      label: 'Payment',
      fields: [
        {
          name: 'provider',
          type: 'select',
          defaultValue: 'paypal',
          options: [
            { label: 'PayPal', value: 'paypal' },
            { label: 'Google Pay', value: 'googlepay' },
            { label: 'Apple Pay', value: 'applepay' },
            { label: 'Test order (no charge)', value: 'test' },
          ],
        },
        { name: 'paypalOrderId', type: 'text', index: true },
        { name: 'paypalCaptureId', type: 'text', index: true },
        { name: 'capturedAmount', type: 'number' },
        {
          name: 'amountMismatch',
          type: 'checkbox',
          label: 'Captured amount differed from the order total',
          defaultValue: false,
          admin: {
            description: 'Set automatically when PayPal captured something other than the stored total.',
          },
        },
        { name: 'paidAt', type: 'date' },
        {
          name: 'lastError',
          type: 'textarea',
          label: 'Last payment error',
          admin: { description: 'Filled in when a capture attempt fails; cleared on success.' },
        },
      ],
    },

    // --- Shipping ----------------------------------------------------------
    {
      name: 'shippingAddress',
      type: 'group',
      label: 'Shipping address',
      fields: [
        { name: 'name', type: 'text' },
        { name: 'line1', type: 'text' },
        { name: 'line2', type: 'text' },
        { name: 'city', type: 'text' },
        { name: 'state', type: 'text' },
        { name: 'postalCode', type: 'text' },
        { name: 'countryCode', type: 'text' },
        {
          name: 'phone',
          type: 'text',
          admin: { description: 'Required by CJ for shipping labels; falls back to the customer account phone.' },
        },
      ],
    },

    // --- Fulfilment --------------------------------------------------------
    {
      name: 'fulfillment',
      type: 'group',
      label: 'Fulfilment',
      fields: [
        {
          name: 'status',
          type: 'select',
          defaultValue: 'unfulfilled',
          options: [
            { label: 'Unfulfilled', value: 'unfulfilled' },
            { label: 'Submitted to CJ', value: 'submitted' },
            { label: 'Fulfillment failed', value: 'failed' },
            { label: 'Shipped', value: 'shipped' },
            { label: 'Delivered', value: 'delivered' },
          ],
        },
        {
          name: 'cjOrderId',
          type: 'text',
          label: 'CJ order ID',
          access: { read: ({ req }) => req.user?.collection === 'users' },
        },
        {
          name: 'error',
          type: 'textarea',
          label: 'Last fulfillment error',
          access: { read: ({ req }) => req.user?.collection === 'users' },
          admin: {
            readOnly: true,
            description: 'Why the last automatic/retry CJ submission failed.',
          },
        },
        {
          name: 'lastAttemptAt',
          type: 'date',
          label: 'Last fulfillment attempt',
          access: { read: ({ req }) => req.user?.collection === 'users' },
          admin: { readOnly: true },
        },
        { name: 'trackingNumber', type: 'text' },
        { name: 'trackingUrl', type: 'text' },
        { name: 'shippedAt', type: 'date' },
      ],
    },

    {
      name: 'notes',
      type: 'textarea',
      admin: { description: 'Internal notes (not shown to the customer).' },
    },
  ],
}
