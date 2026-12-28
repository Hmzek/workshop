import { describe, expect, it } from "vitest";
import {
  canRefreshDiscovery,
  DISCOVERY_PERIODIC_REFRESH_MS,
  discoveryFreshUntil,
  discoveryNextPeriodicRefreshAt,
  needsFreshDiscovery,
} from "../web/src/features/catalogue/discoveryReturnRefresh";

describe("Discovery refresh on return", () => {
  it("honors the response deadline and coalesces focus/visibility while a read is pending", () => {
    const read = { pending: false, freshUntil: discoveryFreshUntil(0, 61_000) };
    expect(canRefreshDiscovery(read.pending, read.freshUntil, 60_999, "visible")).toBe(false);
    expect(canRefreshDiscovery(read.pending, read.freshUntil, 61_000, "hidden")).toBe(false);
    expect(canRefreshDiscovery(read.pending, read.freshUntil, 61_000, "visible")).toBe(true);
    read.pending = true;
    expect(canRefreshDiscovery(read.pending, read.freshUntil, 61_000, "visible")).toBe(false);
  });

  it("keeps discovery confirmation required when publication and return reads coincide or overlap", () => {
    expect(needsFreshDiscovery(true, true, null)).toBe(true);
    expect(needsFreshDiscovery(false, true, { pending: true, returnReadRequested: true })).toBe(true);
    expect(needsFreshDiscovery(false, true, { pending: false, returnReadRequested: true })).toBe(false);
    expect(needsFreshDiscovery(false, true, { pending: true, returnReadRequested: false })).toBe(false);
  });

  it("bounds retries after no-store and failed reads", () => {
    expect(discoveryFreshUntil(5_000)).toBe(65_000);
  });

  it("schedules hourly periodic refreshes while visible and respects longer cache lifetimes", () => {
    const settledAt = 10_000;
    const freshUntil = discoveryFreshUntil(settledAt, settledAt + 181_000);
    const nextPeriodicRefreshAt = discoveryNextPeriodicRefreshAt(settledAt, freshUntil);
    expect(nextPeriodicRefreshAt).toBe(settledAt + DISCOVERY_PERIODIC_REFRESH_MS);

    const read = { pending: false, nextPeriodicRefreshAt };
    expect(canRefreshDiscovery(read.pending, read.nextPeriodicRefreshAt, nextPeriodicRefreshAt - 1, "visible")).toBe(
      false,
    );
    expect(canRefreshDiscovery(read.pending, read.nextPeriodicRefreshAt, nextPeriodicRefreshAt, "hidden")).toBe(false);
    expect(canRefreshDiscovery(read.pending, read.nextPeriodicRefreshAt, nextPeriodicRefreshAt, "visible")).toBe(true);
    read.pending = true;
    expect(canRefreshDiscovery(read.pending, read.nextPeriodicRefreshAt, nextPeriodicRefreshAt, "visible")).toBe(false);

    const longerCache = settledAt + DISCOVERY_PERIODIC_REFRESH_MS + 30_000;
    expect(discoveryNextPeriodicRefreshAt(settledAt, longerCache)).toBe(longerCache);
  });
});
