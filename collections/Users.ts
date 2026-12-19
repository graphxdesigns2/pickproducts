import type { CollectionConfig } from 'payload'

export const Users: CollectionConfig = {
  slug: 'users',
  admin: {
    useAsTitle: 'email',
  },
  // Admin accounts are managed by admins only. Without this, Payload's
  // default ("any authenticated user") lets a storefront customer create a
  // brand-new admin account through the REST API and take over /admin.
  // The first-admin bootstrap endpoint bypasses access internally, so
  // creating the very first user on an empty install still works.
  access: {
    create: ({ req }) => req.user?.collection === 'users',
    read: ({ req }) => req.user?.collection === 'users',
    update: ({ req }) => req.user?.collection === 'users',
    delete: ({ req }) => req.user?.collection === 'users',
    readVersions: ({ req }) => req.user?.collection === 'users',
    unlock: ({ req }) => req.user?.collection === 'users',
  },
  auth: true,
  fields: [
    // Email added by default
    // Add more fields as needed
  ],
}
