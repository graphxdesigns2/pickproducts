import type { GlobalConfig } from "payload";

/**
 * Cursor for the CJ product sync. The daily cron works through CJ's catalogue
 * one page at a time; this records where the next pass should continue.
 * Not readable by customers.
 */
export const CjSyncState: GlobalConfig = {
  slug: "cj-sync-state",
  label: "CJ Sync",
  admin: {
    group: "System",
    description:
      "Where the next CJ product sync starts. Resets to page 1 after a full pass.",
  },
  access: {
    read: ({ req: { user } }) => Boolean(user),
    update: ({ req: { user } }) => Boolean(user),
  },
  fields: [
    {
      name: "nextPage",
      type: "number",
      defaultValue: 1,
      admin: {
        description: "CJ product page the next sync starts from.",
      },
    },
    {
      name: "lastRunAt",
      type: "date",
      admin: {
        readOnly: true,
      },
    },
    {
      name: "lastResult",
      type: "json",
      admin: {
        readOnly: true,
      },
    },
  ],
};
