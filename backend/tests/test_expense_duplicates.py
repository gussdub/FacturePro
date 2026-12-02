"""Tests — avertissement de dépense en double (2026-12-02).

POST /api/expenses/check-duplicates signale, SANS jamais bloquer :
  * « same_receipt »     : même justificatif (même fichier ou même contenu sha256) ;
  * « same_amount_date » : même montant + devise + date ET nom recoupé ;
  * les doublons à l'intérieur d'un même lot (reçu glissé deux fois).

Ces tests tournent sur mongomock (aucun MongoDB requis) : on remplace `server.db`.
"""
import os
import sys
import uuid as _uuid

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", ".."))
os.environ.setdefault("MONGO_URL", "mongodb://localhost:27017")
os.environ.setdefault("JWT_SECRET", "test")
os.environ.setdefault("DB_NAME", "facturepro")

import mongomock  # noqa: E402
import pytest  # noqa: E402
from bson import Binary  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import backend.server as srv  # noqa: E402

ORG = "ORG-DUP"
OTHER_ORG = "ORG-AUTRE"


@pytest.fixture(autouse=True)
def mock_db(monkeypatch):
    mdb = mongomock.MongoClient().facturepro
    monkeypatch.setattr(srv, "db", mdb)
    return mdb


def _user(org=ORG, uid="u1"):
    return srv.CurrentUser(id=uid, email="membre@exemple.test", organization_id=org,
                           role="owner", permissions=["expenses:write", "expenses:read"])


def _file(mdb, data=b"recu-jpeg-octets", org=ORG, hashed=True, **over):
    """Justificatif tel que l'écrit /api/upload (empreinte posée) ; hashed=False = fichier
    antérieur à la fonction ; data=None = ancien stockage Emergent (pas de contenu inline)."""
    fid = str(_uuid.uuid4())
    doc = {"id": fid, "organization_id": org, "user_id": "u1",
           "purpose": "receipt", "is_deleted": False}
    if data is not None:
        doc["data"] = Binary(data)
        if hashed:
            doc["content_hash"] = srv._receipt_content_hash(data)
    doc.update(over)
    mdb.files.insert_one(doc)
    return fid


def _expense(mdb, org=ORG, **over):
    doc = {"id": str(_uuid.uuid4()), "organization_id": org, "user_id": "u1",
           "amount": 45.99, "currency": "CAD", "expense_date": "2026-11-20",
           "description": "Bureau en Gros", "vendor": "", "receipt_url": "",
           "receipt_file_id": None}
    doc.update(over)
    mdb.expenses.insert_one(dict(doc))
    return doc


def _check(items, user=None):
    return srv.check_expense_duplicates({"items": items}, current_user=user or _user())["results"]


class TestMemeJustificatif:
    def test_meme_fichier_scanne(self, mock_db):
        fid = _file(mock_db)
        exp = _expense(mock_db, receipt_file_id=fid)
        res = _check([{"key": "a", "amount": 1, "receipt_file_id": fid}])
        assert [m["id"] for m in res["a"]] == [exp["id"]]
        assert res["a"][0]["reason"] == "same_receipt"

    def test_meme_contenu_fichier_different(self, mock_db):
        # Le même reçu téléversé deux fois = deux fichiers, même contenu → même empreinte.
        f1 = _file(mock_db, data=b"PHOTO-123")
        f2 = _file(mock_db, data=b"PHOTO-123", hashed=False)  # empreinte calculée à la volée
        exp = _expense(mock_db, receipt_url=f"/api/files/{f1}", amount=10)
        res = _check([{"key": "a", "amount": 999, "receipt_url": f"/api/files/{f2}"}])
        assert res["a"][0]["id"] == exp["id"]
        assert res["a"][0]["reason"] == "same_receipt"

    def test_contenu_different_pas_signale(self, mock_db):
        f1 = _file(mock_db, data=b"PHOTO-A")
        f2 = _file(mock_db, data=b"PHOTO-B")
        _expense(mock_db, receipt_file_id=f1, amount=10, description="X")
        assert _check([{"key": "a", "amount": 20, "receipt_file_id": f2,
                        "description": "Y", "expense_date": "2026-01-01"}]) == {}

    def test_fichier_d_une_autre_org_ignore(self, mock_db):
        # receipt_url est saisi par le client : un fichier d'une autre org ne sert pas de sonde.
        # Sans le scope, l'empreinte du fichier étranger serait lue et comparée aux miens
        # (oracle « ce fichier d'autrui a-t-il le même contenu que mon reçu ? »).
        foreign = _file(mock_db, data=b"SECRET", org=OTHER_ORG)
        mine = _file(mock_db, data=b"SECRET")
        _expense(mock_db, receipt_file_id=mine, amount=1, description="A")
        _expense(mock_db, org=OTHER_ORG, receipt_file_id=foreign)
        assert _check([{"key": "a", "receipt_file_id": foreign}]) == {}

    def test_empreinte_memorisee_a_la_volee(self, mock_db):
        fid = _file(mock_db, data=b"LEGACY", hashed=False)
        assert "content_hash" not in mock_db.files.find_one({"id": fid})
        _check([{"key": "a", "receipt_file_id": fid}])
        assert mock_db.files.find_one({"id": fid})["content_hash"] == \
            srv._receipt_content_hash(b"LEGACY")

    def test_edition_garde_son_propre_justificatif(self, mock_db):
        fid = _file(mock_db)
        exp = _expense(mock_db, receipt_file_id=fid)
        assert _check([{"key": "a", "receipt_file_id": fid, "exclude_id": exp["id"],
                        "amount": 1}]) == {}

    def test_fichier_supprime_ignore(self, mock_db):
        f1 = _file(mock_db, data=b"Z", is_deleted=True)
        f2 = _file(mock_db, data=b"Z")
        _expense(mock_db, receipt_file_id=f1, description="A", amount=1)
        assert _check([{"key": "a", "receipt_file_id": f2, "amount": 2}]) == {}

    def test_empreinte_binaire_sans_normalisation(self):
        # CRLF et LF sont deux binaires DIFFÉRENTS (≠ _compute_file_hash des CSV bancaires).
        assert srv._receipt_content_hash(b"a\r\nb") != srv._receipt_content_hash(b"a\nb")


class TestMemeMontantDate:
    def test_double_saisie_manuelle(self, mock_db):
        exp = _expense(mock_db, description="Bureau en Gros #123")
        res = _check([{"key": "a", "amount": "45.99", "currency": "CAD",
                       "expense_date": "2026-11-20", "description": "bureau en gros"}])
        assert res["a"][0]["id"] == exp["id"]
        assert res["a"][0]["reason"] == "same_amount_date"

    def test_date_avec_heure_stockee(self, mock_db):
        exp = _expense(mock_db, expense_date="2026-11-20T14:00:00+00:00")
        res = _check([{"key": "a", "amount": 45.99, "expense_date": "2026-11-20",
                       "description": "Bureau en Gros"}])
        assert res["a"][0]["id"] == exp["id"]

    @pytest.mark.parametrize("over", [
        {"amount": 46.00},                       # montant différent
        {"expense_date": "2026-11-21"},          # autre jour (abonnement mensuel ≠ doublon)
        {"currency": "USD"},                     # autre devise
        {"description": "Costco"},               # autre fournisseur
    ])
    def test_pas_de_faux_positif(self, mock_db, over):
        _expense(mock_db)
        cand = {"key": "a", "amount": 45.99, "currency": "CAD",
                "expense_date": "2026-11-20", "description": "Bureau en Gros"}
        cand.update(over)
        assert _check([cand]) == {}

    def test_autre_org_jamais_signalee(self, mock_db):
        _expense(mock_db, org=OTHER_ORG)
        assert _check([{"key": "a", "amount": 45.99, "expense_date": "2026-11-20",
                        "description": "Bureau en Gros"}]) == {}

    def test_edition_ne_se_signale_pas_elle_meme(self, mock_db):
        exp = _expense(mock_db)
        assert _check([{"key": "a", "amount": 45.99, "expense_date": "2026-11-20",
                        "description": "Bureau en Gros", "exclude_id": exp["id"]}]) == {}

    @pytest.mark.parametrize("amount", ["inf", "nan", "abc", None, 0, -5])
    def test_montants_invalides_ignores(self, mock_db, amount):
        _expense(mock_db, amount=0)
        assert _check([{"key": "a", "amount": amount, "expense_date": "2026-11-20",
                        "description": "Bureau en Gros"}]) == {}


class TestLot:
    def test_meme_recu_glisse_deux_fois(self, mock_db):
        f1 = _file(mock_db, data=b"DOUBLE")
        f2 = _file(mock_db, data=b"DOUBLE")
        res = _check([{"key": "r1", "receipt_file_id": f1, "amount": 5},
                      {"key": "r2", "receipt_file_id": f2, "amount": 5}])
        assert "r1" not in res
        assert res["r2"][0]["in_batch"] == "r1"
        assert res["r2"][0]["reason"] == "same_receipt"

    def test_meme_montant_date_nom_dans_le_lot(self, mock_db):
        base = {"amount": 12.5, "expense_date": "2026-11-02", "vendor": "Tim Hortons"}
        res = _check([{"key": "r1", **base}, {"key": "r2", **base}])
        assert res["r2"][0]["reason"] == "same_amount_date"

    def test_trop_d_elements_refuse(self):
        with pytest.raises(srv.HTTPException) as e:
            _check([{"key": str(i)} for i in range(srv._DUP_CHECK_MAX_ITEMS + 1)])
        assert e.value.status_code == 400

    def test_sans_droit_de_lecture_rien_n_est_revele(self, mock_db):
        fid = _file(mock_db)
        _expense(mock_db, receipt_file_id=fid)
        writer = srv.CurrentUser(id="u2", email="membre@exemple.test", organization_id=ORG,
                                 role="employee", permissions=["expenses:write"])
        assert _check([{"key": "a", "receipt_file_id": fid}], user=writer) == {}

    def test_items_non_liste_refuse(self):
        with pytest.raises(srv.HTTPException):
            srv.check_expense_duplicates({"items": "x"}, current_user=_user())


class TestEnregistrementEmpreinte:
    def test_migration_idempotente(self, mock_db):
        fid = _file(mock_db, data=b"OLD", hashed=False)
        _file(mock_db, data=None)  # ancien stockage, pas de contenu
        mock_db.files.insert_one({"id": "nul", "organization_id": ORG, "data": None})  # data nul
        assert srv.migrate_receipt_content_hash_v1() == 1
        assert srv.migrate_receipt_content_hash_v1() == 0
        assert mock_db.files.find_one({"id": fid})["content_hash"] == \
            srv._receipt_content_hash(b"OLD")


class TestRoute:
    def test_route_http(self, mock_db):
        route = next(r for r in srv.app.routes
                     if getattr(r, "path", "") == "/api/expenses/check-duplicates")
        dep = route.dependant.dependencies[0].call
        srv.app.dependency_overrides[dep] = lambda: _user()
        try:
            fid = _file(mock_db)
            exp = _expense(mock_db, receipt_file_id=fid)
            r = TestClient(srv.app).post("/api/expenses/check-duplicates",
                                         json={"items": [{"key": "k", "receipt_file_id": fid}]})
            assert r.status_code == 200, r.text
            assert r.json()["results"]["k"][0]["id"] == exp["id"]
        finally:
            srv.app.dependency_overrides.clear()
