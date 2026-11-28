import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "../test/render";
import ProfilePhotoModal from "./ProfilePhotoModal";

const mocks = vi.hoisted(() => ({
  uploadMyPhoto: vi.fn(),
  deleteMyPhoto: vi.fn(),
  getMicrosoftPhoto: vi.fn(),
  account: null as null | { username: string },
}));
vi.mock("../api/client", async () => {
  const actual = await vi.importActual<typeof import("../api/client")>("../api/client");
  return { ...actual, uploadMyPhoto: mocks.uploadMyPhoto, deleteMyPhoto: mocks.deleteMyPhoto };
});
vi.mock("../auth/msal", async () => {
  const actual = await vi.importActual<typeof import("../auth/msal")>("../auth/msal");
  return { ...actual, getActiveMsalAccount: () => mocks.account, getMicrosoftPhoto: mocks.getMicrosoftPhoto };
});
vi.mock("../profile/profilePhoto", async () => {
  const actual = await vi.importActual<typeof import("../profile/profilePhoto")>("../profile/profilePhoto");
  // jsdom não tem canvas: a redução da imagem é testada à parte, aqui passa direta.
  return {
    ...actual,
    saveMyPhoto: async (blob: Blob, origin: "upload" | "microsoft") => {
      const { uploadMyPhoto } = await import("../api/client");
      await uploadMyPhoto(blob, origin);
    },
  };
});

describe("Fotografia de perfil", () => {
  beforeEach(() => {
    mocks.uploadMyPhoto.mockReset().mockResolvedValue({});
    mocks.getMicrosoftPhoto.mockReset();
    mocks.account = null;
  });

  it("carrega uma imagem escolhida pela pessoa", async () => {
    renderWithProviders(<ProfilePhotoModal name="Pessoa Sintética" onClose={() => undefined} />);
    const file = new File(["x"], "eu.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText("Escolher imagem"), { target: { files: [file] } });
    await waitFor(() => expect(mocks.uploadMyPhoto).toHaveBeenCalledWith(file, "upload"));
    expect(await screen.findByText("Fotografia atualizada.")).toBeInTheDocument();
  });

  it("recusa ficheiros que não são imagens", () => {
    renderWithProviders(<ProfilePhotoModal name="Pessoa Sintética" onClose={() => undefined} />);
    const file = new File(["x"], "nota.pdf", { type: "application/pdf" });
    fireEvent.change(screen.getByLabelText("Escolher imagem"), { target: { files: [file] } });
    expect(screen.getByText("Escolha uma imagem JPG, PNG ou WebP.")).toBeInTheDocument();
    expect(mocks.uploadMyPhoto).not.toHaveBeenCalled();
  });

  it("sem conta Microsoft o botão fica desativado e explica porquê", () => {
    renderWithProviders(<ProfilePhotoModal name="Pessoa Sintética" onClose={() => undefined} />);
    expect(screen.getByRole("button", { name: "Usar fotografia da Microsoft" })).toBeDisabled();
    expect(screen.getByText("Disponível quando entra com a conta Microsoft.")).toBeInTheDocument();
  });

  it("traz a fotografia da conta Microsoft", async () => {
    mocks.account = { username: "pessoa@example.invalid" };
    const blob = new Blob(["foto"], { type: "image/jpeg" });
    mocks.getMicrosoftPhoto.mockResolvedValue(blob);
    renderWithProviders(<ProfilePhotoModal name="Pessoa Sintética" onClose={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "Usar fotografia da Microsoft" }));
    await waitFor(() => expect(mocks.uploadMyPhoto).toHaveBeenCalledWith(blob, "microsoft"));
  });

  it("avisa quando a conta Microsoft não tem fotografia", async () => {
    mocks.account = { username: "pessoa@example.invalid" };
    mocks.getMicrosoftPhoto.mockResolvedValue(null);
    renderWithProviders(<ProfilePhotoModal name="Pessoa Sintética" onClose={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "Usar fotografia da Microsoft" }));
    expect(await screen.findByText(/não tem fotografia/)).toBeInTheDocument();
    expect(mocks.uploadMyPhoto).not.toHaveBeenCalled();
  });
});
