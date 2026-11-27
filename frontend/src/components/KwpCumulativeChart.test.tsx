import { fireEvent, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "../test/render";
import KwpCumulativeChart from "./KwpCumulativeChart";

const { getCumulativeBuilt } = vi.hoisted(() => ({ getCumulativeBuilt: vi.fn() }));

vi.mock("../api/client", async () => {
  const actual = await vi.importActual<typeof import("../api/client")>("../api/client");
  return { ...actual, getCumulativeBuilt };
});

describe("KwpCumulativeChart", () => {
  beforeEach(() => {
    getCumulativeBuilt.mockReset().mockResolvedValue({
      year: 2025,
      points: [
        { date: "2025-03-10", kwp: "10.5", installations: 1, cumulative_kwp: "10.5", cumulative_installations: 1 },
        { date: "2025-06-02", kwp: "4.5", installations: 1, cumulative_kwp: "15", cumulative_installations: 2 },
      ],
      target_kwp: "300",
    });
  });

  it("mostra o total acumulado do ano, a meta e o valor do dia ao passar o cursor", async () => {
    renderWithProviders(<KwpCumulativeChart year={2025} />);
    const chart = await screen.findByRole("img", { name: "kWp construído acumulado em 2025: 15 kWp" });
    expect(getCumulativeBuilt).toHaveBeenCalledWith(2025);
    expect(screen.getByText("15 kWp")).toBeInTheDocument();
    expect(screen.getByText(/de 300 kWp/)).toBeInTheDocument();
    expect(screen.getByText("Ritmo da meta (300 kWp)")).toBeInTheDocument();

    // Fim de abril: já conta a obra de março, ainda não a de junho.
    chart.getBoundingClientRect = () => ({ left: 0, width: 800, top: 0, height: 300, right: 800, bottom: 300, x: 0, y: 0, toJSON: () => ({}) });
    fireEvent.mouseMove(chart, { clientX: 56 + (720 * 119) / 365 });
    const tooltip = screen.getByRole("tooltip");
    expect(tooltip).toHaveTextContent("10,5 kWp");
    expect(tooltip).toHaveTextContent("1 instalação");
    fireEvent.mouseLeave(chart);
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });
});
