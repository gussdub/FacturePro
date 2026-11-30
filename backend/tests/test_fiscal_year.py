"""Tests — exercice financier configurable (fin d'exercice ≠ 31 décembre).

Demande de la comptable : exercice du 1er décembre au 30 novembre. Couvre :
- les bornes d'exercice (fin de mois, 29 février, ancien repli « 28 » corrigé) ;
- les 4 trimestres d'exercice (contigus, sans trou ni chevauchement) ;
- la validation du réglage (mois/jour qui doivent exister ensemble) ;
- GET /api/reports/fiscal-periods (source unique des bornes côté interface) ;
- le GIFI calculé sur l'exercice, inchangé avec une fin au 31 décembre ;
- la date d'ouverture suggérée du grand livre.
"""
import os
import sys
from datetime import date, timedelta

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", ".."))
os.environ.setdefault("MONGO_URL", "mongodb://localhost:27017")
os.environ.setdefault("JWT_SECRET", "test")
os.environ.setdefault("DB_NAME", "facturepro")

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from backend import server  # noqa: E402
from backend.server import (  # noqa: E402
    app, db, _fiscal_year_bounds, _current_fiscal_year, _fiscal_quarters,
    _fiscal_settings, _fy_end_date,
)

client = TestClient(app)
D = date.fromisoformat


# ── Bornes d'exercice ────────────────────────────────────────────────────────

class TestBornes:
    def test_exercice_decembre_novembre(self):
        assert _fiscal_year_bounds(2026, 11, 30) == (D("2025-12-01"), D("2026-11-30"))

    def test_exercice_courant_au_30_novembre_et_au_1er_decembre(self):
        assert _current_fiscal_year(D("2026-11-30"), 11, 30) == (D("2025-12-01"), D("2026-11-30"))
        assert _current_fiscal_year(D("2026-12-01"), 11, 30) == (D("2026-12-01"), D("2027-11-30"))
        assert _current_fiscal_year(D("2026-01-15"), 11, 30) == (D("2025-12-01"), D("2026-11-30"))

    def test_annee_civile_inchangee(self):
        assert _current_fiscal_year(D("2026-06-15"), 12, 31) == (D("2026-01-01"), D("2026-12-31"))
        assert _fiscal_year_bounds(2026, 12, 31) == (D("2026-01-01"), D("2026-12-31"))

    def test_jour_inexistant_borne_au_dernier_jour_du_mois(self):
        # Avant : un jour invalide retombait sur le 28 (31 nov. → 28 nov.).
        assert _fy_end_date(2026, 11, 31) == D("2026-11-30")
        assert _fy_end_date(2026, 2, 29) == D("2026-02-28")
        assert _fy_end_date(2028, 2, 29) == D("2028-02-29")

    def test_fin_29_fevrier_sans_trou_ni_chevauchement(self):
        for end_year in range(2025, 2033):
            start, end = _fiscal_year_bounds(end_year, 2, 29)
            next_start, _ = _fiscal_year_bounds(end_year + 1, 2, 29)
            assert next_start == end + timedelta(days=1)
            assert start <= end

    def test_reglage_corrompu_retombe_au_31_decembre(self):
        assert _fiscal_settings({}) == (12, 31)
        assert _fiscal_settings(None) == (12, 31)
        assert _fiscal_settings({"fiscal_year_end_month": None, "fiscal_year_end_day": "x"}) == (12, 31)
        assert _fiscal_settings({"fiscal_year_end_month": 11, "fiscal_year_end_day": 30}) == (11, 30)


# ── Trimestres d'exercice ────────────────────────────────────────────────────

class TestTrimestres:
    def test_trimestres_decembre_novembre(self):
        qs = _fiscal_quarters(D("2025-12-01"), D("2026-11-30"))
        assert [(q["start"], q["end"]) for q in qs] == [
            ("2025-12-01", "2026-02-28"),
            ("2026-03-01", "2026-05-31"),
            ("2026-06-01", "2026-08-31"),
            ("2026-09-01", "2026-11-30"),
        ]
        assert qs[0]["label"] == "T1 (déc. – févr.)"
        assert [q["value"] for q in qs] == ["Q1", "Q2", "Q3", "Q4"]

    def test_trimestre_1_annee_bissextile(self):
        qs = _fiscal_quarters(*_fiscal_year_bounds(2028, 11, 30))
        assert qs[0]["end"] == "2028-02-29"

    @pytest.mark.parametrize("m,d", [(11, 30), (12, 31), (6, 15), (1, 28), (3, 31), (2, 29), (8, 30)])
    def test_trimestres_couvrent_tout_l_exercice(self, m, d):
        for end_year in (2026, 2027, 2028):
            start, end = _fiscal_year_bounds(end_year, m, d)
            qs = _fiscal_quarters(start, end)
            assert D(qs[0]["start"]) == start
            assert D(qs[-1]["end"]) == end
            for a, b in zip(qs, qs[1:]):
                assert D(b["start"]) == D(a["end"]) + timedelta(days=1)
            for q in qs:
                assert D(q["start"]) <= D(q["end"])


# ── API ──────────────────────────────────────────────────────────────────────

@pytest.fixture
def auth_headers():
    r = client.post("/api/auth/login", json={"email": "gussdub@gmail.com", "password": "testpass123"})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


@pytest.fixture
def restore_fiscal(auth_headers):
    """Restaure la fin d'exercice du compte de seed après le test."""
    r = client.get("/api/settings/company", headers=auth_headers)
    before = r.json()
    yield
    client.put("/api/settings/company", headers=auth_headers, json={
        "fiscal_year_end_month": before.get("fiscal_year_end_month", 12),
        "fiscal_year_end_day": before.get("fiscal_year_end_day", 31),
    })


def _set_fy(headers, m, d):
    return client.put("/api/settings/company", headers=headers,
                      json={"fiscal_year_end_month": m, "fiscal_year_end_day": d})


class TestReglage:
    def test_30_novembre_accepte_et_relu(self, auth_headers, restore_fiscal):
        assert _set_fy(auth_headers, 11, 30).status_code == 200
        s = client.get("/api/settings/company", headers=auth_headers).json()
        assert (s["fiscal_year_end_month"], s["fiscal_year_end_day"]) == (11, 30)

    def _stored(self, headers):
        s = client.get("/api/settings/company", headers=headers).json()
        return s["fiscal_year_end_month"], s["fiscal_year_end_day"]

    def test_31_novembre_borne_au_30(self, auth_headers, restore_fiscal):
        # Borné plutôt que refusé : un couple invalide ne doit jamais bloquer la
        # sauvegarde automatique de toute la page Paramètres.
        assert _set_fy(auth_headers, 11, 31).status_code == 200
        assert self._stored(auth_headers) == (11, 30)

    def test_29_fevrier_conserve(self, auth_headers, restore_fiscal):
        assert _set_fy(auth_headers, 2, 29).status_code == 200
        assert self._stored(auth_headers) == (2, 29)

    def test_mois_seul_borne_le_jour_stocke(self, auth_headers, restore_fiscal):
        assert _set_fy(auth_headers, 12, 31).status_code == 200
        r = client.put("/api/settings/company", headers=auth_headers,
                       json={"fiscal_year_end_month": 11})
        assert r.status_code == 200
        assert self._stored(auth_headers) == (11, 30)

    def test_ancien_couple_invalide_ne_bloque_pas_la_sauvegarde(self, auth_headers, restore_fiscal):
        """Un 31 novembre stocké avant cette validation : modifier un autre champ
        (sauvegarde du document entier) réussit et corrige le jour."""
        db.company_settings.update_one(
            server._org_scope(server._current_user_from_id(
                db.users.find_one({"email": "gussdub@gmail.com"})["id"])),
            {"$set": {"fiscal_year_end_month": 11, "fiscal_year_end_day": 31}})
        s = client.get("/api/settings/company", headers=auth_headers).json()
        s.pop("_id", None)
        r = client.put("/api/settings/company", headers=auth_headers, json=s)
        assert r.status_code == 200, r.text
        assert self._stored(auth_headers) == (11, 30)

    def test_valeurs_hors_bornes_refusees(self, auth_headers, restore_fiscal):
        assert _set_fy(auth_headers, 13, 1).status_code == 400
        assert _set_fy(auth_headers, 11, 0).status_code == 400
        assert _set_fy(auth_headers, "11", 30).status_code == 400


class TestPeriodesApi:
    def test_periodes_exercice_decembre_novembre(self, auth_headers, restore_fiscal):
        assert _set_fy(auth_headers, 11, 30).status_code == 200
        r = client.get("/api/reports/fiscal-periods", headers=auth_headers)
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["is_calendar_year"] is False
        assert len(body["years"]) == 4
        today = D(server._today_local_isodate())
        cur = body["years"][0]
        assert D(cur["start"]) <= today <= D(cur["end"])
        assert cur["start"][5:] == "12-01" and cur["end"][5:] == "11-30"
        assert cur["year"] == D(cur["end"]).year
        # Exercices consécutifs, du plus récent au plus ancien, sans trou.
        for newer, older in zip(body["years"], body["years"][1:]):
            assert D(newer["start"]) == D(older["end"]) + timedelta(days=1)
        assert len(cur["quarters"]) == 4

    def test_annee_civile_signalee(self, auth_headers, restore_fiscal):
        assert _set_fy(auth_headers, 12, 31).status_code == 200
        body = client.get("/api/reports/fiscal-periods", headers=auth_headers).json()
        assert body["is_calendar_year"] is True
        assert body["years"][0]["start"][5:] == "01-01"

    def test_authentification_requise(self):
        assert client.get("/api/reports/fiscal-periods").status_code in (401, 403)


class TestGifiParExercice:
    def test_gifi_suit_l_exercice(self, auth_headers, restore_fiscal):
        assert _set_fy(auth_headers, 11, 30).status_code == 200
        r = client.get("/api/reports/gifi?year=2026&basis=accrual", headers=auth_headers)
        assert r.status_code == 200, r.text
        assert r.json()["period"] == {"start": "2025-12-01", "end": "2026-11-30"}

    def test_gifi_annee_civile_inchange(self, auth_headers, restore_fiscal):
        assert _set_fy(auth_headers, 12, 31).status_code == 200
        r = client.get("/api/reports/gifi?year=2099&basis=accrual", headers=auth_headers)
        assert r.json()["period"] == {"start": "2099-01-01", "end": "2099-12-31"}

    def test_gifi_agrege_bien_la_periode_d_exercice(self, monkeypatch):
        """Le rapport passe les bornes d'exercice (et non l'année civile) à l'agrégat."""
        seen = {}

        def fake_pnl(scope, start, end, basis="accrual", **kw):
            seen["period"] = (start, end)
            return {"expense_groups": []}

        monkeypatch.setattr(server, "_aggregate_pnl", fake_pnl)

        class _Settings:
            @staticmethod
            def find_one(*a, **k):
                return {"fiscal_year_end_month": 11, "fiscal_year_end_day": 30}

        monkeypatch.setattr(server, "db", type("DB", (), {"company_settings": _Settings})())
        server._build_gifi_report({"organization_id": "x"}, 2026, "accrual")
        assert seen["period"] == ("2025-12-01", "2026-11-30")

    def test_gifi_pdf_affiche_l_exercice(self, auth_headers, restore_fiscal):
        assert _set_fy(auth_headers, 11, 30).status_code == 200
        r = client.get("/api/reports/gifi/pdf?year=2026&basis=accrual", headers=auth_headers)
        assert r.status_code == 200
        assert r.content[:4] == b"%PDF"


class TestOuvertureGrandLivre:
    def test_date_suggeree_debut_exercice(self, auth_headers, restore_fiscal):
        assert _set_fy(auth_headers, 11, 30).status_code == 200
        r = client.get("/api/ledger/opening-balance", headers=auth_headers)
        assert r.status_code == 200, r.text
        sugg = D(r.json()["suggested_opening_date"])
        today = D(server._today_local_isodate())
        assert (sugg.month, sugg.day) == (12, 1)
        assert sugg <= today < D(f"{sugg.year + 1}-12-01")
