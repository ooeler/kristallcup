import { defineConfig } from "@neon/config/v1";

// Werte kommen aus .env.local (neon deploy --env .env.local). Fehlt einer, bricht der Deploy ab.
const need = (k: string): string => {
  const v = process.env[k];
  if (!v) throw new Error(k + " fehlt in .env.local");
  return v;
};

export default defineConfig({
  auth: true,
  functions: {
    api: {
      name: "Kristallcup API",
      source: "api/index.ts",
      env: {
        SETUP_CODE: need("SETUP_CODE"),
        APP_ORIGIN: need("APP_ORIGIN"),
      },
    },
  },
  triggers: {
    loeschfrist: {
      type: "schedule",
      function: "api",
      cron: "15 3 * * *", // täglich 03:15 UTC
      functionPath: "/cron",
    },
  },
});
