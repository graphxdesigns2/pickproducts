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
import { CjSyncState } from "./globals/CjSyncState";

const filename = fileURLToPath(import.meta.url);
const dirname = path.dirname(filename);

export default buildConfig({
  admin: {
    user: Users.slug,
    importMap: {
      baseDir: path.resolve(dirname),
      autoGenerate: true,
    },
  },
  collections: [Users, Media, Products, Customers, Categories],
  globals: [CjSyncState],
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