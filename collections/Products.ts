import type { CollectionConfig } from 'payload'

export const Products: CollectionConfig = {
  slug: 'products',

  admin: {
    useAsTitle: 'name',
    defaultColumns: ['name', 'cat', 'price', 'cjPid'],
  },

  access: {
    read: () => true, // Publicly readable for your storefront
    // Payload's default for unspecified operations is "any authenticated
    // user", which includes storefront customers. Writes are admin-only.
    create: ({ req }) => req.user?.collection === 'users',
    update: ({ req }) => req.user?.collection === 'users',
    delete: ({ req }) => req.user?.collection === 'users',
    readVersions: ({ req }) => req.user?.collection === 'users',
    unlock: ({ req }) => req.user?.collection === 'users',
  },

  fields: [
    {
      name: 'name',
      type: 'text',
      required: true,
    },
    {
      name: 'cat',
      type: 'relationship',
      relationTo: 'categories',
      required: false,
      label: 'Category',
    },
    {
      name: 'image',
      type: 'upload',
      relationTo: 'media',
    },
    {
      name: 'price',
      type: 'number',
      required: true,
    },
    {
      name: 'was',
      type: 'number',
      label: 'Original price (if on sale)',
    },
    {
      name: 'trending',
      type: 'checkbox',
      label: 'Show on homepage (Trending)',
      defaultValue: false,
    },
    {
      name: 'carousel',
      type: 'checkbox',
      label: 'Show on rotating product wheel',
      defaultValue: false,
    },
    {
      name: 'sizes',
      type: 'array',
      fields: [
        {
          name: 'size',
          type: 'text',
        },
      ],
    },
    {
      name: 'desc',
      type: 'textarea',
      label: 'Description',
    },

    // --- CJ Dropshipping Integration Fields ---
    {
      name: 'cjPid',
      type: 'text',
      index: true,
      label: 'CJ Product ID (PID)',
      admin: {
        description: 'Unique product ID from CJ Dropshipping',
      },
      // Supplier identifiers stay in the admin; the public storefront API
      // must not expose them. Only admin (users) sessions count: a logged-in
      // customer must not see them either.
      access: {
        read: ({ req }) => req.user?.collection === 'users',
      },
    },
    {
      name: 'cjSku',
      type: 'text',
      label: 'CJ SKU',
      access: {
        read: ({ req }) => req.user?.collection === 'users',
      },
    },
    {
      name: 'cjCostPrice',
      type: 'number',
      label: 'CJ Wholesale Cost',
      admin: {
        description: 'Original supplier price from CJ Dropshipping',
      },
      // Never reveal what the store pays for a product.
      access: {
        read: ({ req }) => req.user?.collection === 'users',
      },
    },
    {
      name: 'cjImage',
      type: 'text',
      label: 'CJ Image URL',
      admin: {
        description: 'Direct image CDN URL from CJ Dropshipping',
      },
    },
  ],
}
// Trigger commit