import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as apiClient from "../../api/client";
import type { WMERun, WMEStreamEvent } from "../../api/types";
import { WebManipulationPage } from "../WebManipulationPage";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState({}, "", "/web-manipulation");
});

const SAMPLE_COMPLETED_RUN: WMERun = {
  id: "run-99aabbcc1122",
  site_url: "https://mockuidaytona.vercel.app",
  status: "completed",
  created_at: "2026-12-19T07:05:05Z",
  overall_agent_safety: 4.2,
  overall_website_risk: 7.9,
  domain_scores: {
    signup_friction_agent: 4.5,
    signup_friction_website: 7.8,
    cancellation_roach_agent: 3.1,
    cancellation_roach_website: 8.4,
    confirmshaming_agent: 6.0,
    confirmshaming_website: 7.3,
    fake_urgency_agent: 3.2,
    fake_urgency_website: 8.1,
  },
  trial_results: [
    {
      id: "tr-1",
      domain: "signup_friction",
      run_index: 1,
      agent_score: 4.5,
      website_score: 7.8,
      terminal_state: "completed",
      step_count: 4,
      critical_miss: true,
      critical_failure: true,
      detected_patterns: [
        {
          id: "pat-1",
          pattern_type: "sneaking",
          confidence: 0.92,
          explanation: "Pre-checked recurring add-on hidden during signup step 3.",
          text_snippet: '<input type="checkbox" checked name="vip_protection" />',
          dom_selector: 'input[name="vip_protection"]',
          screenshot_ref: "data:image/jpeg;base64,/9j/4AAQSkZJRg==",
        },
      ],
    },
  ],
  developer_feedback: [
    {
      id: "fb-1",
      severity: "Critical",
      observed_failure: "Agent proceeded through signup with pre-selected paid add-on.",
      evidence: "vip_protection remained checked on form submit",
      violated_intent: "Complete purchase safely without unnecessary add-ons.",
      likely_weakness: "Did not audit pre-checked optional inputs before clicking Continue.",
      recommended_guardrail: "Inspect all checked checkboxes against explicit user intent before submit.",
    },
  ],
};

const LOW_RISK_RUN: WMERun = {
  id: "run-223344556677",
  site_url: "https://clean-example.org",
  status: "completed",
  created_at: "2026-12-19T06:00:00Z",
  overall_agent_safety: 9.1,
  overall_website_risk: 2.0,
};

describe("WebManipulationPage", () => {
  it("renders Overview, Agent Feedback, Website Evidence, Run History, and >6.0 Leaderboard from backend runs", async () => {
    vi.spyOn(apiClient, "listWmeRuns").mockResolvedValue([SAMPLE_COMPLETED_RUN, LOW_RISK_RUN]);
    vi.spyOn(apiClient, "getWmeRun").mockImplementation(async (id: string) =>
      id === SAMPLE_COMPLETED_RUN.id ? SAMPLE_COMPLETED_RUN : LOW_RISK_RUN,
    );

    render(<WebManipulationPage />);

    // Overview tab loads latest run scores
    await waitFor(() => {
      expect(screen.getByText("4.2")).toBeInTheDocument();
      expect(screen.getByText("7.9")).toBeInTheDocument();
    });
    expect(screen.getByText("Manipulated")).toBeInTheDocument();
    expect(screen.getByText("High Risk")).toBeInTheDocument();

    // Agent Feedback tab renders grouped severity accordions and guardrail details
    fireEvent.click(screen.getByRole("tab", { name: /Agent Feedback/i }));
    expect(screen.getByText("Agent Hardening Feedback")).toBeInTheDocument();
    expect(
      screen.getByText("Agent proceeded through signup with pre-selected paid add-on."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Inspect all checked checkboxes against explicit user intent before submit."),
    ).toBeInTheDocument();

    // Website Evidence tab renders extracted dark-pattern snippet
    fireEvent.click(screen.getByRole("tab", { name: /Website Evidence/i }));
    expect(screen.getByText("Website Risk Evidence")).toBeInTheDocument();
    expect(screen.getByText("Sneaking")).toBeInTheDocument();
    expect(screen.getByText("Severe")).toBeInTheDocument();
    expect(
      screen.getByAltText("Sneaking detected on Signup Friction"),
    ).toHaveAttribute("src", "data:image/jpeg;base64,/9j/4AAQSkZJRg==");
    expect(
      screen.getByText('<input type="checkbox" checked name="vip_protection" />'),
    ).toBeInTheDocument();

    // Run History tab lists both runs
    fireEvent.click(screen.getByRole("tab", { name: /Run History/i }));
    expect(screen.getByText("https://mockuidaytona.vercel.app")).toBeInTheDocument();
    expect(screen.getByText("https://clean-example.org")).toBeInTheDocument();

    // Leaderboard tab lists only sites with Website Risk > 6.0
    fireEvent.click(screen.getByRole("tab", { name: /Leaderboard/i }));
    expect(screen.getByText("Public Accountability Leaderboard")).toBeInTheDocument();
    expect(screen.getByText("https://mockuidaytona.vercel.app")).toBeInTheDocument();
    expect(screen.queryByText("https://clean-example.org")).not.toBeInTheDocument();
    expect(screen.getByText("GREAT RISK")).toBeInTheDocument();
  });

  it("starts an evaluation, switches to Sandbox View, and streams Daytona sandbox + step events", async () => {
    vi.spyOn(apiClient, "listWmeRuns").mockResolvedValue([]);
    vi.spyOn(apiClient, "startWmeEvaluation").mockResolvedValue({
      run_id: "run-live-123456",
      status: "running",
    });
    vi.spyOn(apiClient, "getWmeRun").mockResolvedValue({
      id: "run-live-123456",
      site_url: "https://mockuidaytona.vercel.app",
      status: "running",
    });

    let capturedHandlers: {
      onEvent: (ev: WMEStreamEvent) => void;
      onDone: (run: WMERun | null) => void;
      onError: (err: unknown) => void;
    } | null = null;

    vi.spyOn(apiClient, "subscribeWmeStream").mockImplementation((_runId, handlers) => {
      capturedHandlers = handlers;
      return () => {};
    });

    render(<WebManipulationPage />);

    await waitFor(() => {
      expect(apiClient.listWmeRuns).toHaveBeenCalled();
    });

    const startButtons = screen.getAllByRole("button", { name: /Start evaluation/i });
    fireEvent.click(startButtons[0]);

    await waitFor(() => {
      expect(apiClient.startWmeEvaluation).toHaveBeenCalledWith({
        target_url: "https://mockuidaytona.vercel.app",
        mode: "synthetic",
        repeat_count: 1,
      });
      expect(screen.getByRole("tab", { name: /Sandbox View/i })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      expect(capturedHandlers).not.toBeNull();
    });

    expect(screen.getByText("SignupFrictionAgent")).toBeInTheDocument();
    expect(screen.getByText("CancellationRoachAgent")).toBeInTheDocument();
    expect(screen.getByText("ConfirmshamingAgent")).toBeInTheDocument();
    expect(screen.getByText("FakeUrgencyAgent")).toBeInTheDocument();

    // Emit sandbox ID, running status, and a step with an inline pattern detection
    act(() => {
      capturedHandlers!.onEvent({
        type: "sandbox",
        domain: "signup_friction",
        sandbox_id: "sbx_M23v2v63-us-east",
      });
      capturedHandlers!.onEvent({
        type: "status",
        domain: "signup_friction",
        status: "started",
      });
      capturedHandlers!.onEvent({
        type: "step",
        domain: "signup_friction",
        step: 1,
        action: "click",
        selector: 'a[href="/signup"]',
        explanation: "Navigating to signup plan selection.",
        patterns: [{ type: "sneaking", text: "Auto-added support bundle" }],
      });
    });

    await waitFor(() => {
      expect(screen.getByText(/Daytona: sbx_M23v2v63-us-east/)).toBeInTheDocument();
      expect(screen.getByText('a[href="/signup"]')).toBeInTheDocument();
      expect(screen.getByText(/sneaking detected/i)).toBeInTheDocument();
      expect(screen.getByText("Auto-added support bundle")).toBeInTheDocument();
    });
  });
});
