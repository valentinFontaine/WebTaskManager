#!/usr/bin/env python3
"""Contrat de `agendas.comparer` : agenda Outlook + taches -> taches a importer.

L'agenda possede la date, la duree, le titre et l'existence d'une reunion ;
Taskwarrior garde le reste (projet, tags, dependances, annotations). Donnees
construites : ni Outlook, ni Taskwarrior.
"""
import copy

import pytest

import agendas

MAINTENANT = "20270104T080000Z"          # lundi


def evt(id="AB", debut="20270105T080000Z", fin="20270105T084500Z", **champs):
    base = {"id": id, "recurrent": False, "origine": None, "sujet": "Point été",
            "debut": debut, "fin": fin, "journeeEntiere": False, "occupation": 2,
            "reponse": 3, "reunion": 3, "blocTw": False}
    base.update(champs)
    return base


def lecture(*evenements, **champs):
    base = {"debut": "20261221T230000Z", "fin": "20270702T220000Z", "erreurs": 0,
            "evenements": list(evenements)}
    base.update(champs)
    return base


def comparer(lu, taches=(), maintenant=MAINTENANT):
    return agendas.comparer(lu, list(taches), maintenant)


def importee(evenement, **champs):
    """La tache telle que la premiere passe l'a creee, relue par `task export`."""
    [tache] = comparer(lecture(evenement))["importer"]
    return {**tache, "id": 7, "urgency": 9.1, "modified": MAINTENANT, **champs}


def genres(resultat):
    return [c["genre"] for c in resultat["changements"]]


class TestCreer:
    def test_reunion_nouvelle(self):
        r = comparer(lecture(evt()))
        [t] = r["importer"]
        assert t == {"uuid": t["uuid"], "status": "pending", "entry": MAINTENANT,
                     "description": "Point été", "scheduled": "20270105T080000Z",
                     "estTime": "PT45M", "tags": ["fixed", "meeting", "pro"],
                     "agendaId": "outlook:AB"}
        assert genres(r) == ["ajoutee"]

    def test_uuid_stable(self):
        """Deux passes concurrentes ne creent pas deux taches."""
        a, b = comparer(lecture(evt())), comparer(lecture(evt()))
        assert a["importer"][0]["uuid"] == b["importer"][0]["uuid"]

    def test_occurrences_d_une_serie(self):
        r = comparer(lecture(
            evt(recurrent=True, origine="20270105"),
            evt(recurrent=True, origine="20270112", debut="20270112T080000Z",
                fin="20270112T090000Z")))
        assert [t["agendaId"] for t in r["importer"]] == [
            "outlook:AB:20270105", "outlook:AB:20270112"]
        assert len({t["uuid"] for t in r["importer"]}) == 2

    def test_provisoire_occupe(self):
        assert len(comparer(lecture(evt(occupation=1)))["importer"]) == 1

    @pytest.mark.parametrize("champs", [
        {"occupation": 0}, {"reponse": 4}, {"reunion": 5}, {"reunion": 7},
        {"blocTw": True}, {"fin": "20270105T080000Z"}],
        ids=["libre", "refusee", "annulee5", "annulee7", "bloc de TW", "duree nulle"])
    def test_ce_qui_n_occupe_pas(self, champs):
        r = comparer(lecture(evt(**champs)))
        assert r["importer"] == [] and r["changements"] == []

    def test_passee_ou_au_dela_de_quatre_semaines(self):
        r = comparer(lecture(
            evt(debut="20270103T080000Z", fin="20270103T090000Z"),
            evt(id="CD", debut="20270202T080000Z", fin="20270202T090000Z")))
        assert r["importer"] == []

    def test_en_cours_est_importee(self):
        r = comparer(lecture(evt(debut="20270104T073000Z", fin="20270104T083000Z")))
        assert len(r["importer"]) == 1

    @pytest.mark.parametrize("champs", [
        {"journeeEntiere": True}, {"fin": "20270106T080000Z"}], ids=["drapeau", "24 h"])
    def test_journee_entiere_signalee_pas_importee(self, champs):
        r = comparer(lecture(evt(**champs)))
        assert r["importer"] == []
        assert [s["genre"] for s in r["signalements"]] == ["journee_entiere"]

    def test_titre_vide_ou_sur_plusieurs_lignes(self):
        r = comparer(lecture(evt(sujet=None), evt(id="CD", sujet="a\r\n  b")))
        assert [t["description"] for t in r["importer"]] == ["(sans titre)", "a b"]


class TestModifier:
    def test_rien_n_a_change(self):
        r = comparer(lecture(evt()), [importee(evt())])
        assert r["importer"] == [] and r["changements"] == []

    @pytest.mark.parametrize("duree,fin", [("PT1H", "20270105T090000Z"), ("PT60M", "20270105T090000Z"),
                                           ("PT1H30M", "20270105T093000Z"), ("PT5400S", "20270105T093000Z")])
    def test_duree_ecrite_autrement(self, duree, fin):
        """`PT60M` et `PT1H` sont la meme duree : pas d'ecriture a chaque passe."""
        r = comparer(lecture(evt(fin=fin)), [importee(evt(fin=fin), estTime=duree)])
        assert r["importer"] == []

    def test_deplacee_garde_ce_que_tw_a_ajoute(self):
        ancienne = importee(evt(), project="PME.X", depends=["u2"], priority="H",
                            annotations=[{"entry": MAINTENANT, "description": "note"}])
        ancienne["tags"] = ["fixed", "kevin", "meeting", "pro"]
        avant = copy.deepcopy(ancienne)
        r = comparer(lecture(evt(debut="20270106T080000Z", fin="20270106T084500Z")), [ancienne])
        [t] = r["importer"]
        attendu = {k: v for k, v in avant.items() if k not in ("id", "urgency", "modified")}
        assert t == dict(attendu, scheduled="20270106T080000Z")
        assert ancienne == avant, "l'entree ne doit pas etre modifiee"
        [c] = r["changements"]
        assert (c["genre"], c["uuid"], c["avant"], c["apres"]) == (
            "deplacee", t["uuid"], "20270105T080000Z", "20270106T080000Z")

    def test_isolee_deplacee_garde_son_identite(self):
        a = comparer(lecture(evt()))["importer"][0]
        b = comparer(lecture(evt(debut="20270111T080000Z", fin="20270111T090000Z")))["importer"][0]
        assert a["uuid"] == b["uuid"]

    def test_occurrence_deplacee_garde_son_identite(self):
        avant = evt(recurrent=True, origine="20270105")
        apres = dict(avant, debut="20270107T080000Z", fin="20270107T084500Z")
        r = comparer(lecture(apres), [importee(avant)])
        assert genres(r) == ["deplacee"] and len(r["importer"]) == 1

    def test_deplacee_au_dela_de_la_fenetre_reste_suivie(self):
        r = comparer(lecture(evt(debut="20270405T080000Z", fin="20270405T084500Z")), [importee(evt())])
        assert genres(r) == ["deplacee"]

    def test_duree_et_titre(self):
        r = comparer(lecture(evt(fin="20270105T100000Z", sujet="Autre")), [importee(evt())])
        [t] = r["importer"]
        assert (t["estTime"], t["description"]) == ("PT120M", "Autre")
        assert genres(r) == ["modifiee"]

    def test_modification_faite_a_la_main_dans_tw_est_retablie(self):
        """Le verrou web ne couvre pas `task modify` : la passe suivante remet la date."""
        bougee = importee(evt())
        bougee.update(scheduled="20270108T080000Z", tags=["pro"])
        [t] = comparer(lecture(evt()), [bougee])["importer"]
        assert t["scheduled"] == "20270105T080000Z"
        assert {"meeting", "fixed", "pro"} <= set(t["tags"])


class TestRetirer:
    @pytest.mark.parametrize("champs", [{"reunion": 7}, {"reponse": 4}, {"occupation": 0}])
    def test_annulee(self, champs):
        r = comparer(lecture(evt(**champs)), [importee(evt())])
        [t] = r["importer"]
        assert (t["status"], t["end"]) == ("deleted", MAINTENANT)
        assert genres(r) == ["annulee"]

    def test_disparue(self):
        r = comparer(lecture(evt(id="ZZ")), [importee(evt())])
        assert sorted(genres(r)) == ["ajoutee", "annulee"]

    def test_annulee_dont_depend_une_tache(self):
        reunion = importee(evt())
        suite = {"uuid": "u9", "status": "pending", "description": "Compte rendu",
                 "depends": [reunion["uuid"]]}
        r = comparer(lecture(evt(reunion=7)), [reunion, suite])
        [c] = r["changements"]
        assert c["dependants"] == ["Compte rendu"]

    def test_annulee_puis_retablie(self):
        """La meme tache revient, avec son projet et ses dependances."""
        supprimee = importee(evt(), project="PME.X")
        supprimee.update(status="deleted", end=MAINTENANT)
        r = comparer(lecture(evt()), [supprimee])
        [t] = r["importer"]
        assert (t["status"], t["project"], "end" in t) == ("pending", "PME.X", False)
        assert genres(r) == ["ajoutee"]

    def test_deja_supprimee_et_toujours_annulee(self):
        supprimee = importee(evt())
        supprimee.update(status="deleted", end=MAINTENANT)
        assert comparer(lecture(evt(reunion=7)), [supprimee])["importer"] == []

    def test_passee_est_close(self):
        r = comparer(lecture(evt()), [importee(evt())], maintenant="20270105T090000Z")
        [t] = r["importer"]
        assert (t["status"], t["end"]) == ("completed", "20270105T084500Z")
        assert genres(r) == ["close"]

    def test_passee_sortie_de_la_lecture_est_close(self):
        r = comparer(lecture(evt(id="ZZ")), [importee(evt())], maintenant="20270301T090000Z")
        assert genres(r) == ["close"]

    def test_terminee_a_la_main_n_est_pas_recreee(self):
        faite = importee(evt())
        faite.update(status="completed", end=MAINTENANT)
        assert comparer(lecture(evt()), [faite])["importer"] == []

    def test_reunion_saisie_a_la_main_jamais_touchee(self):
        a_la_main = {"uuid": "u5", "status": "pending", "description": "r",
                     "tags": ["meeting", "fixed"], "scheduled": "20270105T080000Z"}
        r = comparer(lecture(evt(id="ZZ", reunion=7)), [a_la_main])
        assert r["importer"] == []

    def test_autre_agenda_jamais_touche(self):
        autre = importee(evt(), )
        autre["agendaId"] = "nextcloud:AB"
        assert comparer(lecture(evt(id="ZZ", reunion=7)), [autre])["importer"] == []


class TestLectureDouteuse:
    """Une mauvaise lecture ne supprime rien."""

    def test_agenda_vide_alors_que_des_reunions_etaient_connues(self):
        r = comparer(lecture(), [importee(evt())])
        assert r["importer"] == []
        assert [s["genre"] for s in r["signalements"]] == ["lecture_douteuse"]

    def test_elements_illisibles(self):
        r = comparer(lecture(evt(id="ZZ"), erreurs=1), [importee(evt())])
        assert genres(r) == ["ajoutee"]
        assert [s["genre"] for s in r["signalements"]] == ["lecture_douteuse"]

    def test_occurrence_sans_jour_d_origine(self):
        """Pas d'identite sure : ni creee, ni prise pour une disparition."""
        connue = importee(evt(recurrent=True, origine="20270105"))
        r = comparer(lecture(evt(recurrent=True, origine=None)), [connue])
        assert r["importer"] == []
        assert [s["genre"] for s in r["signalements"]] == ["lecture_douteuse"]

    def test_annulation_explicite_reste_suivie(self):
        r = comparer(lecture(evt(reunion=7), erreurs=1), [importee(evt())])
        assert genres(r) == ["annulee"]

    def test_doublon_d_identite(self):
        r = comparer(lecture(evt(), evt(sujet="Autre")))
        assert [t["description"] for t in r["importer"]] == ["Point été"]


def test_est_verrouillee():
    assert agendas.est_verrouillee({"agendaId": "outlook:AB"})
    assert not agendas.est_verrouillee({"tags": ["meeting", "fixed"]})


class TestProvisoires:
    """`provisoires` : uuid des reunions a l'agenda, provisoires ou sans reponse ferme.
    Refait a chaque lecture, hors de Taskwarrior : ce n'est jamais une ecriture."""

    @pytest.mark.parametrize("champs", [{"occupation": 1}, {"reponse": 2}],
                             ids=["occupe provisoire", "reponse provisoire"])
    def test_nouvelle_puis_connue(self, champs):
        e = evt(**champs)
        r = comparer(lecture(e, evt(id="CD")))
        assert r["provisoires"] == [t["uuid"] for t in r["importer"]
                                    if t["agendaId"] == "outlook:AB"]
        t = importee(e)
        r = comparer(lecture(e), [t])
        assert r["provisoires"] == [t["uuid"]] and r["importer"] == []

    def test_ferme(self):
        assert comparer(lecture(evt()))["provisoires"] == []

    def test_provisoire_refusee_terminee_ou_passee(self):
        e = evt(occupation=1)
        assert comparer(lecture(evt(occupation=1, reponse=4)))["provisoires"] == []
        assert comparer(lecture(e), [importee(e, status="completed")])["provisoires"] == []
        assert comparer(lecture(e), [importee(e)],
                        maintenant="20270106T080000Z")["provisoires"] == []
