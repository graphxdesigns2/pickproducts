import type { CollectionConfig } from 'payload'
import path from 'path'

export const Media: CollectionConfig = {
  slug: 'media',
  access: {
    read: () => true,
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
      name: 'alt',
      type: 'text',
      required: true,
    },
  ],
  upload: {
    staticDir: path.resolve('/tmp'),
  },
}