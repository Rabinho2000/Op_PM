// Janela «Fotografia de perfil»: carregar uma imagem do computador/telemóvel
// ou trazer a fotografia da conta Microsoft. Fica guardada na conta.
import { useRef, useState } from "react";
import { errorMessage } from "../api/client";
import { getActiveMsalAccount, getMicrosoftPhoto } from "../auth/msal";
import { MAX_SOURCE_BYTES, removeMyPhoto, saveMyPhoto, useMyPhoto } from "../profile/profilePhoto";
import { Alert, Avatar, Modal } from "./ui";
import "./ProfilePhotoModal.css";

const ACCEPTED = ["image/jpeg", "image/png", "image/webp"];

export default function ProfilePhotoModal({ name, onClose }: { name: string | null; onClose: () => void }) {
  const photo = useMyPhoto();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<null | "upload" | "microsoft" | "remove">(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const hasMicrosoft = Boolean(getActiveMsalAccount());

  async function run(kind: "upload" | "microsoft" | "remove", action: () => Promise<string | null>) {
    setBusy(kind);
    setError(null);
    setNotice(null);
    try {
      setNotice(await action());
    } catch (err) {
      setError(errorMessage(err, "Não foi possível guardar a fotografia."));
    } finally {
      setBusy(null);
    }
  }

  function onFile(file: File | undefined) {
    if (!file) return;
    if (!ACCEPTED.includes(file.type)) {
      setError("Escolha uma imagem JPG, PNG ou WebP.");
      return;
    }
    if (file.size > MAX_SOURCE_BYTES) {
      setError("A imagem é demasiado grande (máximo 15 MB).");
      return;
    }
    void run("upload", async () => {
      await saveMyPhoto(file, "upload");
      return "Fotografia atualizada.";
    });
  }

  function fromMicrosoft() {
    void run("microsoft", async () => {
      const blob = await getMicrosoftPhoto();
      if (!blob) return "A sua conta Microsoft não tem fotografia. Pode carregar uma imagem.";
      await saveMyPhoto(blob, "microsoft");
      return "Fotografia trazida da conta Microsoft.";
    });
  }

  return (
    <Modal
      title="Fotografia de perfil"
      onClose={onClose}
      footer={
        <button type="button" className="btn btn--primary" onClick={onClose}>
          Concluído
        </button>
      }
    >
      <div className="pp">
        <Avatar name={name} src={photo} size="lg" />
        <div className="pp__actions">
          <p className="pp__hint">Aparece no canto da aplicação, em qualquer computador ou telemóvel onde entrar.</p>
          <input
            ref={fileRef}
            type="file"
            accept={ACCEPTED.join(",")}
            hidden
            aria-label="Escolher imagem"
            onChange={(e) => {
              onFile(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          <button type="button" className="btn" disabled={busy !== null} onClick={() => fileRef.current?.click()}>
            {busy === "upload" ? "A guardar…" : "Carregar imagem…"}
          </button>
          <button type="button" className="btn" disabled={busy !== null || !hasMicrosoft} onClick={fromMicrosoft}>
            {busy === "microsoft" ? "A trazer…" : "Usar fotografia da Microsoft"}
          </button>
          {!hasMicrosoft && <p className="pp__hint">Disponível quando entra com a conta Microsoft.</p>}
          {photo && (
            <button
              type="button"
              className="btn btn--ghost"
              disabled={busy !== null}
              onClick={() =>
                void run("remove", async () => {
                  await removeMyPhoto();
                  return "Fotografia removida. Voltam a aparecer as iniciais.";
                })
              }
            >
              Remover fotografia
            </button>
          )}
        </div>
      </div>
      <div className="pp__notice" role="status">
        {notice && <Alert tone="success">{notice}</Alert>}
      </div>
      {error && <Alert tone="danger">{error}</Alert>}
    </Modal>
  );
}
