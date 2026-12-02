import { postgresAdapter } from "@payloadcms/db-postgres";
import { lexicalEditor } from "@payloadcms/richtext-lexical";
import path from "path";
import { buildConfig } from "payload";
import { fileURLToPath } from "url";
import sharp from "sharp";
import { Categories } from "./collections/Categories";
import { vercelBlobStorage } from '@payloadcms/storage-vercel-blob';

import { Users } from "./collections/Users";
import { Media } from "./collections/Media";
import { Products } from "./collections/Products";
import { Customers } from "./collections/Customers";
import { Orders } from "./collections/Orders";

const filename = fileURLToPath(import.meta.url);
const dirname = path.dirname(filename);

// Document locking (Payload's "someone else is editing this" feature) needs the
// payload_locked_documents tables, which the production database does not have.
// Admin pages cannot create them (schema push is skipped when NODE_ENV is
// production), and every update/delete touches those tables, so any write --
// customer updates from Google sign-in, paid orders, admin edits -- fails with
// `relation "payload_locked_documents" does not exist`.
// This store has a single editor and no need for the lock warning, so locking is
// turned off for every collection until the production schema is migrated.
const collections = [Users, Media, Products, Customers, Categories, Orders].map(
  (collection) => ({ ...collection, lockDocuments: false as const })
);

export default buildConfig({
  admin: {
    user: Users.slug,
    importMap: {
      baseDir: path.resolve(dirname),
      autoGenerate: true,
    },
  },
  collections,
  editor: lexicalEditor(),
  secret: process.env.PAYLOAD_SECRET || "",
  typescript: {
    outputFile: path.resolve(dirname, "payload-types.ts"),
  },
  db: postgresAdapter({
    pool: {
      connectionString: process.env.DATABASE_URL || "",
    },
    push: true, // Automatically updates PostgreSQL schema with new fields (cjPid, cjSku, etc.)
  }),
  sharp,
  plugins: [
    vercelBlobStorage({
      enabled: true,
      collections: {
        media: true,
      },
      token: process.env.BLOB_PUBLIC_READ_WRITE_TOKEN,
    }),
  ],
});