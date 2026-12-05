import { registerBrowserErrorReporting } from "@/server/observability/browser";

registerBrowserErrorReporting({ environment: process.env.NODE_ENV, target: window });
