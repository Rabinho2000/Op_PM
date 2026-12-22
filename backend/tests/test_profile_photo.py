"""Fotografia de perfil: cada pessoa gere a sua; os outros só a veem."""
from __future__ import annotations

PM = {"X-Dev-User-Email": "pm.um.sintetico@example.invalid"}
CHEFE = {"X-Dev-User-Email": "chefe.sintetico@example.invalid"}
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64
JPEG = b"\xff\xd8\xff\xe0" + b"\x00" * 64


def test_without_photo_returns_404(api_client):
    assert api_client.get("/api/me/photo", headers=PM).status_code == 404


def test_upload_read_replace_and_delete(api_client):
    up = api_client.put("/api/me/photo", files={"file": ("eu.png", PNG, "image/png")}, headers=PM)
    assert up.status_code == 200, up.text
    assert up.json() == {"content_type": "image/png", "source": "upload"}
    got = api_client.get("/api/me/photo", headers=PM)
    assert got.status_code == 200 and got.content == PNG
    assert got.headers["content-type"] == "image/png"

    ms = api_client.put(
        "/api/me/photo", files={"file": ("ms.jpg", JPEG, "image/jpeg")}, data={"source": "microsoft"}, headers=PM
    )
    assert ms.json()["source"] == "microsoft"
    again = api_client.get("/api/me/photo", headers=PM)
    assert again.content == JPEG and again.headers["x-photo-source"] == "microsoft"

    assert api_client.delete("/api/me/photo", headers=PM).status_code == 204
    assert api_client.get("/api/me/photo", headers=PM).status_code == 404


def test_others_can_see_but_not_change(api_client):
    api_client.put("/api/me/photo", files={"file": ("eu.png", PNG, "image/png")}, headers=PM)
    pm_id = api_client.get("/me", headers=PM).json()["user_id"]
    seen = api_client.get(f"/api/users/{pm_id}/photo", headers=CHEFE)
    assert seen.status_code == 200 and seen.content == PNG
    assert api_client.get("/api/me/photo", headers=CHEFE).status_code == 404


def test_rejects_non_images_large_files_and_bad_source(api_client):
    fake = api_client.put("/api/me/photo", files={"file": ("x.png", b"<svg/>", "image/png")}, headers=PM)
    assert fake.status_code == 415
    big = api_client.put("/api/me/photo", files={"file": ("x.png", PNG + b"\x00" * 600_000, "image/png")}, headers=PM)
    assert big.status_code == 413
    bad = api_client.put("/api/me/photo", files={"file": ("x.png", PNG, "image/png")}, data={"source": "x"}, headers=PM)
    assert bad.status_code == 422


def test_requires_login(api_client):
    assert api_client.get("/api/me/photo").status_code in (401, 403)
