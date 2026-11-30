// Fotografia de perfil da pessoa com sessão iniciada: carregada uma vez do
// servidor e partilhada por todos os avatares da própria pessoa (barra de
// topo, janela de perfil). Mudar a fotografia avisa logo todos.
import { useSyncExternalStore } from "react";
import { deleteMyPhoto, getMyPhotoBlob, uploadMyPhoto } from "../api/client";

export const PROFILE_PHOTO_SIZE = 256;
export const MAX_SOURCE_BYTES = 15 * 1024 * 1024;

let currentUrl: string | null = null;
const listeners = new Set<() => void>();

function setUrl(url: string | null) {
  if (currentUrl) URL.revokeObjectURL(currentUrl);
  currentUrl = url;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useMyPhoto(): string | null {
  return useSyncExternalStore(subscribe, () => currentUrl);
}

export async function loadMyPhoto(): Promise<void> {
  try {
    const blob = await getMyPhotoBlob();
    setUrl(blob ? URL.createObjectURL(blob) : null);
  } catch {
    // Sem fotografia visível: os avatares continuam com as iniciais.
  }
}

export function clearMyPhoto(): void {
  setUrl(null);
}

// Recorta ao centro em quadrado e reduz a 256 px, para a imagem guardada ser
// pequena (a de um telemóvel pode ter vários MB).
export async function squareImage(source: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(source);
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = PROFILE_PHOTO_SIZE;
  canvas.height = PROFILE_PHOTO_SIZE;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("O browser não conseguiu preparar a imagem.");
  context.drawImage(
    bitmap,
    (bitmap.width - side) / 2,
    (bitmap.height - side) / 2,
    side,
    side,
    0,
    0,
    PROFILE_PHOTO_SIZE,
    PROFILE_PHOTO_SIZE
  );
  bitmap.close?.();
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("O browser não conseguiu preparar a imagem."))), "image/jpeg", 0.88)
  );
}

export async function saveMyPhoto(source: Blob, origin: "upload" | "microsoft"): Promise<void> {
  const prepared = await squareImage(source);
  await uploadMyPhoto(prepared, origin);
  setUrl(URL.createObjectURL(prepared));
}

export async function removeMyPhoto(): Promise<void> {
  await deleteMyPhoto();
  setUrl(null);
}
