import { describe, expect, it, vi } from "vitest";
import { parseAgyUsageOutput } from "../src/antigravity";
import {
  parseClaudeCedarEmber,
  parseCodexResetCredits,
  redeemClaudeReset,
  redeemCodexReset,
} from "../src/resets";

const NOW = Date.parse("2026-12-08T16:00:00Z");

describe("parseClaudeCedarEmber", () => {
  it("parses active Full and Fable grants, skips exhausted grants, and orders soonest expiry first", () => {
    const payload = {
      eligible: true,
      ineligible_reason: null,
      at_limit: true,
      grants: [
        {
          id: "launch-2610-fable-6mo",
          label: "New model launch: one more Fable reset at 6 months' tenure",
          resets_total: 1,
          resets_left: 1,
          ends_at: "2027-03-09T07:59:00+00:00",
          clears: ["five_hour", "seven_day_overage_included"],
          paused: false,
          usable_now: true,
          use_requires_limit: false,
          type: "full",
          gives_back_weekly: true,
          unavailable_reason: null,
        },
        {
          id: "launch-2610-fable",
          label: "Already used grant",
          resets_total: 1,
          resets_left: 0,
          ends_at: "2027-03-09T07:59:00+00:00",
          clears: ["five_hour", "seven_day_overage_included"],
          paused: false,
          usable_now: false,
          use_requires_limit: false,
          type: "full",
          gives_back_weekly: true,
          unavailable_reason: "unavailable",
        },
        {
          id: "full-reset-2611",
          label: "One full limit reset (November 2026)",
          resets_total: 1,
          resets_left: 1,
          ends_at: "2026-12-10T22:00:00+00:00",
          clears: ["five_hour", "seven_day", "seven_day_overage_included"],
          paused: false,
          usable_now: true,
          use_requires_limit: false,
          type: "full",
          gives_back_weekly: false,
          unavailable_reason: null,
        },
      ],
      cooldown_until: null,
    };

    const credits = parseClaudeCedarEmber(payload, "org-123", NOW);
    expect(credits).toHaveLength(2);
    expect(credits[0]).toMatchObject({
      id: "claude:full-reset-2611",
      label: "Full reset",
      remainingCount: 1,
      clears: ["5h", "7d", "Fable"],
      usableNow: true,
      canRedeem: true,
      redeemKind: "claude",
      redeemTargetId: "full-reset-2611",
    });
    expect(credits[1]).toMatchObject({
      id: "claude:launch-2610-fable-6mo",
      label: "Fable reset",
      clears: ["5h", "Fable"],
      note: "Frees up only what Fable used this week.",
      usableNow: true,
      canRedeem: true,
      redeemTargetId: "launch-2610-fable-6mo",
    });
  });

  it("marks grants unusable during cooldown and read-only without organizationUuid", () => {
    const payload = {
      eligible: true,
      at_limit: false,
      cooldown_until: "2026-12-08T18:00:00Z",
      grants: [
        {
          id: "session-1",
          label: "Session reset",
          resets_left: 2,
          ends_at: "2026-12-20T00:00:00Z",
          clears: ["five_hour"],
          paused: false,
          usable_now: true,
          use_requires_limit: false,
          type: "session",
          gives_back_weekly: false,
        },
      ],
    };

    const withOrg = parseClaudeCedarEmber(payload, "org-123", NOW);
    expect(withOrg[0]?.usableNow).toBe(false);
    expect(withOrg[0]?.unavailableReason).toBe("In cooldown");

    const withoutOrg = parseClaudeCedarEmber(payload, null, NOW);
    expect(withoutOrg[0]?.canRedeem).toBe(false);
    expect(withoutOrg[0]?.redeemKind).toBeNull();
  });
});

describe("parseCodexResetCredits", () => {
  it("groups identical credits, targets earliest expiry, and respects applicable_available_count", () => {
    const creditsPayload = {
      available_count: 2,
      credits: [
        {
          id: "credit-later",
          reset_type: "codex_rate_limits",
          is_supported_by_plan: true,
          status: "available",
          expires_at: "2026-12-26T06:42:58Z",
          title: "Full reset (Monthly)",
          description: "One free reset.",
        },
        {
          id: "credit-sooner",
          reset_type: "codex_rate_limits",
          is_supported_by_plan: true,
          status: "available",
          expires_at: "2026-12-12T21:03:15Z",
          title: "Full reset (Monthly)",
          description: "One free reset.",
        },
        {
          id: "credit-used",
          reset_type: "codex_rate_limits",
          is_supported_by_plan: true,
          status: "consumed",
          expires_at: "2026-12-20T00:00:00Z",
          title: "Full reset (Monthly)",
        },
      ],
    };

    const notAtLimit = parseCodexResetCredits(
      creditsPayload,
      { rate_limit_reset_credits: { available_count: 2, applicable_available_count: 0 } },
      NOW,
    );
    expect(notAtLimit).toHaveLength(1);
    expect(notAtLimit[0]).toMatchObject({
      id: "codex:credit-sooner",
      label: "Full reset",
      remainingCount: 2,
      expiresAt: "2026-12-12T21:03:15.000Z",
      usableNow: false,
      canRedeem: true,
      unavailableReason: "Available when rate-limited",
      redeemKind: "codex",
      redeemTargetId: "credit-sooner",
    });

    const atLimit = parseCodexResetCredits(
      creditsPayload,
      { rate_limit_reset_credits: { available_count: 2, applicable_available_count: 1 } },
      NOW,
    );
    expect(atLimit[0]?.usableNow).toBe(true);
    expect(atLimit[0]?.unavailableReason).toBeNull();
  });
});

describe("Antigravity banked resets parsing", () => {
  it("extracts banked_resets from agy usage JSON as read-only credits", () => {
    const raw = JSON.stringify({
      status: "SUCCESS",
      command: {
        name: "usage",
        data: {
          groups: [
            {
              name: "Gemini Models",
              buckets: [
                {
                  id: "gemini-5h",
                  name: "Five Hour Limit Remaining",
                  window: "5h",
                  remaining_fraction: 0.4,
                  reset_time: "2026-12-08T20:00:00Z",
                },
              ],
            },
          ],
          banked_resets: [
            {
              reset_id: "agy-r1",
              display_label: "Gemini 5h reset",
              expire_time: "2026-12-20T00:00:00Z",
              claimable: true,
              remaining_count: 2,
              bucket_ids: ["gemini-5h"],
            },
          ],
        },
      },
    });

    const { windows, resets } = parseAgyUsageOutput(raw);
    expect(windows).toHaveLength(1);
    expect(resets).toHaveLength(1);
    expect(resets[0]).toMatchObject({
      id: "agy:agy-r1",
      providerId: "acp-antigravity",
      label: "Gemini 5h reset",
      remainingCount: 2,
      usableNow: true,
      canRedeem: false,
      unavailableReason: "Redeem via agy /usage",
    });
  });
});

describe("mocked reset redemption", () => {
  it("redeems a Claude cedar_ember grant with expected URL, headers, and payload", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          result: "reset",
          reason: null,
          resets_left: 0,
          cleared: ["five_hour", "seven_day_overage_included"],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const res = await redeemClaudeReset(
      "full-reset-2611",
      {
        accessToken: "test-token",
        organizationUuid: "org-abc",
        email: "user@example.com",
      },
      fetchMock as unknown as typeof fetch,
    );

    expect(res).toMatchObject({
      ok: true,
      result: "reset",
      cleared: ["5h", "Fable"],
      remainingCount: 0,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.anthropic.com/api/organizations/org-abc/reset_rate_limits");
    expect(init.method).toBe("POST");
    const parsedBody = JSON.parse(String(init.body));
    expect(parsedBody.program).toBe("cedar_ember");
    expect(parsedBody.grant_id).toBe("full-reset-2611");
    expect(typeof parsedBody.request_id).toBe("string");
  });

  it("rejects malformed Claude grant IDs before issuing a network call", async () => {
    const fetchMock = vi.fn();
    const res = await redeemClaudeReset(
      "bad/id with spaces",
      { accessToken: "t", organizationUuid: "org-1", email: null },
      fetchMock as unknown as typeof fetch,
    );
    expect(res.ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("redeems a Codex credit with expected URL, headers, and payload", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({ windows_reset: ["primary"] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const res = await redeemCodexReset(
      "RateLimitResetCredit_123",
      {
        accessToken: "codex-token",
        accountId: "acct-9",
        email: "user@example.com",
      },
      fetchMock as unknown as typeof fetch,
    );

    expect(res).toMatchObject({
      ok: true,
      result: "reset",
      cleared: ["primary"],
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(
      "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits/consume",
    );
    const headers = init.headers as Record<string, string>;
    expect(headers["ChatGPT-Account-Id"]).toBe("acct-9");
    const parsedBody = JSON.parse(String(init.body));
    expect(parsedBody.credit_id).toBe("RateLimitResetCredit_123");
    expect(typeof parsedBody.redeem_request_id).toBe("string");
  });
});
