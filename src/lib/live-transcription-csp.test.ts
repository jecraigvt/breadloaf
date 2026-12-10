import assert from "node:assert/strict";
import test from "node:test";
import nextConfig from "../../next.config.mjs";
import { LIVE_ENDPOINT } from "../components/voice/live-transcription";

test("the site policy permits the exact live transcription WebSocket endpoint", async () => {
  const routes = await nextConfig.headers!();
  const policy = routes.find(({ source }) => source === "/:path*")
    ?.headers.find(({ key }) => key === "Content-Security-Policy")?.value;
  const connectSources = policy?.split("; ").find((directive) => directive.startsWith("connect-src "))
    ?.split(" ").slice(1) ?? [];
  assert.ok(connectSources.includes(LIVE_ENDPOINT));
  assert.ok(!connectSources.includes(new URL(LIVE_ENDPOINT).origin));
});
